import { createHash } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { ClockService } from '../src/clock/clock.service.js';
import { APP_CONFIG, loadAppConfig } from '../src/config/app-config.js';
import { migrateUp } from '../src/db/migrate.js';
import { seedIfEmpty } from '../src/db/seed.js';
import { FakeClock } from './support/fake-clock.js';
import { createTestPool, resetDatabase } from './support/test-db.js';

const SEED_TIME = new Date('2026-12-10T12:00:00.000Z');
const PLAYER_PASSWORD = 'player-test-pass';
const ADMIN_PASSWORD = 'admin-test-pass';
const SESSION_MS = 12 * 60 * 60 * 1000;

interface Running {
  app: INestApplication;
  url: string;
}

interface Reply<T> {
  status: number;
  json: T;
  setCookie: string[];
}

interface UserBody {
  data: { id: string; username: string; role: string };
}
interface ErrorBody {
  error: { code: string; message: string };
}
interface ClockBody {
  data: { now: string };
}
interface PlayersBody {
  data: Array<{ username: string; token: string }>;
}

async function start(verifyMode: boolean, clock?: FakeClock): Promise<Running> {
  let builder = Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(APP_CONFIG)
    .useValue({ ...loadAppConfig(process.env), verifyMode });
  if (clock) builder = builder.overrideProvider(ClockService).useValue(clock);
  const app = (await builder.compile()).createNestApplication();
  await app.listen(0, '127.0.0.1');
  return { app, url: await app.getUrl() };
}

async function call<T = unknown>(base: string, method: string, path: string, options: { body?: unknown; token?: string; contentType?: string } = {}): Promise<Reply<T>> {
  const headers: Record<string, string> = {};
  if (options.token) headers.cookie = `dv_session=${options.token}`;
  if (method !== 'GET') headers['content-type'] = options.contentType ?? 'application/json';
  const body = options.body === undefined ? undefined : typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
  const response = await fetch(`${base}${path}`, { method, headers, body });
  const text = await response.text();
  return { status: response.status, json: (text ? JSON.parse(text) : undefined) as T, setCookie: response.headers.getSetCookie() };
}

async function loginAs(base: string, username: string, password: string): Promise<string> {
  const reply = await call(base, 'POST', '/auth/login', { body: { username, password } });
  expect(reply.status).toBe(200);
  const token = /dv_session=([^;]+)/.exec(reply.setCookie[0] ?? '')?.[1];
  if (!token) throw new Error('login did not set the session cookie');
  return token;
}

