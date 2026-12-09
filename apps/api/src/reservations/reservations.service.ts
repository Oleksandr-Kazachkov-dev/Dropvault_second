import { Inject, Injectable } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import type { SessionUser } from '../auth/session-user.js';
import { ClockService } from '../clock/clock.service.js';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { PG_POOL } from '../db/database.module.js';
import { withTransaction } from '../db/tx.js';
import { ApiError } from '../http/api-error.js';
import { InventoryService } from '../inventory/inventory.service.js';
import type { CreateReservationDto } from './dto.js';
import { ExpirySweeper } from './expiry.sweeper.js';

export interface ReservationView {
  id: string;
  offerId: string;
  quantity: number;
  status: 'active' | 'confirmed' | 'expired';
  expiresAt: string;
  serials: number[];
  /** The gift recipient's username, or null when the buyer keeps the units. */
  recipient: string | null;
  serverNow: string;
}

interface ViewRow {
  id: string;
  offer_id: string;
  quantity: number;
  status: ReservationView['status'];
  expires_at: Date;
  buyer_id: string;
  recipient_id: string;
  recipient_username: string;
  serials: number[];
}

type Want = { kind: 'pooled'; quantity: number } | { kind: 'any'; quantity: number } | { kind: 'serials'; serials: number[] };

const VIEW_SELECT = `SELECT r.id, r.offer_id, r.quantity, r.status, r.expires_at, r.buyer_id, r.recipient_id, ru.username AS recipient_username,
    COALESCE((SELECT array_agg(u.serial ORDER BY u.serial) FROM units u WHERE u.reservation_id = r.id), ARRAY[]::int[]) AS serials
  FROM reservations r JOIN users ru ON ru.id = r.recipient_id`;

function badRequest(message: string): ApiError {
  return new ApiError(400, 'VALIDATION_ERROR', message);
}

function notFound(): ApiError {
  return new ApiError(404, 'RESERVATION_NOT_FOUND', 'Reservation not found');
}

