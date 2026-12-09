import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { Pool } from 'pg';
import { ClockService } from '../clock/clock.service.js';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { PG_POOL } from '../db/database.module.js';
import { withTransaction } from '../db/tx.js';
import { InventoryService } from '../inventory/inventory.service.js';

export interface ExpiryScope {
  offerId?: string;
  reservationId?: string;
  /** Holds to leave alone: the ones a sweep has already failed to release. */
  skipIds?: readonly string[];
}

/** Releasing one particular hold failed. It carries the hold's id so a sweep can skip that hold and go on. */
class HoldReleaseError extends Error {
  constructor(
    readonly holdId: string,
    cause: unknown,
  ) {
    super(`Hold ${holdId} could not be released: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
  }
}

/**
 * Releases holds whose time is up (decision 3). Safe to run repeatedly and on several workers: each hold is
 * picked with FOR UPDATE SKIP LOCKED in its own small transaction and flipped from active to expired exactly once.
 */
@Injectable()
export class ExpirySweeper implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ExpirySweeper.name);
  private timer: NodeJS.Timeout | undefined;
  private running = false;

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly clock: ClockService,
    private readonly inventory: InventoryService,
  ) {}

  onModuleInit(): void {
    if (this.config.sweepIntervalMs <= 0) return;
    this.timer = setInterval(() => void this.tick(), this.config.sweepIntervalMs);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  /**
   * Release every hold due at `now`, for one offer or for all. Returns how many this call released.
   * SHORTCUT: one transaction per hold, so a request that finds hundreds due waits for all of them;
   * bound the lazy path per request and leave the rest to the timer if a drop ends with thousands of holds.
   * A hold that cannot be released (its offer's counters have drifted) is logged and skipped for the rest of this
   * sweep, so one bad hold cannot stop the release of every other one. It stays `active` and is tried again next time.
   */
  async sweep(now: Date, offerId?: string): Promise<number> {
    let released = 0;
    const skipIds: string[] = [];
    for (;;) {
      try {
        if (!(await this.expireOne(now, { offerId, skipIds }))) return released;
        released += 1;
      } catch (error) {
        if (!(error instanceof HoldReleaseError)) throw error;
        skipIds.push(error.holdId);
        this.logger.error(error.message);
      }
    }
  }

  /** Release one due hold in the scope. Returns false when nothing due is left that this call can take. */
  async expireOne(now: Date, scope: ExpiryScope = {}): Promise<boolean> {
    // A plain read first: on the request path almost nothing is due, and this skips opening a transaction.
    if (!(await this.anyDue(now, scope))) return false;
    return withTransaction(this.pool, async (client) => {
      const due = await client.query<{ id: string; offer_id: string; quantity: number }>(
        `SELECT id, offer_id, quantity FROM reservations
         WHERE status = 'active' AND expires_at <= $1::timestamptz
           AND ($2::uuid IS NULL OR offer_id = $2::uuid) AND ($3::uuid IS NULL OR id = $3::uuid)
           AND id <> ALL($4::uuid[])
         ORDER BY expires_at LIMIT 1 FOR UPDATE SKIP LOCKED`,
        [now.toISOString(), scope.offerId ?? null, scope.reservationId ?? null, scope.skipIds ?? []],
      );
      const hold = due.rows[0];
      if (!hold) return false;
      const flipped = await client.query("UPDATE reservations SET status = 'expired', updated_at = $2::timestamptz WHERE id = $1::uuid AND status = 'active'", [hold.id, now.toISOString()]);
      if (flipped.rowCount !== 1) return false;
      try {
        await this.inventory.release(client, { id: hold.id, offerId: hold.offer_id, quantity: hold.quantity }, now);
      } catch (error) {
        // Rethrown inside the transaction, so it rolls back and the hold stays active.
        throw new HoldReleaseError(hold.id, error);
      }
      return true;
    });
  }

  private async anyDue(now: Date, scope: ExpiryScope): Promise<boolean> {
    const result = await this.pool.query(
      `SELECT 1 FROM reservations
       WHERE status = 'active' AND expires_at <= $1::timestamptz
         AND ($2::uuid IS NULL OR offer_id = $2::uuid) AND ($3::uuid IS NULL OR id = $3::uuid)
         AND id <> ALL($4::uuid[])
       LIMIT 1`,
      [now.toISOString(), scope.offerId ?? null, scope.reservationId ?? null, scope.skipIds ?? []],
    );
    return result.rowCount === 1;
  }

  private async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.sweep(await this.clock.now());
    } catch (error) {
      // A timer has no caller to throw to: log it and try again on the next tick.
      this.logger.error(`Expiry sweep failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.running = false;
    }
  }
}
