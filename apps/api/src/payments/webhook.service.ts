import { randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import { ClockService } from '../clock/clock.service.js';
import { PG_POOL } from '../db/database.module.js';
import { withTransaction } from '../db/tx.js';
import { GiftsService, type NewGift } from '../gifts/gifts.service.js';
import { ApiError } from '../http/api-error.js';
import { InventoryService } from '../inventory/inventory.service.js';
import type { WebhookEventDto } from './dto.js';
import { nextPaymentState, type PaymentStatus, type WebhookOutcome } from './payment-state.js';

interface PaymentRow {
  id: string;
  reservation_id: string;
  amount_cents: number;
  currency: string;
}

interface HoldRow {
  id: string;
  offer_id: string;
  quantity: number;
  status: 'active' | 'confirmed' | 'expired';
  expires_at: Date;
  buyer_id: string;
  recipient_id: string;
}

@Injectable()
export class WebhookService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly clock: ClockService,
    private readonly inventory: InventoryService,
    private readonly gifts: GiftsService,
  ) {}

  /**
   * Handle one verified webhook event. The caller has already checked the signature.
   * Each event id is stored once, so a redelivery only counts itself. Everything else, the state change, the sale
   * of the held units, the order and, for a gift, its claim token, happens in one transaction in the lock order of
   * decision 2. The gift mail goes out only after that transaction has committed.
   */
  async apply(event: WebhookEventDto): Promise<void> {
    const now = await this.clock.now();
    const found = await this.pool.query<PaymentRow>('SELECT id, reservation_id, amount_cents, currency FROM payments WHERE id = $1::uuid', [event.paymentId]);
    const payment = found.rows[0];
    if (!payment) throw new ApiError(404, 'PAYMENT_NOT_FOUND', 'Payment not found');

    const gift = await withTransaction(this.pool, async (client): Promise<NewGift | null> => {
      // Lock 1: the event row. A concurrent copy of the same event waits here, then sees it already exists.
      const inserted = await client.query(
        `INSERT INTO webhook_events (event_id, payment_id, type, payload, delivery_count, outcome, first_received_at, last_received_at)
         VALUES ($1::text, $2::uuid, $3::text, $4::jsonb, 1, 'ignored', $5::timestamptz, $5::timestamptz)
         ON CONFLICT (event_id) DO NOTHING RETURNING event_id`,
        [event.eventId, event.paymentId, event.type, JSON.stringify(event), now.toISOString()],
      );
      if (inserted.rowCount === 0) {
        const counted = await client.query(
          'UPDATE webhook_events SET delivery_count = delivery_count + 1, last_received_at = $3::timestamptz WHERE event_id = $1::text AND payment_id = $2::uuid AND type = $4::text',
          [event.eventId, event.paymentId, now.toISOString(), event.type],
        );
        // The same id for a different payment or with a different type is not a redelivery. Refuse it rather than count it.
        if (counted.rowCount === 0) throw new ApiError(409, 'EVENT_ID_REUSED', 'This event id was already used for a different event');
        return null;
      }
      const applied = await this.applyNew(client, event, payment, now);
      await client.query('UPDATE webhook_events SET outcome = $2::text WHERE event_id = $1::text', [event.eventId, applied.outcome]);
      return applied.gift;
    });
    if (gift) this.gifts.deliver(gift);
  }

  private async applyNew(client: PoolClient, event: WebhookEventDto, payment: PaymentRow, now: Date): Promise<{ outcome: WebhookOutcome; gift: NewGift | null }> {
    // Lock 3: the reservation. Expiry, checkout and every webhook for this hold pass through this one row lock.
    const locked = await client.query<HoldRow>(
      'SELECT id, offer_id, quantity, status, expires_at, buyer_id, recipient_id FROM reservations WHERE id = $1::uuid FOR UPDATE',
      [payment.reservation_id],
    );
    const hold = locked.rows[0] as HoldRow;
    // Read under the reservation lock: every writer of this payment also holds that lock, so this is current.
    const current = ((await client.query<{ status: PaymentStatus }>('SELECT status FROM payments WHERE id = $1::uuid', [payment.id])).rows[0] as { status: PaymentStatus }).status;

    // What the provider says was paid has to be what we asked it to charge; anything else changes nothing.
    if (event.amountCents !== payment.amount_cents || event.currency !== payment.currency) return { outcome: 'mismatch', gift: null };

    let holdActive = hold.status === 'active' && hold.expires_at.getTime() > now.getTime();
    if (hold.status === 'active' && !holdActive) {
      // Due but not yet swept: release it here, once, under the same lock, exactly as the sweeper would.
      await client.query("UPDATE reservations SET status = 'expired', updated_at = $2::timestamptz WHERE id = $1::uuid AND status = 'active'", [hold.id, now.toISOString()]);
      await this.inventory.release(client, { id: hold.id, offerId: hold.offer_id, quantity: hold.quantity }, now);
      holdActive = false;
    }

    const transition = nextPaymentState(current, event.type, holdActive);
    // Locks 4 and 5 (offers, units) come before the payment write (6) and the order inserts (7).
    if (transition.effect === 'confirm') await this.inventory.sell(client, { id: hold.id, offerId: hold.offer_id, quantity: hold.quantity }, now);
    if (transition.next !== current) {
      // `succeeded` and `refund_required` are final: the statement itself refuses to leave them, so a state machine that
      // ever allowed it would roll the transaction back instead of undoing a settled payment.
      const updated = await client.query(
        "UPDATE payments SET status = $2::text, updated_at = $3::timestamptz WHERE id = $1::uuid AND status = $4::text AND status IN ('pending', 'failed')",
        [payment.id, transition.next, now.toISOString(), current],
      );
      if (updated.rowCount !== 1) throw new Error(`Payment ${payment.id} changed while its reservation was locked`);
    }
    const gift = transition.effect === 'confirm' ? await this.createOrder(client, hold, payment, now) : null;
    return { outcome: transition.outcome, gift };
  }

  /**
   * Confirm the hold and write the order and its receipt, plus the claim token when the order is a gift (the
   * recipient is not the buyer). The UNIQUE constraints on orders are the backstop for "at most one".
   */
  private async createOrder(client: PoolClient, hold: HoldRow, payment: PaymentRow, now: Date): Promise<NewGift | null> {
    const confirmed = await client.query("UPDATE reservations SET status = 'confirmed', updated_at = $2::timestamptz WHERE id = $1::uuid AND status = 'active'", [hold.id, now.toISOString()]);
    if (confirmed.rowCount !== 1) throw new Error(`Reservation ${hold.id} was not active when its payment succeeded`);
    const order = await client.query<{ id: string }>(
      `INSERT INTO orders (payment_id, reservation_id, offer_id, buyer_id, recipient_id, quantity, created_at, updated_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::int, $7::timestamptz, $7::timestamptz) RETURNING id`,
      [payment.id, hold.id, hold.offer_id, hold.buyer_id, hold.recipient_id, hold.quantity, now.toISOString()],
    );
    // 16 random bytes in base64url: 22 characters, unguessable, not derived from anything an outsider can see.
    const orderId = (order.rows[0] as { id: string }).id;
    await client.query('INSERT INTO receipts (id, order_id, created_at) VALUES ($1::text, $2::uuid, $3::timestamptz)', [randomBytes(16).toString('base64url'), orderId, now.toISOString()]);
    if (hold.recipient_id === hold.buyer_id) return null;
    return this.gifts.createGift(client, { id: orderId, buyerId: hold.buyer_id, recipientId: hold.recipient_id, offerId: hold.offer_id, quantity: hold.quantity }, now);
  }
}
