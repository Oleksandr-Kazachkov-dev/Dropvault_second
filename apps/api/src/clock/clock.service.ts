import { Inject, Injectable } from '@nestjs/common';
import type { Pool } from 'pg';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { PG_POOL } from '../db/database.module.js';
import { systemNow } from './system-time.js';

const OFFSET_KEY = 'clock_offset_ms';
/** Keeps system time plus the offset inside the range a Date can hold. */
export const MAX_OFFSET_MS = 10 * 365 * 24 * 60 * 60 * 1000;

/**
 * The only source of business time in the api (invariant 5).
 * `now()` is system time plus a shared offset that exists only in VERIFY_MODE, so every api instance
 * agrees on it. `systemNow()` is for transport and security checks and is never shifted.
 */
@Injectable()
export class ClockService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** Business time. Outside VERIFY_MODE this is system time and reads nothing from the database. */
  async now(): Promise<Date> {
    const system = systemNow();
    if (!this.config.verifyMode) return system;
    return new Date(system.getTime() + (await this.offsetMs()));
  }

  /** Real time, for session expiry and webhook timestamp tolerance. Never shifted. */
  systemNow(): Date {
    return systemNow();
  }

  async offsetMs(): Promise<number> {
    const result = await this.pool.query<{ value: string }>('SELECT value FROM app_settings WHERE key = $1::text', [OFFSET_KEY]);
    return Number(result.rows[0]?.value ?? 0);
  }

  /** Set the offset to an exact value (0 resets it). */
  async setOffsetMs(offsetMs: number, at: Date): Promise<void> {
    await this.pool.query(
      `INSERT INTO app_settings (key, value, updated_at) VALUES ($1::text, $2::text, $3::timestamptz)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at`,
      [OFFSET_KEY, String(Math.min(offsetMs, MAX_OFFSET_MS)), at.toISOString()],
    );
  }

  /** Add to the offset in one atomic statement, so concurrent advances never lose an update. */
  async advanceOffsetMs(ms: number, at: Date): Promise<void> {
    await this.pool.query(
      `INSERT INTO app_settings (key, value, updated_at) VALUES ($1::text, LEAST($2::bigint, $4::bigint)::text, $3::timestamptz)
       ON CONFLICT (key) DO UPDATE SET value = LEAST(app_settings.value::bigint + $2::bigint, $4::bigint)::text, updated_at = EXCLUDED.updated_at`,
      [OFFSET_KEY, ms, at.toISOString(), MAX_OFFSET_MS],
    );
  }
}
