import { Inject, Injectable } from '@nestjs/common';
import type { Pool } from 'pg';
import type { SessionUser } from '../auth/session-user.js';
import { ClockService } from '../clock/clock.service.js';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { PG_POOL } from '../db/database.module.js';
import { withTransaction } from '../db/tx.js';
import { ApiError } from '../http/api-error.js';
import type { PaymentStatus } from './payment-state.js';
import { ProviderClient } from './provider.client.js';

export interface PaymentView {
  status: PaymentStatus;
  orderId?: string;
  receiptId?: string;
}

@Injectable()
export class PaymentsService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly clock: ClockService,
    private readonly provider: ProviderClient,
  ) {}

  /**
   * Start paying for one of the caller's live holds. One payment per reservation: asking again returns the same one.
   * The payment row is committed first; the provider is called only afterwards, so no lock is held during the call.
   * If the provider fails the payment stays pending, the hold keeps running, and the caller can simply try again.
   */
  async checkout(user: SessionUser, reservationId: string): Promise<{ paymentId: string; payUrl: string }> {
    const now = await this.clock.now();
    const webPublicUrl = this.config.webPublicUrl;
    if (!webPublicUrl) throw new Error('WEB_PUBLIC_URL is not set');

    const payment = await withTransaction(this.pool, async (client) => {
      // The reservation row lock (position 3 in decision 2) serializes this with expiry and with webhooks for the same hold.
      const found = await client.query<{ buyer_id: string; status: string; expires_at: Date; quantity: number; price_cents: number }>(
        `SELECT r.buyer_id, r.status, r.expires_at, r.quantity, o.price_cents
         FROM reservations r JOIN offers o ON o.id = r.offer_id WHERE r.id = $1::uuid FOR UPDATE OF r`,
        [reservationId],
      );
      const reservation = found.rows[0];
      if (!reservation || reservation.buyer_id !== user.id) throw new ApiError(404, 'RESERVATION_NOT_FOUND', 'Reservation not found');
      if (reservation.status === 'confirmed') throw new ApiError(409, 'RESERVATION_ALREADY_PAID', 'This reservation has already been paid');
      if (reservation.status !== 'active' || reservation.expires_at.getTime() <= now.getTime()) throw new ApiError(409, 'RESERVATION_EXPIRED', 'This hold has expired');

      await client.query(
        `INSERT INTO payments (reservation_id, buyer_id, amount_cents, currency, status, created_at, updated_at)
         VALUES ($1::uuid, $2::uuid, $3::int, 'USD', 'pending', $4::timestamptz, $4::timestamptz)
         ON CONFLICT (reservation_id) DO NOTHING`,
        [reservationId, user.id, reservation.quantity * reservation.price_cents, now.toISOString()],
      );
      const stored = await client.query<{ id: string; amount_cents: number; currency: string }>('SELECT id, amount_cents, currency FROM payments WHERE reservation_id = $1::uuid', [reservationId]);
      return stored.rows[0] as { id: string; amount_cents: number; currency: string };
    });

    const registered = await this.provider.register({
      paymentId: payment.id,
      amountCents: payment.amount_cents,
      currency: payment.currency,
      returnUrl: `${webPublicUrl}/checkout/return?payment=${payment.id}`,
    });
    return { paymentId: payment.id, payUrl: registered.payUrl };
  }

  /** The caller's own payment. Someone else's payment gets the same 404 as one that does not exist. */
  async get(user: SessionUser, paymentId: string): Promise<PaymentView> {
    const result = await this.pool.query<{ status: PaymentStatus; order_id: string | null; receipt_id: string | null }>(
      `SELECT p.status, o.id AS order_id, rc.id AS receipt_id
       FROM payments p LEFT JOIN orders o ON o.payment_id = p.id LEFT JOIN receipts rc ON rc.order_id = o.id
       WHERE p.id = $1::uuid AND p.buyer_id = $2::uuid`,
      [paymentId, user.id],
    );
    const row = result.rows[0];
    if (!row) throw new ApiError(404, 'PAYMENT_NOT_FOUND', 'Payment not found');
    return { status: row.status, ...(row.order_id ? { orderId: row.order_id } : {}), ...(row.receipt_id ? { receiptId: row.receipt_id } : {}) };
  }
}