@Injectable()
export class ReservationsService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly clock: ClockService,
    private readonly inventory: InventoryService,
    private readonly sweeper: ExpirySweeper,
  ) {}

  /** Hold units for the signed-in player, for themselves or as a gift. All or nothing. */
  async reserve(user: SessionUser, offerId: string, body: CreateReservationDto): Promise<ReservationView> {
    const now = await this.clock.now();
    const want = await this.resolveWant(offerId, body);
    const recipient = await this.resolveRecipient(user, body.recipient);
    // Give back anything already due on this offer first, so its units are available to this request.
    await this.sweeper.sweep(now, offerId);
    const expiresAt = new Date(now.getTime() + this.config.reservationTtlMs);

    return withTransaction(this.pool, async (client) => {
      // Lock order (decision 2): recipient/offer advisory lock, then the reservation row, then offers, then units.
      await this.enforceLimit(client, recipient.id, offerId, want.kind === 'serials' ? want.serials.length : want.quantity);
      const quantity = want.kind === 'serials' ? want.serials.length : want.quantity;
      const created = await client.query<{ id: string }>(
        `INSERT INTO reservations (offer_id, buyer_id, recipient_id, quantity, status, expires_at, created_at, updated_at)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::int, 'active', $5::timestamptz, $6::timestamptz, $6::timestamptz) RETURNING id`,
        [offerId, user.id, recipient.id, quantity, expiresAt.toISOString(), now.toISOString()],
      );
      const id = created.rows[0]?.id as string;
      const hold = { offerId, reservationId: id };
      let serials: number[] = [];
      if (want.kind === 'pooled') await this.inventory.holdPooled(client, { ...hold, quantity }, now);
      else if (want.kind === 'any') serials = await this.inventory.holdAny(client, { ...hold, quantity }, now);
      else serials = await this.inventory.holdSerials(client, { ...hold, serials: want.serials }, now);
      return { id, offerId, quantity, status: 'active' as const, expiresAt: expiresAt.toISOString(), serials, recipient: recipient.username, serverNow: now.toISOString() };
    });
  }

  /** One of the caller's own reservations. A hold that is due is released first, so the answer is never stale. */
  async get(user: SessionUser, id: string): Promise<ReservationView> {
    const now = await this.clock.now();
    let row = await this.findOwn(id, user.id);
    if (row.status === 'active' && row.expires_at.getTime() <= now.getTime()) {
      await this.sweeper.expireOne(now, { reservationId: id });
      row = await this.findOwn(id, user.id);
    }
    return this.toView(row, now);
  }

  /** The caller's live holds, newest first, optionally for one offer. */
  async listActive(user: SessionUser, offerId: string | undefined): Promise<ReservationView[]> {
    const now = await this.clock.now();
    const result = await this.pool.query<ViewRow>(
      `${VIEW_SELECT}
       WHERE r.buyer_id = $1::uuid AND r.status = 'active' AND r.expires_at > $2::timestamptz AND ($3::uuid IS NULL OR r.offer_id = $3::uuid)
       ORDER BY r.created_at DESC, r.id`,
      [user.id, now.toISOString(), offerId ?? null],
    );
    return result.rows.map((row) => this.toView(row, now));
  }

  /** Check the request fits the offer's stock type and say which way to hold. */
  private async resolveWant(offerId: string, body: CreateReservationDto): Promise<Want> {
    const offer = await this.pool.query<{ stock_type: 'pooled' | 'numbered' }>('SELECT stock_type FROM offers WHERE id = $1::uuid', [offerId]);
    const stockType = offer.rows[0]?.stock_type;
    if (!stockType) throw new ApiError(404, 'OFFER_NOT_FOUND', 'Offer not found');
    if (stockType === 'pooled') {
      if (body.serials !== undefined) throw badRequest('This offer has pooled stock; ask for a quantity, not serials');
      if (body.quantity === undefined) throw badRequest('quantity is required');
      return { kind: 'pooled', quantity: body.quantity };
    }
    if (body.serials !== undefined) {
      if (body.quantity !== undefined && body.quantity !== body.serials.length) throw badRequest('quantity must match the number of serials');
      return { kind: 'serials', serials: [...body.serials].sort((a, b) => a - b) };
    }
    if (body.quantity === undefined) throw badRequest('Give a quantity, or the serials you want');
    return { kind: 'any', quantity: body.quantity };
  }

  /** Who ends up owning the units: the caller, or the named player for a gift. */
  private async resolveRecipient(user: SessionUser, requested: string | undefined): Promise<{ id: string; username: string | null }> {
    if (requested === undefined) return { id: user.id, username: null };
    const username = requested.trim().toLowerCase();
    if (username === user.username) throw badRequest('You cannot gift to yourself');
    const found = await this.pool.query<{ id: string; username: string }>("SELECT id, username FROM users WHERE username = $1::text AND role = 'player'", [username]);
    const recipient = found.rows[0];
    if (!recipient) throw new ApiError(404, 'RECIPIENT_NOT_FOUND', 'Recipient not found');
    return recipient;
  }

  /**
   * Per-recipient limit, atomic: parallel requests for the same recipient and offer queue on one advisory lock,
   * and the count is taken under it. The limit is read from the offer, never fixed in code.
   * Every `active` hold counts, due or not. The sweep that runs before this has already released each due hold it
   * could lock, so a due hold still `active` here is one that a confirmation in flight has locked, and that
   * confirmation may still turn it into an order. Not counting it let one player pass the limit at the expiry instant.
   */
  private async enforceLimit(client: PoolClient, recipientId: string, offerId: string, quantity: number): Promise<void> {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [`${recipientId}:${offerId}`]);
    const result = await client.query<{ per_player_limit: number | null; held: number }>(
      `SELECT (SELECT per_player_limit FROM offers WHERE id = $2::uuid) AS per_player_limit,
              COALESCE(SUM(quantity), 0)::int AS held
       FROM reservations
       WHERE recipient_id = $1::uuid AND offer_id = $2::uuid AND status IN ('confirmed', 'active')`,
      [recipientId, offerId],
    );
    const row = result.rows[0];
    if (row?.per_player_limit == null) throw new ApiError(404, 'OFFER_NOT_FOUND', 'Offer not found');
    if (row.held + quantity > row.per_player_limit) {
      throw new ApiError(409, 'LIMIT_EXCEEDED', `Limit of ${row.per_player_limit} per player for this drop would be exceeded`);
    }
  }

  /** The caller's reservation, or 404. A reservation of someone else gets the same 404, so nothing about it is revealed. */
  private async findOwn(id: string, buyerId: string): Promise<ViewRow> {
    const result = await this.pool.query<ViewRow>(`${VIEW_SELECT} WHERE r.id = $1::uuid AND r.buyer_id = $2::uuid`, [id, buyerId]);
    const row = result.rows[0];
    if (!row) throw notFound();
    return row;
  }

  private toView(row: ViewRow, now: Date): ReservationView {
    const due = row.status === 'active' && row.expires_at.getTime() <= now.getTime();
    return {
      id: row.id,
      offerId: row.offer_id,
      quantity: row.quantity,
      status: due ? 'expired' : row.status,
      expiresAt: row.expires_at.toISOString(),
      serials: row.serials,
      recipient: row.recipient_id === row.buyer_id ? null : row.recipient_username,
      serverNow: now.toISOString(),
    };
  }
}
