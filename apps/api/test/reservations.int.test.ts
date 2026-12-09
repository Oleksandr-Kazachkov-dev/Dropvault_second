import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { hashToken, newToken } from '../src/auth/token.js';
import { ClockService } from '../src/clock/clock.service.js';
import { APP_CONFIG, loadAppConfig } from '../src/config/app-config.js';
import { migrateUp } from '../src/db/migrate.js';
import { seedIfEmpty } from '../src/db/seed.js';
import { InventoryService } from '../src/inventory/inventory.service.js';
import { ExpirySweeper } from '../src/reservations/expiry.sweeper.js';
import { FakeClock } from './support/fake-clock.js';
import { createTestPool, resetDatabase } from './support/test-db.js';

const NOW = new Date('2026-12-10T12:00:00.000Z');
const TTL_MS = 420_000;
const HOUR = 3_600_000;

interface Player {
  id: string;
  username: string;
  token: string;
}
interface Reply {
  status: number;
  json: {
    data?: { id: string; offerId: string; quantity: number; status: string; expiresAt: string; serials: number[]; recipient: string | null; serverNow: string };
    error?: { code: string; message: string };
  };
}

const fakeClock = new FakeClock(NOW);

describe('reservations and inventory', () => {
  let pool: Pool;
  let app: INestApplication;
  let url: string;
  let sweeper: ExpirySweeper;
  let admin: Player;

  const at = (ms: number): Date => new Date(NOW.getTime() + ms);

  async function createPlayers(count: number, prefix: string): Promise<Player[]> {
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
  }

  async function createOffer(options: { stockType: 'pooled' | 'numbered'; stock: number; limit: number; opensAt?: Date; endsAt?: Date }): Promise<string> {
    const game = (await pool.query<{ id: string }>('SELECT id FROM games LIMIT 1')).rows[0]?.id;
    const created = await pool.query<{ id: string }>(
      `INSERT INTO offers (game_id, name, category, price_cents, stock_type, stock, per_player_limit, opens_at, ends_at, created_at, updated_at)
       VALUES ($1::uuid, 'Test offer', 'skin', 1000, $2::text, $3::int, $4::int, $5::timestamptz, $6::timestamptz, $7::timestamptz, $7::timestamptz) RETURNING id`,
      [game, options.stockType, options.stock, options.limit, (options.opensAt ?? at(-HOUR)).toISOString(), (options.endsAt ?? at(24 * HOUR)).toISOString(), NOW.toISOString()],
    );
    const id = created.rows[0]?.id as string;
    await new InventoryService().createStock(pool, { offerId: id, stockType: options.stockType, quantity: options.stock }, NOW);
    return id;
  }

  async function call(method: string, path: string, token?: string, body?: unknown): Promise<Reply> {
    const headers: Record<string, string> = {};
    if (token) headers.cookie = `dv_session=${token}`;
    if (method !== 'GET') headers['content-type'] = 'application/json';
    const response = await fetch(`${url}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, json: (await response.json()) as Reply['json'] };
  }

  const reserve = (token: string | undefined, offerId: string, body: unknown): Promise<Reply> => call('POST', `/offers/${offerId}/reservations`, token, body);

  async function counters(offerId: string): Promise<{ reserved: number; sold: number }> {
    return (await pool.query<{ reserved: number; sold: number }>('SELECT reserved, sold FROM offers WHERE id = $1::uuid', [offerId])).rows[0] as { reserved: number; sold: number };
  }

  async function unitsSnapshot(offerId: string): Promise<string> {
    const rows = await pool.query('SELECT serial, status, reservation_id FROM units WHERE offer_id = $1::uuid ORDER BY serial', [offerId]);
    return JSON.stringify(rows.rows);
  }

  const codes = (replies: Reply[], status: number): Array<string | undefined> => replies.filter((reply) => reply.status === status).map((reply) => reply.json.error?.code);

  beforeAll(async () => {
    pool = await createTestPool();
    await resetDatabase(pool);
    await migrateUp(pool, NOW);
    await seedIfEmpty(pool, { now: NOW, playerPassword: 'player-test-pass', adminPassword: 'admin-test-pass' });
    app = (
      await Test.createTestingModule({ imports: [AppModule] })
        .overrideProvider(APP_CONFIG)
        .useValue({ ...loadAppConfig(process.env), sweepIntervalMs: 0, reservationTtlMs: TTL_MS })
        .overrideProvider(ClockService)
        .useValue(fakeClock)
        .compile()
    ).createNestApplication();
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
    sweeper = app.get(ExpirySweeper);
    const adminLogin = await fetch(`${url}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'admin-test-pass' }) });
    admin = { id: '', username: 'admin', token: /dv_session=([^;]+)/.exec(adminLogin.headers.getSetCookie()[0] ?? '')?.[1] ?? '' };
  });

  beforeEach(() => {
    fakeClock.set(NOW);
  });

  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('lets exactly the available stock through when 100 players reserve at once, three rounds in a row', async () => {
    const players = await createPlayers(100, 'burst');
    for (let round = 0; round < 3; round += 1) {
      const offerId = await createOffer({ stockType: 'pooled', stock: 10, limit: 1 });
      const replies = await Promise.all(players.map((player) => reserve(player.token, offerId, { quantity: 1 })));
      expect(replies.filter((reply) => reply.status === 201), `round ${round}`).toHaveLength(10);
      // The exact list, not `every`: `every` on an empty list is true, so a round of 500s would have passed.
      expect(codes(replies, 409), `round ${round}`).toEqual(Array<string>(90).fill('INSUFFICIENT_STOCK'));
      expect(replies.filter((reply) => reply.status !== 201 && reply.status !== 409)).toHaveLength(0);
      expect(await counters(offerId)).toEqual({ reserved: 10, sold: 0 });
      const held = await pool.query<{ n: number }>(`SELECT COALESCE(sum(quantity), 0)::int AS n FROM reservations WHERE offer_id = $1::uuid AND status = 'active'`, [offerId]);
      expect(held.rows[0]?.n).toBe(10);
    }
  });

  it('gives one winner for a contested serial, caps one player at the limit, and counts a gift against the recipient', async () => {
    const contenders = await createPlayers(20, 'serial');
    const numbered = await createOffer({ stockType: 'numbered', stock: 30, limit: 5 });
    const race = await Promise.all(contenders.map((player) => reserve(player.token, numbered, { serials: [7] })));
    expect(race.filter((reply) => reply.status === 201)).toHaveLength(1);
    expect(codes(race, 409)).toEqual(Array<string>(19).fill('SERIAL_TAKEN'));
    const units = await pool.query<{ serial: number; status: string }>(`SELECT serial, status FROM units WHERE offer_id = $1::uuid AND status <> 'free'`, [numbered]);
    expect(units.rows).toEqual([{ serial: 7, status: 'reserved' }]);
    expect(await counters(numbered)).toEqual({ reserved: 1, sold: 0 });

    const [solo] = await createPlayers(1, 'solo');
    const limited = await createOffer({ stockType: 'pooled', stock: 100, limit: 2 });
    const burst = await Promise.all(Array.from({ length: 20 }, () => reserve(solo?.token, limited, { quantity: 1 })));
    expect(burst.filter((reply) => reply.status === 201)).toHaveLength(2);
    expect(codes(burst, 409)).toEqual(Array<string>(18).fill('LIMIT_EXCEEDED'));
    expect(await counters(limited)).toEqual({ reserved: 2, sold: 0 });

    const [giver, taker] = await createPlayers(2, 'gift');
    const giftOffer = await createOffer({ stockType: 'pooled', stock: 50, limit: 1 });
    expect((await reserve(taker?.token, giftOffer, { quantity: 1 })).status).toBe(201);
    const refused = await reserve(giver?.token, giftOffer, { quantity: 1, recipient: taker?.username });
    expect([refused.status, refused.json.error?.code]).toEqual([409, 'LIMIT_EXCEEDED']);
    expect((await reserve(giver?.token, giftOffer, { quantity: 1 })).status).toBe(201);
  });

  it('keeps every serial and counter unchanged when one serial of a multi-serial request is taken', async () => {
    const [first, second] = await createPlayers(2, 'atomic');
    const offerId = await createOffer({ stockType: 'numbered', stock: 10, limit: 5 });
    expect((await reserve(first?.token, offerId, { serials: [4] })).status).toBe(201);
    const unitsBefore = await unitsSnapshot(offerId);
    const countersBefore = await counters(offerId);

    const failed = await reserve(second?.token, offerId, { serials: [3, 4, 5] });
    expect([failed.status, failed.json.error?.code]).toEqual([409, 'SERIAL_TAKEN']);
    expect(await unitsSnapshot(offerId)).toBe(unitsBefore);
    expect(await counters(offerId)).toEqual(countersBefore);
    const rows = await pool.query('SELECT 1 FROM reservations WHERE buyer_id = $1::uuid', [second?.id]);
    expect(rows.rowCount).toBe(0);
  });

  it('enforces opening and end time to the millisecond, expires at exactly expires_at, and keeps a hold made before the end for its full TTL', async () => {
    const [early, onTime, late, afterEnd] = await createPlayers(4, 'edge');
    const opensAt = at(HOUR);
    const endsAt = at(3 * HOUR);
    const offerId = await createOffer({ stockType: 'pooled', stock: 5, limit: 5, opensAt, endsAt });

    fakeClock.set(new Date(opensAt.getTime() - 1));
    const tooEarly = await reserve(early?.token, offerId, { quantity: 1 });
    expect([tooEarly.status, tooEarly.json.error?.code]).toEqual([409, 'DROP_NOT_OPEN']);
    expect(await counters(offerId)).toEqual({ reserved: 0, sold: 0 });

    fakeClock.set(opensAt);
    const opened = await reserve(onTime?.token, offerId, { quantity: 1 });
    expect(opened.status).toBe(201);
    const expiresAt = new Date(opensAt.getTime() + TTL_MS);
    expect(opened.json.data?.expiresAt).toBe(expiresAt.toISOString());

    // Still held one millisecond before expires_at, released at exactly expires_at.
    expect(await sweeper.sweep(new Date(expiresAt.getTime() - 1), offerId)).toBe(0);
    expect(await counters(offerId)).toEqual({ reserved: 1, sold: 0 });
    expect(await sweeper.sweep(expiresAt, offerId)).toBe(1);
    expect(await counters(offerId)).toEqual({ reserved: 0, sold: 0 });

    // A hold made one second before the end keeps its full TTL past the end (owner decision), while new holds are refused.
    const lastSecond = new Date(endsAt.getTime() - 1000);
    fakeClock.set(lastSecond);
    const lateHold = await reserve(late?.token, offerId, { quantity: 1 });
    expect(lateHold.status).toBe(201);
    expect(Date.parse(lateHold.json.data?.expiresAt as string)).toBe(lastSecond.getTime() + TTL_MS);

    fakeClock.set(endsAt);
    const tooLate = await reserve(afterEnd?.token, offerId, { quantity: 1 });
    expect([tooLate.status, tooLate.json.error?.code]).toEqual([409, 'DROP_ENDED']);
    expect(await sweeper.sweep(endsAt, offerId)).toBe(0);
    expect(await counters(offerId)).toEqual({ reserved: 1, sold: 0 });
    const stillMine = await call('GET', `/reservations/${lateHold.json.data?.id}`, late?.token);
    expect(stillMine.json.data).toMatchObject({ status: 'active', quantity: 1 });
  });

  it('releases each of 50 due holds exactly once when two sweepers and a lazy expiry run together', async () => {
    const holders = await createPlayers(50, 'due');
    const offerId = await createOffer({ stockType: 'numbered', stock: 100, limit: 1 });
    const placed = await Promise.all(holders.map((holder) => reserve(holder.token, offerId, { quantity: 1 })));
    expect(placed.every((reply) => reply.status === 201)).toBe(true);
    expect(await counters(offerId)).toEqual({ reserved: 50, sold: 0 });

    const due = at(TTL_MS);
    fakeClock.set(due);
    const [newcomer] = await createPlayers(1, 'newcomer');
    const [, , lazy] = await Promise.all([sweeper.sweep(due, offerId), sweeper.sweep(due, offerId), reserve(newcomer?.token, offerId, { quantity: 1 })]);
    expect(lazy.status).toBe(201);

    expect(await counters(offerId)).toEqual({ reserved: 1, sold: 0 });
    const statuses = await pool.query<{ status: string; n: number }>('SELECT status, count(*)::int AS n FROM reservations WHERE offer_id = $1::uuid GROUP BY status ORDER BY status', [offerId]);
    expect(statuses.rows).toEqual([
      { status: 'active', n: 1 },
      { status: 'expired', n: 50 },
    ]);
    const units = await pool.query<{ status: string; n: number }>('SELECT status, count(*)::int AS n FROM units WHERE offer_id = $1::uuid GROUP BY status ORDER BY status', [offerId]);
    expect(units.rows).toEqual([
      { status: 'free', n: 99 },
      { status: 'reserved', n: 1 },
    ]);
  });

  it('still counts a due hold that a confirmation in flight has locked, so the limit holds at the expiry instant', async () => {
    const [player] = await createPlayers(1, 'instant');
    const offerId = await createOffer({ stockType: 'pooled', stock: 10, limit: 2 });
    const held = await reserve(player?.token, offerId, { quantity: 2 });
    expect(held.status).toBe(201);

    // A success webhook that was received just before expiry is still working: it holds this row's lock, so the
    // sweeper (SKIP LOCKED) cannot release the hold and a new reserve sees the hold as due but not released.
    const confirmation = await pool.connect();
    try {
      await confirmation.query('BEGIN');
      await confirmation.query('SELECT 1 FROM reservations WHERE id = $1::uuid FOR UPDATE', [held.json.data?.id]);
      fakeClock.set(at(TTL_MS));
      const extra = await reserve(player?.token, offerId, { quantity: 1 });
      expect([extra.status, extra.json.error?.code], 'the 2 units about to be confirmed still count against the limit of 2').toEqual([409, 'LIMIT_EXCEEDED']);
    } finally {
      await confirmation.query('ROLLBACK');
      confirmation.release();
    }
    // Nothing holds the row any more, so the due hold is released and the player has room again.
    expect((await reserve(player?.token, offerId, { quantity: 1 })).status).toBe(201);
    expect(await counters(offerId)).toEqual({ reserved: 1, sold: 0 });
  });

  it('keeps releasing the other due holds when one hold cannot be released', async () => {
    const [stuck, fine] = await createPlayers(2, 'poison');
    const poisoned = await createOffer({ stockType: 'pooled', stock: 10, limit: 5 });
    const healthy = await createOffer({ stockType: 'pooled', stock: 10, limit: 5 });
    const first = await reserve(stuck?.token, poisoned, { quantity: 2 });
    fakeClock.set(at(1000));
    const second = await reserve(fine?.token, healthy, { quantity: 2 });
    expect([first.status, second.status]).toEqual([201, 201]);
    // Drift the counter by hand so releasing the first hold would take `reserved` below zero, which the CHECK refuses.
    await pool.query('UPDATE offers SET reserved = 0 WHERE id = $1::uuid', [poisoned]);

    await sweeper.sweep(at(TTL_MS + 5000));

    // The earlier hold sorts first and fails; the sweep skips it instead of stopping for every offer.
    const status = async (id: unknown): Promise<string | undefined> => (await pool.query<{ status: string }>('SELECT status FROM reservations WHERE id = $1::uuid', [id])).rows[0]?.status;
    expect(await status(second.json.data?.id)).toBe('expired');
    expect(await counters(healthy)).toEqual({ reserved: 0, sold: 0 });
    expect(await status(first.json.data?.id)).toBe('active');
    await pool.query("UPDATE reservations SET status = 'expired' WHERE offer_id = $1::uuid", [poisoned]);
  });

  it('lets the next buyer take the last unit from a due hold without waiting for the sweeper', async () => {
    const [first, second] = await createPlayers(2, 'lazy');
    const offerId = await createOffer({ stockType: 'pooled', stock: 1, limit: 1 });
    const held = await reserve(first?.token, offerId, { quantity: 1 });
    expect(held.status).toBe(201);
    const blocked = await reserve(second?.token, offerId, { quantity: 1 });
    expect([blocked.status, blocked.json.error?.code]).toEqual([409, 'INSUFFICIENT_STOCK']);

    fakeClock.set(at(TTL_MS - 1));
    expect((await reserve(second?.token, offerId, { quantity: 1 })).json.error?.code, 'one millisecond before expiry the unit is still held').toBe('INSUFFICIENT_STOCK');
    fakeClock.set(at(TTL_MS));
    const taken = await reserve(second?.token, offerId, { quantity: 1 });
    expect(taken.status).toBe(201);
    expect(await counters(offerId)).toEqual({ reserved: 1, sold: 0 });
    expect((await call('GET', `/reservations/${held.json.data?.id}`, first?.token)).json.data?.status).toBe('expired');
  });

  it('shows a reservation only to its buyer, reports expiry as soon as it is due, and returns the units', async () => {
    const [buyer, other] = await createPlayers(2, 'owner');
    const offerId = await createOffer({ stockType: 'numbered', stock: 10, limit: 5 });
    const made = await reserve(buyer?.token, offerId, { serials: [2, 3] });
    const id = made.json.data?.id as string;
    expect(made.json.data).toMatchObject({ offerId, quantity: 2, status: 'active', serials: [2, 3], recipient: null });

    const mine = await call('GET', `/reservations/${id}`, buyer?.token);
    expect(mine.status).toBe(200);
    expect(mine.json.data).toMatchObject({ status: 'active', serials: [2, 3], serverNow: NOW.toISOString(), expiresAt: at(TTL_MS).toISOString() });
    expect((await call('GET', `/me/reservations?offerId=${offerId}`, buyer?.token)).json).toMatchObject({ data: [{ id }] });

    const notFound = { error: { code: 'RESERVATION_NOT_FOUND', message: 'Reservation not found' } };
    for (const token of [other?.token, admin.token]) {
      const denied = await call('GET', `/reservations/${id}`, token);
      expect(denied.status).toBe(404);
      expect(denied.json).toEqual(notFound);
    }
    expect((await call('GET', '/reservations/3f2b1c9e-5d4a-4c3b-8a7f-1e2d3c4b5a69', buyer?.token)).json).toEqual(notFound);
    expect((await call('GET', `/reservations/${id}`)).status).toBe(401);

    fakeClock.set(at(TTL_MS));
    const expired = await call('GET', `/reservations/${id}`, buyer?.token);
    expect(expired.json.data).toMatchObject({ status: 'expired', serials: [] });
    expect(await counters(offerId)).toEqual({ reserved: 0, sold: 0 });
    expect((await call('GET', `/me/reservations?offerId=${offerId}`, buyer?.token)).json).toMatchObject({ data: [] });
    const free = await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM units WHERE offer_id = $1::uuid AND status = 'free'`, [offerId]);
    expect(free.rows[0]?.n).toBe(10);
  });

  it('gifts only to another existing player, counts the units for the recipient, and creates nothing on a bad recipient', async () => {
    const [giver, friend] = await createPlayers(2, 'present');
    const offerId = await createOffer({ stockType: 'pooled', stock: 20, limit: 3 });

    for (const recipient of ['nobody-here', 'admin']) {
      const refused = await reserve(giver?.token, offerId, { quantity: 1, recipient });
      expect([refused.status, refused.json.error?.code], recipient).toEqual([404, 'RECIPIENT_NOT_FOUND']);
    }
    const toSelf = await reserve(giver?.token, offerId, { quantity: 1, recipient: giver?.username });
    expect([toSelf.status, toSelf.json.error?.code]).toEqual([400, 'VALIDATION_ERROR']);
    expect((await pool.query('SELECT 1 FROM reservations WHERE offer_id = $1::uuid', [offerId])).rowCount).toBe(0);
    expect(await counters(offerId)).toEqual({ reserved: 0, sold: 0 });

    const gift = await reserve(giver?.token, offerId, { quantity: 2, recipient: friend?.username.toUpperCase() });
    expect(gift.status).toBe(201);
    expect(gift.json.data?.recipient).toBe(friend?.username);
    const row = await pool.query<{ buyer_id: string; recipient_id: string }>('SELECT buyer_id, recipient_id FROM reservations WHERE id = $1::uuid', [gift.json.data?.id]);
    expect(row.rows[0]).toEqual({ buyer_id: giver?.id, recipient_id: friend?.id });
    expect((await reserve(friend?.token, offerId, { quantity: 2 })).json.error?.code, 'the gift already used 2 of the recipient limit of 3').toBe('LIMIT_EXCEEDED');
    expect((await reserve(friend?.token, offerId, { quantity: 1 })).status).toBe(201);
  });

  it('rejects malformed requests, unknown serials and non-players before touching stock', async () => {
    const [player] = await createPlayers(1, 'strict');
    const pooled = await createOffer({ stockType: 'pooled', stock: 10, limit: 5 });
    const numbered = await createOffer({ stockType: 'numbered', stock: 10, limit: 5 });
    const invalid: Array<[string, string, unknown]> = [
      ['no quantity', pooled, {}],
      ['quantity 0', pooled, { quantity: 0 }],
      ['quantity 11', pooled, { quantity: 11 }],
      ['fractional quantity', pooled, { quantity: 1.5 }],
      ['serials on pooled stock', pooled, { serials: [1] }],
      ['empty serials', numbered, { serials: [] }],
      ['duplicate serials', numbered, { serials: [2, 2] }],
      ['quantity that disagrees with serials', numbered, { quantity: 3, serials: [1, 2] }],
      ['unknown property', pooled, { quantity: 1, price: 1 }],
      // Beyond the database's 32-bit integer: a client mistake, not a server error.
      ['serial beyond 32 bits', numbered, { serials: [3_000_000_000] }],
      ['serial in exponent form', numbered, { serials: [1e21] }],
      // JSON null is not "absent": it must be refused here, not reach the service and fail as a 500.
      ['null quantity on pooled stock', pooled, { quantity: null }],
      ['null quantity on numbered stock', numbered, { quantity: null }],
      ['null serials on numbered stock', numbered, { serials: null }],
      ['null serials beside a quantity', numbered, { quantity: 1, serials: null }],
      ['null recipient', pooled, { quantity: 1, recipient: null }],
    ];
    for (const [label, offerId, body] of invalid) {
      const reply = await reserve(player?.token, offerId, body);
      expect([reply.status, reply.json.error?.code], label).toEqual([400, 'VALIDATION_ERROR']);
    }
    const unknownSerial = await reserve(player?.token, numbered, { serials: [999] });
    expect([unknownSerial.status, unknownSerial.json.error?.code]).toEqual([400, 'UNKNOWN_SERIAL']);
    expect((await reserve(player?.token, '3f2b1c9e-5d4a-4c3b-8a7f-1e2d3c4b5a69', { quantity: 1 })).json.error?.code).toBe('OFFER_NOT_FOUND');
    expect((await reserve(undefined, pooled, { quantity: 1 })).status).toBe(401);
    expect((await reserve(admin.token, pooled, { quantity: 1 })).status).toBe(403);

    expect(await counters(pooled)).toEqual({ reserved: 0, sold: 0 });
    expect(await counters(numbered)).toEqual({ reserved: 0, sold: 0 });
    expect((await pool.query('SELECT 1 FROM reservations WHERE buyer_id = $1::uuid', [player?.id])).rowCount).toBe(0);
  });
});
