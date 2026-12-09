import { Inject, Injectable } from '@nestjs/common';
import type { Pool } from 'pg';
import { hashToken, newToken } from '../auth/token.js';
import { ClockService } from '../clock/clock.service.js';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { PG_POOL } from '../db/database.module.js';
import { ApiError } from '../http/api-error.js';

export interface TestPlayer {
  username: string;
  token: string;
}

export interface ClockState {
  now: string;
  offsetMs: number;
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === '23505';
}

/** Test hooks for the proof tests. Reachable only with VERIFY_MODE on and an admin session. */
@Injectable()
export class VerifyService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly clock: ClockService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** Create `count` players and a live session for each in one statement. They have no password and can only use their token. */
  async createPlayers(prefix: string, count: number): Promise<TestPlayer[]> {
    const now = this.clock.systemNow();
    const players = Array.from({ length: count }, (_, index) => ({ username: `${prefix}-${index + 1}`, token: newToken() }));
    try {
      await this.pool.query(
        `WITH input AS (
           SELECT * FROM unnest($2::text[], $3::text[]) AS i(username, token_hash)
         ), created AS (
           INSERT INTO users (username, password_hash, role, created_at, updated_at)
           SELECT username, '!', 'player', $1::timestamptz, $1::timestamptz FROM input
           RETURNING id, username
         )
         INSERT INTO sessions (token_hash, user_id, expires_at, created_at)
         SELECT i.token_hash, c.id, $4::timestamptz, $1::timestamptz FROM created c JOIN input i USING (username)`,
        [
          now.toISOString(),
          players.map((player) => player.username),
          players.map((player) => hashToken(player.token)),
          new Date(now.getTime() + this.config.sessionTtlMs).toISOString(),
        ],
      );
    } catch (error) {
      if (isUniqueViolation(error)) throw new ApiError(409, 'USERNAME_TAKEN', 'Some of those test usernames already exist');
      throw error;
    }
    return players;
  }

  async clockState(): Promise<ClockState> {
    return { now: (await this.clock.now()).toISOString(), offsetMs: await this.clock.offsetMs() };
  }

  async setClockOffset(offsetMs: number): Promise<ClockState> {
    await this.clock.setOffsetMs(offsetMs, this.clock.systemNow());
    return this.clockState();
  }

  async advanceClock(ms: number): Promise<ClockState> {
    await this.clock.advanceOffsetMs(ms, this.clock.systemNow());
    return this.clockState();
  }
}