describe('auth, roles and verify hooks', () => {
  let pool: Pool;
  let live: Running;
  let verifyOff: Running;
  let fakeClock: FakeClock;
  let fake: Running;
  let adminToken: string;

  beforeAll(async () => {
    pool = await createTestPool();
    await resetDatabase(pool);
    await migrateUp(pool, SEED_TIME);
    await seedIfEmpty(pool, { now: SEED_TIME, playerPassword: PLAYER_PASSWORD, adminPassword: ADMIN_PASSWORD });
    fakeClock = new FakeClock(SEED_TIME);
    live = await start(true);
    verifyOff = await start(false);
    fake = await start(false, fakeClock);
    adminToken = await loginAs(live.url, 'admin', ADMIN_PASSWORD);
  });

  afterAll(async () => {
    await Promise.all([live.app.close(), verifyOff.app.close(), fake.app.close()]);
    await pool.end();
  });

  it('logs in with a 12 h httpOnly cookie, stores only a hash, and gives wrong user and wrong password the same answer', async () => {
    const wrongPassword = await call<ErrorBody>(live.url, 'POST', '/auth/login', { body: { username: 'alice', password: 'not-the-password' } });
    const unknownUser = await call<ErrorBody>(live.url, 'POST', '/auth/login', { body: { username: 'nobody', password: 'not-the-password' } });
    expect(wrongPassword.status).toBe(401);
    expect(wrongPassword.json).toEqual({ error: { code: 'INVALID_CREDENTIALS', message: 'Invalid username or password' } });
    expect(unknownUser.status).toBe(401);
    expect(unknownUser.json).toEqual(wrongPassword.json);

    const reply = await call<UserBody>(live.url, 'POST', '/auth/login', { body: { username: 'Alice', password: PLAYER_PASSWORD } });
    expect(reply.status).toBe(200);
    expect(reply.json.data).toMatchObject({ username: 'alice', role: 'player' });
    const cookie = reply.setCookie[0] ?? '';
    expect(cookie).toMatch(/^dv_session=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).toMatch(/Path=\//);
    expect(cookie).toMatch(/Max-Age=43200/);

    const token = /dv_session=([^;]+)/.exec(cookie)?.[1] ?? '';
    const stored = await pool.query<{ token_hash: string }>('SELECT token_hash FROM sessions WHERE token_hash = $1::text', [createHash('sha256').update(token).digest('hex')]);
    expect(stored.rowCount).toBe(1);
    const plain = await pool.query('SELECT 1 FROM sessions WHERE token_hash = $1::text', [token]);
    expect(plain.rowCount).toBe(0);

    const me = await call<UserBody>(live.url, 'GET', '/auth/me', { token });
    expect(me.json.data).toMatchObject({ username: 'alice', role: 'player' });
    expect((await call(live.url, 'POST', '/auth/logout', { token })).status).toBe(200);
    expect((await call(live.url, 'GET', '/auth/me', { token })).status).toBe(401);
  });

  it('answers 401 without a session, 403 for a player on admin routes, 200 for an admin', async () => {
    expect((await call(live.url, 'GET', '/auth/me')).status).toBe(401);
    expect((await call(live.url, 'GET', '/admin/test/clock')).status).toBe(401);

    const playerToken = await loginAs(live.url, 'bob', PLAYER_PASSWORD);
    const forbidden = await call<ErrorBody>(live.url, 'GET', '/admin/test/clock', { token: playerToken });
    expect(forbidden.status).toBe(403);
    expect(forbidden.json.error.code).toBe('FORBIDDEN');

    expect((await call(live.url, 'GET', '/admin/test/clock', { token: adminToken })).status).toBe(200);
  });

  it('returns 404 for every /admin/test route when VERIFY_MODE is off, even for an admin', async () => {
    const token = await loginAs(verifyOff.url, 'admin', ADMIN_PASSWORD);
    expect((await call(verifyOff.url, 'GET', '/admin/test/clock', { token })).status).toBe(404);
    expect((await call(verifyOff.url, 'POST', '/admin/test/clock/advance', { token, body: { ms: 1000 } })).status).toBe(404);
    expect((await call(verifyOff.url, 'POST', '/admin/test/players', { token, body: { count: 1, prefix: 'x' } })).status).toBe(404);
  });

  it('shifts the shared business clock by exactly the advanced time, and ignores the stored shift when VERIFY_MODE is off', async () => {
    const clock = live.app.get(ClockService);
    const advanced = await call<ClockBody>(live.url, 'POST', '/admin/test/clock/advance', { token: adminToken, body: { ms: 60_000 } });
    expect(advanced.status).toBe(200);
    expect(Math.abs(Date.parse(advanced.json.data.now) - (Date.now() + 60_000))).toBeLessThan(1000);
    expect(Math.abs((await clock.now()).getTime() - (Date.now() + 60_000))).toBeLessThan(1000);
    expect(Math.abs(clock.systemNow().getTime() - Date.now())).toBeLessThan(1000);

    const unshifted = await verifyOff.app.get(ClockService).now();
    expect(Math.abs(unshifted.getTime() - Date.now())).toBeLessThan(1000);

    const reset = await call(live.url, 'PUT', '/admin/test/clock', { token: adminToken, body: { offsetMs: 0 } });
    expect(reset.status).toBe(200);
    expect(Math.abs((await clock.now()).getTime() - Date.now())).toBeLessThan(1000);
    expect((await call(live.url, 'POST', '/admin/test/clock/advance', { token: adminToken, body: { ms: -1 } })).status).toBe(400);
  });

  it('creates bulk test players whose tokens log them in, and rejects non-JSON state changes', async () => {
    const created = await call<PlayersBody>(live.url, 'POST', '/admin/test/players', { token: adminToken, body: { count: 3, prefix: 'load' } });
    expect(created.status).toBe(201);
    expect(created.json.data).toHaveLength(3);
    for (const player of created.json.data) {
      const me = await call<UserBody>(live.url, 'GET', '/auth/me', { token: player.token });
      expect(me.json.data).toMatchObject({ username: player.username, role: 'player' });
    }
    // A bulk player has no usable password: whatever is sent is refused, including the password of the dummy hash that
    // stands in for an unknown or unusable account, so that path costs the same as any other.
    for (const password of ['dropvault-no-such-user', '!']) {
      const login = await call(live.url, 'POST', '/auth/login', { body: { username: created.json.data[0]?.username, password } });
      expect([password, login.status]).toEqual([password, 401]);
    }
    expect((await call(live.url, 'POST', '/admin/test/players', { token: adminToken, body: { count: 601, prefix: 'load' } })).status).toBe(400);
    expect((await call(live.url, 'POST', '/admin/test/players', { token: adminToken, body: { count: 1, prefix: 'load' } })).status).toBe(409);

    const formPost = await call(live.url, 'POST', '/auth/login', { body: 'username=alice&password=x', contentType: 'text/plain' });
    expect(formPost.status).toBe(415);
  });

  it('expires a session at exactly 12 h after login, judged by the unshifted system clock', async () => {
    const token = await loginAs(fake.url, 'carol', PLAYER_PASSWORD);
    fakeClock.advance(SESSION_MS - 1);
    expect((await call(fake.url, 'GET', '/auth/me', { token })).status).toBe(200);
    fakeClock.advance(1);
    expect((await call(fake.url, 'GET', '/auth/me', { token })).status).toBe(401);
  });
});
