import { Inject, Injectable } from '@nestjs/common';
import type { Pool } from 'pg';
import { CatalogCache } from '../catalog/catalog-cache.js';
import type { OfferView } from '../catalog/catalog.service.js';
import { type DropState, dropState } from '../catalog/drop-state.js';
import { ClockService } from '../clock/clock.service.js';
import { PG_POOL } from '../db/database.module.js';
import { withTransaction } from '../db/tx.js';
import { ApiError } from '../http/api-error.js';
import { InventoryService } from '../inventory/inventory.service.js';
import type { PaymentStatus } from '../payments/payment-state.js';
import { type CreateDropDto, MAX_NUMBERED_QUANTITY } from './dto.js';

export type DropView = OfferView;

export interface StockView {
  stock: number;
  available: number;
  reserved: number;
  sold: number;
  state: DropState;
  serverNow: string;
}

export interface PaymentView {
  paymentId: string;
  player: string;
  recipient: string;
  offer: { id: string; name: string };
  quantity: number;
  /** The serials this payment holds or bought. Empty for pooled stock, and once an unpaid hold has been released. */
  serials: number[];
  createdAt: string;
  amountCents: number;
  status: PaymentStatus;
  orderId: string | null;
  /** Every webhook event for this payment, newest first. */
  events: { eventId: string; type: string; deliveryCount: number; outcome: string; firstReceivedAt: string; lastReceivedAt: string }[];
}

interface DropRecord {
  id: string;
  name: string;
  game_id: string;
  game_slug: string;
  game_name: string;
  category: string;
  price_cents: number;
  stock_type: string;
  stock: number;
  reserved: number;
  sold: number;
  per_player_limit: number;
  opens_at: Date;
  ends_at: Date;
}

interface PaymentRecord {
  payment_id: string;
  player: string;
  recipient: string;
  offer_id: string;
  offer_name: string;
  quantity: number;
  serials: number[];
  created_at: Date;
  amount_cents: number;
  status: PaymentStatus;
  order_id: string | null;
  events: PaymentView['events'];
}

const PAYMENTS_LIMIT = 200;

const ISO_UTC = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

