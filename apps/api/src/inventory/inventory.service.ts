import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { ApiError } from '../http/api-error.js';

export interface PooledHold {
  offerId: string;
  reservationId: string;
  quantity: number;
}

export interface SerialHold {
  offerId: string;
  reservationId: string;
  serials: readonly number[];
}

/** A hold that is being given back. */
export interface HeldReservation {
  id: string;
  offerId: string;
  quantity: number;
}

type StockType = 'pooled' | 'numbered';

/**
 * The only code that changes stock counters or unit status (invariant 3).
 * Every method runs on the caller's open transaction and takes `now` from the caller (invariant 5).
 * Order inside a transaction is always offers first, then units (decision 2), so holds, releases
 * and sales can never wait on each other in a circle.
 */
@Injectable()
export class InventoryService {
  /** Hold `quantity` units of a pooled offer, or throw DROP_NOT_OPEN, DROP_ENDED or INSUFFICIENT_STOCK. */
  async holdPooled(client: PoolClient, hold: PooledHold, now: Date): Promise<void> {
    await this.holdCounters(client, hold.offerId, hold.quantity, 'pooled', now);
  }

  /** Hold exactly these serials, all or none. Returns them in ascending order. */
  async holdSerials(client: PoolClient, hold: SerialHold, now: Date): Promise<number[]> {
    await this.holdCounters(client, hold.offerId, hold.serials.length, 'numbered', now);
    const taken = await client.query(
      `UPDATE units SET status = 'reserved', reservation_id = $2::uuid, updated_at = $4::timestamptz
       WHERE offer_id = $1::uuid AND serial = ANY($3::int[]) AND status = 'free'`,
      [hold.offerId, hold.reservationId, hold.serials, now.toISOString()],
    );
    // Throwing rolls back the caller's transaction, so a partly taken request leaves nothing behind.
    if (taken.rowCount !== hold.serials.length) throw await this.explainMissingSerials(client, hold.offerId, hold.serials);
    return [...hold.serials].sort((a, b) => a - b);
  }

  /** Hold the `quantity` lowest free serials. Returns the serials it took. */
  async holdAny(client: PoolClient, hold: PooledHold, now: Date): Promise<number[]> {
    await this.holdCounters(client, hold.offerId, hold.quantity, 'numbered', now);
    const taken = await client.query<{ serial: number }>(
      `UPDATE units SET status = 'reserved', reservation_id = $2::uuid, updated_at = $4::timestamptz
       WHERE id IN (
         SELECT id FROM units WHERE offer_id = $1::uuid AND status = 'free' ORDER BY serial LIMIT $3::int FOR UPDATE SKIP LOCKED
       ) RETURNING serial`,
      [hold.offerId, hold.reservationId, hold.quantity, now.toISOString()],
    );
    if (taken.rowCount !== hold.quantity) throw new ApiError(409, 'INSUFFICIENT_STOCK', 'Not enough stock left');
    return taken.rows.map((row) => row.serial).sort((a, b) => a - b);
  }

  /** Give a hold back: counters go down and its serials become free again. The caller makes sure it releases a hold only once. */
  async release(client: PoolClient, held: HeldReservation, now: Date): Promise<void> {
    await client.query('UPDATE offers SET reserved = reserved - $2::int, updated_at = $3::timestamptz WHERE id = $1::uuid', [held.offerId, held.quantity, now.toISOString()]);
    await client.query(
      `UPDATE units SET status = 'free', reservation_id = NULL, updated_at = $2::timestamptz
       WHERE reservation_id = $1::uuid AND status = 'reserved'`,
      [held.id, now.toISOString()],
    );
  }

