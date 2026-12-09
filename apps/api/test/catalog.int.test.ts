import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Redis } from 'ioredis';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { ClockService } from '../src/clock/clock.service.js';
import { APP_CONFIG, loadAppConfig } from '../src/config/app-config.js';
import { migrateUp } from '../src/db/migrate.js';
import { seedIfEmpty } from '../src/db/seed.js';
import { FakeClock } from './support/fake-clock.js';
import { createTestPool, resetDatabase } from './support/test-db.js';

const NOW = new Date('2026-12-10T12:00:00.000Z');
const PLAYER_PASSWORD = 'player-test-pass';
const HOUR = 3_600_000;
const STATIC_KEYS = ['category', 'endsAt', 'gameId', 'gameName', 'gameSlug', 'id', 'name', 'opensAt', 'priceCents', 'stockType'];

interface Running {
  app: INestApplication;
  url: string;
}

interface Offer {
  id: string;
  name: string;
  game: { id: string; slug: string; name: string };
  category: string;
  priceCents: number;
  stockType: string;
  stock: number;
  available: number;
  reserved: number;
  sold: number;
  perPlayerLimit: number;
  opensAt: string;
  endsAt: string;
  state: string;
  serverNow: string;
}
interface PageBody {
  data: { items: Offer[]; page: number; pageSize: number; total: number; serverNow: string };
}
interface UnitsBody {
  data: { units: Array<{ serial: number; state: string; mine: boolean }>; serverNow: string };
}
interface ErrorBody {
  error: { code: string; message: string };
}

const fakeClock = new FakeClock(NOW);

async function start(redisUrl: string | undefined): Promise<Running> {
  const app = (
    await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(APP_CONFIG)
      .useValue({ ...loadAppConfig(process.env), redisUrl })
      .overrideProvider(ClockService)
      .useValue(fakeClock)
      .compile()
  ).createNestApplication();
  await app.listen(0, '127.0.0.1');
  return { app, url: await app.getUrl() };
}

async function get<T>(base: string, path: string, token?: string): Promise<{ status: number; json: T }> {
  const response = await fetch(`${base}${path}`, { headers: token ? { cookie: `dv_session=${token}` } : {} });
  return { status: response.status, json: (await response.json()) as T };
}