/** Back-office reads and drop creation. Everything here is behind the admin role. */
@Injectable()
export class AdminService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly clock: ClockService,
    private readonly inventory: InventoryService,
    private readonly cache: CatalogCache,
  ) {}

  async createDrop(dto: CreateDropDto): Promise<DropView> {
    const opensAt = new Date(dto.opensAt);
    const endsAt = new Date(dto.endsAt);
    if (endsAt.getTime() <= opensAt.getTime()) throw new ApiError(400, 'VALIDATION_ERROR', 'endsAt must be later than opensAt');
    if (dto.stockType === 'numbered' && dto.quantity > MAX_NUMBERED_QUANTITY) {
      throw new ApiError(400, 'VALIDATION_ERROR', `quantity must not be greater than ${MAX_NUMBERED_QUANTITY} for numbered stock`);
    }
    const now = await this.clock.now();

    const id = await withTransaction(this.pool, async (client) => {
      const game = await client.query('SELECT 1 FROM games WHERE id = $1::uuid', [dto.gameId]);
      if (game.rowCount === 0) throw new ApiError(400, 'VALIDATION_ERROR', 'gameId does not exist');
      // The offer row carries its starting `stock`; the serials, which only the inventory module may write, come from createStock.
      const created = await client.query<{ id: string }>(
        `INSERT INTO offers (game_id, name, category, price_cents, stock_type, stock, per_player_limit, opens_at, ends_at, created_at, updated_at)
         VALUES ($1::uuid, $2::text, $3::text, $4::int, $5::text, $6::int, $7::int, $8::timestamptz, $9::timestamptz, $10::timestamptz, $10::timestamptz)
         RETURNING id`,
        [dto.gameId, dto.name, dto.category, dto.priceCents, dto.stockType, dto.quantity, dto.perPlayerLimit, opensAt.toISOString(), endsAt.toISOString(), now.toISOString()],
      );
      const offerId = (created.rows[0] as { id: string }).id;
      await this.inventory.createStock(client, { offerId, stockType: dto.stockType, quantity: dto.quantity }, now);
      return offerId;
    });

    // After the commit, so a catalog read that follows the version bump can already see the drop. A Redis failure is logged
    // by the cache and never fails the request: the 60 second row TTL is the backstop.
    await this.cache.bumpVersion();
    return (await this.drops({ id }))[0] as DropView;
  }

  /** Every drop, newest opening first. SHORTCUT: no paging; add it when a back office holds thousands of drops. */
  async drops(filter: { id?: string; state?: DropState } = {}): Promise<DropView[]> {
    const now = await this.clock.now();
    const result = await this.pool.query<DropRecord>(
      `SELECT o.id, o.name, g.id AS game_id, g.slug AS game_slug, g.name AS game_name, o.category, o.price_cents, o.stock_type,
              o.stock, o.reserved, o.sold, o.per_player_limit, o.opens_at, o.ends_at
       FROM offers o JOIN games g ON g.id = o.game_id
       WHERE ($1::uuid IS NULL OR o.id = $1::uuid)
       ORDER BY o.opens_at DESC, o.id`,
      [filter.id ?? null],
    );
    return result.rows.map((row) => toView(row, now)).filter((view) => filter.state === undefined || view.state === filter.state);
  }

  async stock(id: string): Promise<StockView> {
    const drop = (await this.drops({ id }))[0];
    if (!drop) throw new ApiError(404, 'OFFER_NOT_FOUND', 'Offer not found');
    return { stock: drop.stock, available: drop.available, reserved: drop.reserved, sold: drop.sold, state: drop.state, serverNow: (await this.clock.now()).toISOString() };
  }

  /** The newest payments first, each with its whole webhook history, in one query. */
  async payments(filter: { offerId?: string; status?: PaymentStatus }): Promise<PaymentView[]> {
    const result = await this.pool.query<PaymentRecord>(
      `SELECT p.id AS payment_id, bu.username AS player, ru.username AS recipient, o.id AS offer_id, o.name AS offer_name,
              r.quantity, p.amount_cents, p.status, p.created_at, ord.id AS order_id,
              COALESCE((SELECT array_agg(u.serial ORDER BY u.serial) FROM units u WHERE u.reservation_id = r.id), '{}') AS serials,
              COALESCE((
                SELECT json_agg(json_build_object(
                         'eventId', e.event_id, 'type', e.type, 'deliveryCount', e.delivery_count, 'outcome', e.outcome,
                         'firstReceivedAt', to_char(e.first_received_at AT TIME ZONE 'UTC', ${ISO_UTC}),
                         'lastReceivedAt', to_char(e.last_received_at AT TIME ZONE 'UTC', ${ISO_UTC}))
                       ORDER BY e.first_received_at DESC, e.event_id)
                FROM webhook_events e WHERE e.payment_id = p.id
              ), '[]'::json) AS events
       FROM payments p
       JOIN reservations r ON r.id = p.reservation_id
       JOIN offers o ON o.id = r.offer_id
       JOIN users bu ON bu.id = p.buyer_id
       JOIN users ru ON ru.id = r.recipient_id
       LEFT JOIN orders ord ON ord.payment_id = p.id
       WHERE ($1::uuid IS NULL OR o.id = $1::uuid) AND ($2::text IS NULL OR p.status = $2::text)
       ORDER BY p.created_at DESC, p.id
       LIMIT $3::int`,
      [filter.offerId ?? null, filter.status ?? null, PAYMENTS_LIMIT],
    );
    return result.rows.map((row) => ({
      paymentId: row.payment_id,
      player: row.player,
      recipient: row.recipient,
      offer: { id: row.offer_id, name: row.offer_name },
      quantity: row.quantity,
      serials: row.serials,
      createdAt: row.created_at.toISOString(),
      amountCents: row.amount_cents,
      status: row.status,
      orderId: row.order_id,
      events: row.events,
    }));
  }
}

function toView(row: DropRecord, now: Date): DropView {
  return {
    id: row.id,
    name: row.name,
    game: { id: row.game_id, slug: row.game_slug, name: row.game_name },
    category: row.category,
    priceCents: row.price_cents,
    currency: 'USD',
    stockType: row.stock_type,
    stock: row.stock,
    available: row.stock - row.sold - row.reserved,
    reserved: row.reserved,
    sold: row.sold,
    perPlayerLimit: row.per_player_limit,
    opensAt: row.opens_at.toISOString(),
    endsAt: row.ends_at.toISOString(),
    state: dropState(now, row.opens_at, row.ends_at, row.stock, row.reserved, row.sold),
  };
}
