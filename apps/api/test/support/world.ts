import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';
import { AppModule } from '../../src/app.module.js';
import { hashToken, newToken } from '../../src/auth/token.js';
import { ClockService } from '../../src/clock/clock.service.js';
import { APP_CONFIG, type AppConfig, loadAppConfig } from '../../src/config/app-config.js';
import { migrateUp } from '../../src/db/migrate.js';
import { seedIfEmpty } from '../../src/db/seed.js';
import { insertUnits } from '../../src/inventory/create-stock.js';
import { FakeClock } from './fake-clock.js';
import { createTestPool, resetDatabase } from './test-db.js';

export const NOW = new Date('2026-12-10T12:00:00.000Z');
export const HOUR = 3_600_000;
export const TTL_MS = 420_000;

export interface Player {
  id: string;
  username: string;
  token: string;
}

export interface Reply<T = Record<string, unknown>> {
  status: number;
  json: { data?: T; error?: { code: string; message: string } };
}

export interface OfferOptions {
  stockType: 'pooled' | 'numbered';
  stock: number;
  limit: number;
  priceCents?: number;
  opensAt?: Date;
  endsAt?: Date;
}

/** A running api on an ephemeral port, a fake clock it reads, and helpers to set up players and offers. */
export interface World {
  pool: Pool;
  app: INestApplication;
  url: string;
  clock: FakeClock;
  admin: Player;
  at(ms: number): Date;
  createPlayers(count: number, prefix: string): Promise<Player[]>;
  createOffer(options: OfferOptions): Promise<string>;
  call<T = Record<string, unknown>>(method: string, path: string, token?: string, body?: unknown): Promise<Reply<T>>;
  reserve(token: string | undefined, offerId: string, body: unknown): Promise<Reply>;
  counters(offerId: string): Promise<{ reserved: number; sold: number }>;
  close(): Promise<void>;
}

export interface ProviderOverride {
  provide: unknown;
  useValue: unknown;
}

/**
 * Start the whole app against the test database with a fake clock. `config` overrides the environment settings;
 * `overrides` replace providers that talk to the outside world (for example the mailer).
 */
export async function startWorld(config: Partial<AppConfig> = {}, overrides: ProviderOverride[] = []): Promise<World> {
  const pool = await createTestPool();
  await resetDatabase(pool);
  await migrateUp(pool, NOW);
  await seedIfEmpty(pool, { now: NOW, playerPassword: 'player-test-pass', adminPassword: 'admin-test-pass' });

  const clock = new FakeClock(NOW);
  let builder = Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(APP_CONFIG)
    .useValue({ ...loadAppConfig(process.env), sweepIntervalMs: 0, reservationTtlMs: TTL_MS, ...config })
    .overrideProvider(ClockService)
    .useValue(clock);
  for (const { provide, useValue } of overrides) builder = builder.overrideProvider(provide).useValue(useValue);
  const app = (await builder.compile()).createNestApplication({ rawBody: true });
  await app.listen(0, '127.0.0.1');
  const url = await app.getUrl();

  const at = (ms: number): Date => new Date(NOW.getTime() + ms);

  async function call<T = Record<string, unknown>>(method: string, path: string, token?: string, body?: unknown): Promise<Reply<T>> {
    const headers: Record<string, string> = {};
    if (token) headers.cookie = `dv_session=${token}`;
    if (method !== 'GET') headers['content-type'] = 'application/json';
    const response = await fetch(`${url}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, json: (await response.json()) as Reply<T>['json'] };
  }

  const login = await fetch(`${url}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'admin-test-pass' }) });
  const admin: Player = { id: '', username: 'admin', token: /dv_session=([^;]+)/.exec(login.headers.getSetCookie()[0] ?? '')?.[1] ?? '' };

  return {
    pool,
    app,
    url,
    clock,
    admin,
    at,
    call,
    reserve: (token, offerId, body) => call('POST', `/offers/${offerId}/reservations`, token, body),

    async createPlayers(count, prefix) {
      const names = Array.from({ length: count }, (_, index) => `${prefix}-${index + 1}`);
      const tokens = new Map(names.map((name) => [name, newToken()]));
      const users = await pool.query<{ id: string; username: string }>(
        `INSERT INTO users (username, password_hash, role, created_at, updated_at)
         SELECT n, '!', 'player', $2::timestamptz, $2::timestamptz FROM unnest($1::text[]) AS n RETURNING id, username`,
        [names, NOW.toISOString()],
      );
      await pool.query(
        `INSERT INTO sessions (token_hash, user_id, expires_at, created_at)
         SELECT t.hash, t.user_id, $3::timestamptz, $4::timestamptz FROM unnest($1::text[], $2::uuid[]) AS t(hash, user_id)`,
        [users.rows.map((user) => hashToken(tokens.get(user.username) as string)), users.rows.map((user) => user.id), at(30 * 24 * HOUR).toISOString(), NOW.toISOString()],
      );
      return users.rows.map((user) => ({ id: user.id, username: user.username, token: tokens.get(user.username) as string }));
    },

    async createOffer(options) {
      const game = (await pool.query<{ id: string }>('SELECT id FROM games LIMIT 1')).rows[0]?.id;
      const created = await pool.query<{ id: string }>(
        `INSERT INTO offers (game_id, name, category, price_cents, stock_type, stock, per_player_limit, opens_at, ends_at, created_at, updated_at)
         VALUES ($1::uuid, 'Test offer', 'skin', $8::int, $2::text, $3::int, $4::int, $5::timestamptz, $6::timestamptz, $7::timestamptz, $7::timestamptz) RETURNING id`,
        [game, options.stockType, options.stock, options.limit, (options.opensAt ?? at(-HOUR)).toISOString(), (options.endsAt ?? at(24 * HOUR)).toISOString(), NOW.toISOString(), options.priceCents ?? 1000],
      );
      const id = created.rows[0]?.id as string;
      if (options.stockType === 'numbered') {
        await insertUnits(pool, Array.from({ length: options.stock }, (_, index) => ({ offerId: id, serial: index + 1, soldReservationId: null })), NOW);
      }
      return id;
    },

    async counters(offerId) {
      return (await pool.query<{ reserved: number; sold: number }>('SELECT reserved, sold FROM offers WHERE id = $1::uuid', [offerId])).rows[0] as { reserved: number; sold: number };
    },

    async close() {
      await app.close();
      await pool.end();
    },
  };
}