async function loginToken(base: string, username: string): Promise<string> {
  const response = await fetch(`${base}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password: PLAYER_PASSWORD }),
  });
  return /dv_session=([^;]+)/.exec(response.headers.getSetCookie()[0] ?? '')?.[1] ?? '';
}

/** Every item of a query, following pages of 100. */
async function fetchAll(base: string, query: string): Promise<Offer[]> {
  const items: Offer[] = [];
  for (let page = 1; ; page += 1) {
    const reply = await get<PageBody>(base, `/offers?${query}${query ? '&' : ''}page=${page}&pageSize=100`);
    expect(reply.status).toBe(200);
    items.push(...reply.json.data.items);
    if (items.length >= reply.json.data.total || reply.json.data.items.length === 0) return items;
  }
}

describe('catalog API', () => {
  let pool: Pool;
  let redis: Redis;
  let cached: Running;
  let noRedis: Running;

  const ids = async (where: string, params: unknown[] = []): Promise<string[]> => {
    const result = await pool.query<{ id: string }>(`SELECT o.id FROM offers o JOIN games g ON g.id = o.game_id WHERE ${where} ORDER BY o.id`, params);
    return result.rows.map((row) => row.id);
  };

  beforeAll(async () => {
    const redisUrl = process.env.REDIS_URL;
    if (!redisUrl) throw new Error('REDIS_URL must be set for the catalog tests');
    pool = await createTestPool();
    await resetDatabase(pool);
    await migrateUp(pool, NOW);
    await seedIfEmpty(pool, { now: NOW, playerPassword: PLAYER_PASSWORD, adminPassword: 'admin-test-pass' });
    redis = new Redis(redisUrl);
    await redis.incr('catalog:version');
    cached = await start(redisUrl);
    noRedis = await start('redis://127.0.0.1:1');
  });

  afterAll(async () => {
    await Promise.all([cached.app.close(), noRedis.app.close()]);
    redis.disconnect();
    await pool.end();
  });

  it('returns exactly the seeded offers each filter selects, alone and combined, with correct counters and state', async () => {
    const games = (await pool.query<{ id: string }>('SELECT id FROM games ORDER BY slug')).rows;
    const iso = (offsetMs: number): string => new Date(NOW.getTime() + offsetMs).toISOString();
    const open = 'o.opens_at <= $1::timestamptz AND o.ends_at > $1::timestamptz';
    const cases: Array<{ label: string; query: string; where: string; params: unknown[] }> = [
      { label: 'games', query: `games=${games[0]?.id},${games[1]?.id}`, where: 'o.game_id = ANY($1::uuid[])', params: [[games[0]?.id, games[1]?.id]] },
      { label: 'category', query: 'category=skin', where: `o.category = 'skin'`, params: [] },
      { label: 'price range', query: 'priceMin=1000&priceMax=2500', where: 'o.price_cents BETWEEN 1000 AND 2500', params: [] },
      { label: 'opening range', query: `opensFrom=${encodeURIComponent(iso(-24 * HOUR))}&opensTo=${encodeURIComponent(iso(24 * HOUR))}`, where: 'o.opens_at BETWEEN $1::timestamptz AND $2::timestamptz', params: [iso(-24 * HOUR), iso(24 * HOUR)] },
      { label: 'search', query: 'q=cinder', where: `o.name ILIKE '%cinder%' OR g.name ILIKE '%cinder%'`, params: [] },
      { label: 'state upcoming', query: 'state=upcoming', where: 'o.opens_at > $1::timestamptz', params: [NOW] },
      { label: 'state ended', query: 'state=ended', where: 'o.ends_at <= $1::timestamptz', params: [NOW] },
      { label: 'state sold_out', query: 'state=sold_out', where: `${open} AND o.stock - o.sold - o.reserved = 0`, params: [NOW] },
      { label: 'state live', query: 'state=live', where: `${open} AND o.stock - o.sold - o.reserved > 0`, params: [NOW] },
    ];

    const sample = (
      await pool.query<{ id: string; game_id: string; price_cents: number; opens_at: Date; name: string }>(
        `SELECT o.id, o.game_id, o.price_cents, o.opens_at, o.name FROM offers o
         WHERE o.category = 'skin' AND ${open} AND o.stock - o.sold - o.reserved > 0 ORDER BY o.id LIMIT 1`,
        [NOW],
      )
    ).rows[0];
    if (!sample) throw new Error('seed has no live skin offer');
    const around = (offsetMs: number): string => new Date(sample.opens_at.getTime() + offsetMs).toISOString();
    cases.push({
      label: 'all filters combined',
      query: `games=${sample.game_id}&category=skin&priceMin=${sample.price_cents - 1}&priceMax=${sample.price_cents + 1000}&state=live&opensFrom=${encodeURIComponent(around(-HOUR))}&opensTo=${encodeURIComponent(around(HOUR))}&q=${encodeURIComponent(sample.name.split(' ')[0] ?? '')}`,
      where: `o.game_id = $2::uuid AND o.category = 'skin' AND o.price_cents BETWEEN $3::int AND $4::int AND ${open} AND o.stock - o.sold - o.reserved > 0
              AND o.opens_at BETWEEN $5::timestamptz AND $6::timestamptz AND (o.name ILIKE $7::text OR g.name ILIKE $7::text)`,
      params: [NOW, sample.game_id, sample.price_cents - 1, sample.price_cents + 1000, around(-HOUR), around(HOUR), `%${sample.name.split(' ')[0]}%`],
    });

    for (const { label, query, where, params } of cases) {
      const expected = await ids(where, params);
      expect(expected.length, `${label}: the SQL expectation must not be empty`).toBeGreaterThan(0);
      const actual = (await fetchAll(cached.url, query)).map((offer) => offer.id).sort();
      expect(actual, label).toEqual(expected);
    }
    expect((await fetchAll(cached.url, `games=${sample.game_id}&category=skin&state=live`)).map((offer) => offer.id)).toContain(sample.id);

    const everything = await fetchAll(cached.url, '');
    const truth = await pool.query<{ id: string; available: number; reserved: number; sold: number; state: string }>(
      `SELECT id, stock - sold - reserved AS available, reserved, sold,
              CASE WHEN ends_at <= $1::timestamptz THEN 'ended' WHEN opens_at > $1::timestamptz THEN 'upcoming'
                   WHEN stock - sold - reserved = 0 THEN 'sold_out' ELSE 'live' END AS state
       FROM offers`,
      [NOW],
    );
    expect(everything).toHaveLength(150);
    const byId = new Map(truth.rows.map((row) => [row.id, row]));
    for (const offer of everything) {
      const row = byId.get(offer.id);
      expect({ available: offer.available, reserved: offer.reserved, sold: offer.sold, state: offer.state }).toEqual({
        available: row?.available,
        reserved: row?.reserved,
        sold: row?.sold,
        state: row?.state,
      });
    }
  });

  it('paginates, lists live drops first, reports serverNow, and rejects invalid filters with 400', async () => {
    const first = await get<PageBody>(cached.url, '/offers');
    expect(first.json.data).toMatchObject({ page: 1, pageSize: 24, total: 150, serverNow: NOW.toISOString() });
    expect(first.json.data.items).toHaveLength(24);
    expect((await get<PageBody>(cached.url, '/offers?page=7')).json.data.items).toHaveLength(6);
    expect((await get<PageBody>(cached.url, '/offers?page=8')).json.data.items).toHaveLength(0);

    const rank: Record<string, number> = { live: 0, upcoming: 1, sold_out: 2, ended: 3 };
    const ranks = (await fetchAll(cached.url, '')).map((offer) => rank[offer.state] ?? 99);
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));

    const nothing = await get<PageBody>(cached.url, '/offers?q=%25');
    expect(nothing.json.data.total, 'a literal % in the search must not act as a wildcard').toBe(0);
    expect((await get<PageBody>(cached.url, '/offers?q=_')).json.data.total).toBe(0);

    const bad = [
      'priceMin=500&priceMax=100',
      `opensFrom=${encodeURIComponent('2026-12-12T00:00:00Z')}&opensTo=${encodeURIComponent('2026-12-11T00:00:00Z')}`,
      'opensFrom=2026-12-12T00:00:00',
      'games=not-a-uuid',
      `games=${Array.from({ length: 11 }, () => '3f2b1c9e-5d4a-4c3b-8a7f-1e2d3c4b5a69').join(',')}`,
      'state=bogus',
      'category=hat',
      `q=${'x'.repeat(101)}`,
      'pageSize=101',
      'page=0',
      'priceMin=-1',
      'unknown=1',
      'priceMin=99999999999',
      'priceMax=2147483648',
      `opensFrom=${encodeURIComponent('2026-365T00:00:00Z')}`,
      `opensTo=${encodeURIComponent('2026-W01-1T00:00:00Z')}`,
      `opensFrom=${encodeURIComponent('0000-01-01T00:00:00Z')}`,
    ];
    for (const query of bad) {
      const reply = await get<ErrorBody>(cached.url, `/offers?${query}`);
      expect(reply.status, query).toBe(400);
      expect(reply.json.error.code, query).toBe('VALIDATION_ERROR');
    }
  });

  it('caches only static rows for 60 s, yet shows reserved counters and state changes at once', async () => {
    await redis.incr('catalog:version');
    const before = new Set(await redis.keys('catalog:v*:*'));
    const warm = await fetchAll(cached.url, 'category=battle_pass');
    const added = (await redis.keys('catalog:v*:*')).filter((key) => !before.has(key));
    expect(added).toHaveLength(1);
    const key = added[0] as string;
    expect(await redis.ttl(key)).toBeGreaterThan(0);
    expect(await redis.ttl(key)).toBeLessThanOrEqual(60);

    const rows = JSON.parse((await redis.get(key)) as string) as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(warm.length);
    for (const row of rows) expect(Object.keys(row).sort()).toEqual(STATIC_KEYS);

    const target = warm.find((offer) => offer.state === 'live' && offer.stockType === 'pooled' && offer.available > 1);
    if (!target) throw new Error('seed has no live pooled battle pass with stock left');
    await pool.query('UPDATE offers SET reserved = stock - sold WHERE id = $1::uuid', [target.id]);
    const after = (await fetchAll(cached.url, 'category=battle_pass')).find((offer) => offer.id === target.id);
    expect(after).toMatchObject({ available: 0, reserved: target.reserved + target.available, state: 'sold_out' });

    await pool.query('UPDATE offers SET reserved = $2::int WHERE id = $1::uuid', [target.id, target.reserved]);
    expect((await fetchAll(cached.url, 'category=battle_pass')).find((offer) => offer.id === target.id)).toMatchObject({ available: target.available, state: 'live' });

    // Static fields really come from the cache until the version is bumped.
    await pool.query(`UPDATE offers SET name = 'Renamed in SQL' WHERE id = $1::uuid`, [target.id]);
    const stale = (await fetchAll(cached.url, 'category=battle_pass')).find((offer) => offer.id === target.id);
    expect(stale?.name, 'still the cached name').toBe(target.name);
    await redis.incr('catalog:version');
    const fresh = (await fetchAll(cached.url, 'category=battle_pass')).find((offer) => offer.id === target.id);
    expect(fresh?.name, 'new version, new rows').toBe('Renamed in SQL');
  });

  it('still answers correctly, and quickly, when Redis is unreachable', async () => {
    const expected = await ids(`o.category = 'skin'`);
    const started = Date.now();
    const offers = await fetchAll(noRedis.url, 'category=skin');
    expect(Date.now() - started).toBeLessThan(3000);
    expect(offers.map((offer) => offer.id).sort()).toEqual(expected);
  });

  it('serves one offer and its serial window, marking only the signed-in holder as mine', async () => {
    const numbered = (
      await pool.query<{ id: string; stock: number }>(
        `SELECT id, stock FROM offers WHERE stock_type = 'numbered' AND sold > 0 AND opens_at <= $1::timestamptz AND ends_at > $1::timestamptz AND stock - sold - reserved > 0 ORDER BY id LIMIT 1`,
        [NOW],
      )
    ).rows[0];
    if (!numbered) throw new Error('seed has no live numbered offer with sales');

    const one = await get<{ data: Offer }>(cached.url, `/offers/${numbered.id}`);
    expect(one.json.data).toMatchObject({ id: numbered.id, stockType: 'numbered', state: 'live', serverNow: NOW.toISOString() });
    expect(one.json.data.game.name).toEqual(expect.any(String));
    expect((await get<ErrorBody>(cached.url, '/offers/3f2b1c9e-5d4a-4c3b-8a7f-1e2d3c4b5a69')).json.error.code).toBe('OFFER_NOT_FOUND');
    expect((await get<ErrorBody>(cached.url, '/offers/not-a-uuid')).status).toBe(400);

    const players = (await pool.query<{ id: string; username: string }>(`SELECT id, username FROM users WHERE username IN ('alice', 'bob')`)).rows;
    const alice = players.find((player) => player.username === 'alice') as { id: string };
    const freeSerial = (await pool.query<{ serial: number }>(`SELECT serial FROM units WHERE offer_id = $1::uuid AND status = 'free' ORDER BY serial LIMIT 1`, [numbered.id])).rows[0]?.serial as number;
    const hold = await pool.query<{ id: string }>(
      `INSERT INTO reservations (offer_id, buyer_id, recipient_id, quantity, expires_at, created_at, updated_at)
       VALUES ($1::uuid, $2::uuid, $2::uuid, 1, $3::timestamptz + interval '7 minutes', $3::timestamptz, $3::timestamptz) RETURNING id`,
      [numbered.id, alice.id, NOW],
    );
    await pool.query(`UPDATE units SET status = 'reserved', reservation_id = $1::uuid WHERE offer_id = $2::uuid AND serial = $3::int`, [hold.rows[0]?.id, numbered.id, freeSerial]);
    await pool.query('UPDATE offers SET reserved = reserved + 1 WHERE id = $1::uuid', [numbered.id]);

    const truth = await pool.query<{ serial: number; status: string }>('SELECT serial, status FROM units WHERE offer_id = $1::uuid ORDER BY serial', [numbered.id]);
    const window = await get<UnitsBody>(cached.url, `/offers/${numbered.id}/units?from=1&to=${numbered.stock}`);
    expect(window.json.data.units.map(({ serial, state }) => ({ serial, state }))).toEqual(truth.rows.map((row) => ({ serial: row.serial, state: row.status })));
    expect(window.json.data.units.some((unit) => unit.mine)).toBe(false);

    const asAlice = await get<UnitsBody>(cached.url, `/offers/${numbered.id}/units?from=1&to=${numbered.stock}`, await loginToken(cached.url, 'alice'));
    expect(asAlice.json.data.units.filter((unit) => unit.mine).map((unit) => unit.serial)).toEqual([freeSerial]);
    const asBob = await get<UnitsBody>(cached.url, `/offers/${numbered.id}/units?from=1&to=${numbered.stock}`, await loginToken(cached.url, 'bob'));
    expect(asBob.json.data.units.some((unit) => unit.mine)).toBe(false);

    const pooled = (await pool.query<{ id: string }>(`SELECT id FROM offers WHERE stock_type = 'pooled' LIMIT 1`)).rows[0]?.id;
    for (const path of [
      `/offers/${numbered.id}/units?from=1&to=501`,
      `/offers/${numbered.id}/units?from=5&to=2`,
      `/offers/${pooled}/units`,
      `/offers/${numbered.id}/units?from=99999999990&to=99999999999`,
    ]) {
      expect((await get<ErrorBody>(cached.url, path)).status, path).toBe(400);
    }
  });

  it('lists every game by name for the filters, without a session', async () => {
    const expected = (await pool.query<{ id: string; slug: string; name: string }>('SELECT id, slug, name FROM games ORDER BY name, id')).rows;
    expect(expected.length).toBeGreaterThan(1);
    const reply = await get<{ data: Array<{ id: string; slug: string; name: string }> }>(cached.url, '/games');
    expect(reply.status).toBe(200);
    expect(reply.json.data).toEqual(expected);
  });
});