  /**
   * Turn a hold into a sale after a verified payment: `reserved` goes down and `sold` up by the same amount, and the
   * held serials become sold. The caller makes sure the hold is live and sells it only once.
   */
  async sell(client: PoolClient, held: HeldReservation, now: Date): Promise<void> {
    const offer = await client.query<{ stock_type: StockType }>(
      'UPDATE offers SET reserved = reserved - $2::int, sold = sold + $2::int, updated_at = $3::timestamptz WHERE id = $1::uuid RETURNING stock_type',
      [held.offerId, held.quantity, now.toISOString()],
    );
    const units = await client.query(
      `UPDATE units SET status = 'sold', updated_at = $2::timestamptz WHERE reservation_id = $1::uuid AND status = 'reserved'`,
      [held.id, now.toISOString()],
    );
    // A numbered hold must own exactly its quantity of serials; anything else means the counters have drifted.
    if (offer.rows[0]?.stock_type === 'numbered' && units.rowCount !== held.quantity) throw new Error(`Reservation ${held.id} holds ${units.rowCount} serials, expected ${held.quantity}`);
  }

  /**
   * Create the stock of a new offer whose row (with its `stock` count) the caller inserted in this transaction.
   * A numbered offer gets serials 1..quantity, all free. A pooled offer is only that counter, so there is nothing to create.
   */
  async createStock(client: Pick<PoolClient, 'query'>, offer: { offerId: string; stockType: StockType; quantity: number }, now: Date): Promise<void> {
    if (offer.stockType !== 'numbered') return;
    await client.query(
      `INSERT INTO units (offer_id, serial, status, reservation_id, updated_at)
       SELECT $1::uuid, s, 'free', NULL, $3::timestamptz FROM generate_series(1, $2::int) AS s`,
      [offer.offerId, offer.quantity, now.toISOString()],
    );
  }

  /** Raise `reserved` in one statement that checks the window and the free stock. The CHECK constraint on offers backs it up. */
  private async holdCounters(client: PoolClient, offerId: string, quantity: number, stockType: StockType, now: Date): Promise<void> {
    const updated = await client.query(
      `UPDATE offers SET reserved = reserved + $2::int, updated_at = $3::timestamptz
       WHERE id = $1::uuid AND stock_type = $4::text AND opens_at <= $3::timestamptz AND ends_at > $3::timestamptz
         AND stock - sold - reserved >= $2::int
       RETURNING id`,
      [offerId, quantity, now.toISOString(), stockType],
    );
    if (updated.rowCount === 1) return;
    throw await this.explainRefusal(client, offerId, stockType, now);
  }

  /** Work out why the counters refused, so the client gets the specific reason. */
  private async explainRefusal(client: PoolClient, offerId: string, stockType: StockType, now: Date): Promise<Error> {
    const offer = await client.query<{ opens_at: Date; ends_at: Date; stock_type: StockType }>(
      'SELECT opens_at, ends_at, stock_type FROM offers WHERE id = $1::uuid',
      [offerId],
    );
    const row = offer.rows[0];
    if (!row) return new ApiError(404, 'OFFER_NOT_FOUND', 'Offer not found');
    if (row.stock_type !== stockType) return new Error(`Offer ${offerId} holds ${row.stock_type} stock, not ${stockType}`);
    if (now.getTime() < row.opens_at.getTime()) return new ApiError(409, 'DROP_NOT_OPEN', 'This drop has not opened yet');
    if (now.getTime() >= row.ends_at.getTime()) return new ApiError(409, 'DROP_ENDED', 'This drop has ended');
    return new ApiError(409, 'INSUFFICIENT_STOCK', 'Not enough stock left');
  }

  private async explainMissingSerials(client: PoolClient, offerId: string, serials: readonly number[]): Promise<ApiError> {
    const existing = await client.query<{ n: number }>('SELECT count(*)::int AS n FROM units WHERE offer_id = $1::uuid AND serial = ANY($2::int[])', [offerId, serials]);
    if ((existing.rows[0]?.n ?? 0) < serials.length) return new ApiError(400, 'UNKNOWN_SERIAL', 'One or more of those serial numbers do not exist');
    return new ApiError(409, 'SERIAL_TAKEN', 'One or more of those serials is already taken');
  }
}
