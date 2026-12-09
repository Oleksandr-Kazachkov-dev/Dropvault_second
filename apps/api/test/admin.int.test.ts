import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { InventoryService } from '../src/inventory/inventory.service.js';
import { checkout, postWebhook, startFakeProvider } from './support/payments.js';
import { listRoutes } from './support/routes.js';
import { HOUR, NOW, type Player, startWorld, TTL_MS, type World } from './support/world.js';

const SECRET = 'whsec_admin_test';
const PRICE = 1500;
const ZERO_UUID = '00000000-0000-4000-8000-000000000000';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

interface DropRow {
  id: string;
  name: string;
  stockType: string;
  stock: number;
  available: number;
  reserved: number;
  sold: number;
  perPlayerLimit: number;
  priceCents: number;
  currency: string;
  state: string;
}

interface PaymentRow {
  paymentId: string;
  player: string;
  recipient: string;
  offer: { id: string; name: string };
  quantity: number;
  serials: number[];
  createdAt: string;
  amountCents: number;
  status: string;
  orderId: string | null;
  events: { eventId: string; type: string; deliveryCount: number; outcome: string; firstReceivedAt: string; lastReceivedAt: string }[];
}

describe('back office', () => {
  let world: World;
  let provider: { url: string; close(): Promise<void> };
  let gameId: string;
  let eventSeq = 0;

  const body = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    gameId,
    name: 'Admin Drop',
    category: 'skin',
    priceCents: PRICE,
    stockType: 'pooled',
    quantity: 50,
    opensAt: world.at(-HOUR).toISOString(),
    endsAt: world.at(24 * HOUR).toISOString(),
    perPlayerLimit: 5,
    ...over,
  });
  const create = (over: Record<string, unknown> = {}) => world.call<DropRow>('POST', '/admin/drops', world.admin.token, body(over));
  async function createDrop(over: Record<string, unknown> = {}): Promise<string> {
    const made = await create(over);
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return String(made.json.data?.id);
  }
  const payments = async (query = ''): Promise<PaymentRow[]> => (await world.call<PaymentRow[]>('GET', `/admin/payments${query}`, world.admin.token)).json.data ?? [];
  const offerCount = async (): Promise<number> => Number((await world.pool.query<{ n: string }>('SELECT count(*) AS n FROM offers')).rows[0]?.n);
  const event = (paymentId: string, type: 'payment.succeeded' | 'payment.failed', amountCents: number, eventId?: string) => {
    eventSeq += 1;
    return { eventId: eventId ?? `adm-evt-${eventSeq}`, paymentId, type, amountCents, currency: 'USD', occurredAt: world.clock.systemNow().toISOString() };
  };

  beforeAll(async () => {
    provider = await startFakeProvider();
    world = await startWorld({ webhookSecret: SECRET, paymentProviderUrl: provider.url, webPublicUrl: 'http://shop.test', verifyMode: true });
    gameId = String((await world.pool.query<{ id: string }>('SELECT id FROM games ORDER BY slug LIMIT 1')).rows[0]?.id);
  });

  beforeEach(() => {
    world.clock.set(NOW);
  });

  afterAll(async () => {
    await world.close();
    await provider.close();
  });

  it('closes every /admin route to anonymous callers and to players', async () => {
    const routes = listRoutes(world.app).filter((route) => route.path.startsWith('admin/'));
    expect(routes.map((route) => `${route.method} ${route.path}`)).toEqual(
      expect.arrayContaining(['POST admin/drops', 'GET admin/drops', 'GET admin/drops/:id/stock', 'GET admin/payments']),
    );
    const [player] = (await world.createPlayers(1, 'adm-guard')) as [Player];
    for (const route of routes) {
      const path = `/${route.path.replace(/:\w+/g, ZERO_UUID)}`;
      const payload = route.method === 'GET' ? undefined : {};
      const anonymous = await world.call(route.method, path, undefined, payload);
      const asPlayer = await world.call(route.method, path, player.token, payload);
      expect([`${route.method} ${path}`, anonymous.status, asPlayer.status]).toEqual([`${route.method} ${path}`, 401, 403]);
    }
  });

  it('answers 401 to an anonymous caller on every route that is not on the public list', async () => {
    // The only routes anyone may call without a session. A new route is closed unless it is added here on purpose.
    const PUBLIC = ['GET health', 'GET games', 'GET offers', 'GET offers/:id', 'GET offers/:id/units', 'POST auth/login', 'POST auth/logout'];
    const routes = listRoutes(world.app).map((route) => ({ ...route, label: `${route.method} ${route.path}` }));
    expect(routes.map((route) => route.label), 'a public-list entry that no longer exists must be removed').toEqual(expect.arrayContaining(PUBLIC));

    const closed = routes.filter((route) => !PUBLIC.includes(route.label));
    expect(closed.length).toBeGreaterThan(15);
    for (const route of closed) {
      const path = `/${route.path.replace(/:\w+/g, ZERO_UUID)}`;
      const reply = await world.call(route.method, path, undefined, route.method === 'GET' ? undefined : {});
      expect([route.label, reply.status]).toEqual([route.label, 401]);
    }
  });

  it('creates a numbered drop with all its serials and shows it in the catalog at once', async () => {
    const query = '/offers?q=Admin%20Numbered&pageSize=50';
    // Warm the catalog cache with the empty answer, so only an invalidated cache can show the new drop.
    expect((await world.call<{ items: unknown[] }>('GET', query)).json.data?.items).toHaveLength(0);

    const made = await create({ name: '  Admin Numbered ', stockType: 'numbered', quantity: 300 });
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    expect(made.json.data).toMatchObject({ name: 'Admin Numbered', stockType: 'numbered', stock: 300, available: 300, reserved: 0, sold: 0, perPlayerLimit: 5, priceCents: PRICE, currency: 'USD', state: 'live' });
    const id = String(made.json.data?.id);

    const units = (await world.pool.query<{ total: string; free: string; first: number; last: number }>(
      `SELECT count(*) AS total, count(*) FILTER (WHERE status = 'free' AND reservation_id IS NULL) AS free, min(serial) AS first, max(serial) AS last FROM units WHERE offer_id = $1::uuid`,
      [id],
    )).rows[0];
    expect(units).toEqual({ total: '300', free: '300', first: 1, last: 300 });
    const stamps = (await world.pool.query<{ created_at: Date; updated_at: Date }>('SELECT created_at, updated_at FROM offers WHERE id = $1::uuid', [id])).rows[0];
    expect([stamps?.created_at.toISOString(), stamps?.updated_at.toISOString()]).toEqual([NOW.toISOString(), NOW.toISOString()]);

    const shown = (await world.call<{ items: { id: string }[] }>('GET', query)).json.data?.items.map((item) => item.id);
    expect(shown).toEqual([id]);
  });

  it('lists drops with server-computed state and live counters, and reads one drop\'s stock', async () => {
    const [buyer] = (await world.createPlayers(1, 'adm-stock')) as [Player];
    const live = await createDrop({ name: 'Admin Live', quantity: 20 });
    const upcoming = await createDrop({ name: 'Admin Upcoming', opensAt: world.at(HOUR).toISOString(), endsAt: world.at(2 * HOUR).toISOString() });
    const ended = await createDrop({ name: 'Admin Ended', opensAt: world.at(-3 * HOUR).toISOString(), endsAt: world.at(-HOUR).toISOString() });
    const soldOut = await createDrop({ name: 'Admin SoldOut', quantity: 2 });
    expect((await world.reserve(buyer.token, live, { quantity: 3 })).status).toBe(201);
    expect((await world.reserve(buyer.token, soldOut, { quantity: 2 })).status).toBe(201);

    const all = (await world.call<DropRow[]>('GET', '/admin/drops', world.admin.token)).json.data ?? [];
    const stateOf = (id: string): string | undefined => all.find((row) => row.id === id)?.state;
    expect([live, upcoming, ended, soldOut].map(stateOf)).toEqual(['live', 'upcoming', 'ended', 'sold_out']);
    expect(all.find((row) => row.id === live)).toMatchObject({ stock: 20, available: 17, reserved: 3, sold: 0 });

    for (const [state, expected] of [['upcoming', upcoming], ['ended', ended], ['sold_out', soldOut]] as const) {
      const only = (await world.call<DropRow[]>('GET', `/admin/drops?state=${state}`, world.admin.token)).json.data ?? [];
      expect([state, only.map((row) => row.id).filter((id) => [live, upcoming, ended, soldOut].includes(id))]).toEqual([state, [expected]]);
    }
    expect((await world.call('GET', '/admin/drops?state=paused', world.admin.token)).status).toBe(400);

    const stock = await world.call('GET', `/admin/drops/${live}/stock`, world.admin.token);
    expect(stock.json.data).toEqual({ stock: 20, available: 17, reserved: 3, sold: 0, state: 'live', serverNow: NOW.toISOString() });
    expect((await world.call('GET', `/admin/drops/${ZERO_UUID}/stock`, world.admin.token)).json.error?.code).toBe('OFFER_NOT_FOUND');
    expect((await world.call('GET', '/admin/drops/not-a-uuid/stock', world.admin.token)).status).toBe(400);
  });

  it('rejects invalid drops with field messages, creates nothing, and accepts the exact limits', async () => {
    const before = await offerCount();
    const opens = world.at(-HOUR).toISOString();
    const rejected: [string, Record<string, unknown>, string][] = [
      ['ends at opening', { opensAt: opens, endsAt: opens }, 'endsAt'],
      ['ends before opening', { opensAt: opens, endsAt: world.at(-2 * HOUR).toISOString() }, 'endsAt'],
      ['no time zone', { opensAt: '2026-12-10T10:00:00' }, 'opensAt'],
      ['ordinal date', { opensAt: '2026-365T00:00:00Z' }, 'opensAt'],
      ['week date', { endsAt: '2026-W01-1T00:00:00Z' }, 'endsAt'],
      ['year 0000', { opensAt: '0000-01-01T00:00:00Z' }, 'opensAt'],
      ['limit 0', { perPlayerLimit: 0 }, 'perPlayerLimit'],
      ['limit 101', { perPlayerLimit: 101 }, 'perPlayerLimit'],
      ['quantity 0', { quantity: 0 }, 'quantity'],
      ['quantity 1.5', { quantity: 1.5 }, 'quantity'],
      ['pooled quantity 100001', { quantity: 100_001 }, 'quantity'],
      ['numbered quantity 10001', { stockType: 'numbered', quantity: 10_001 }, 'quantity'],
      ['price 0', { priceCents: 0 }, 'priceCents'],
      ['price 1000001', { priceCents: 1_000_001 }, 'priceCents'],
      ['name of 2 characters once trimmed', { name: '  ab  ' }, 'name'],
      ['name of 81 characters', { name: 'x'.repeat(81) }, 'name'],
      ['unknown category', { category: 'hat' }, 'category'],
      ['unknown stock type', { stockType: 'endless' }, 'stockType'],
      ['game that does not exist', { gameId: ZERO_UUID }, 'gameId'],
      ['game that is not an id', { gameId: 'csgo' }, 'gameId'],
      ['a counter sent by the client', { sold: 5 }, 'sold'],
    ];
    for (const [label, over, field] of rejected) {
      const reply = await create(over);
      expect([label, reply.status, reply.json.error?.code]).toEqual([label, 400, 'VALIDATION_ERROR']);
      expect(reply.json.error?.message, label).toContain(field);
    }
    expect(await offerCount()).toBe(before);

    const accepted: [string, Record<string, unknown>][] = [
      ['pooled quantity 100000', { quantity: 100_000 }],
      ['numbered quantity 10000', { stockType: 'numbered', quantity: 10_000 }],
      ['limit 100', { perPlayerLimit: 100 }],
      ['limit 1', { perPlayerLimit: 1 }],
      ['price 1000000', { priceCents: 1_000_000 }],
      ['price 1', { priceCents: 1 }],
      ['name of 3 characters', { name: 'abc' }],
      ['name of 80 characters', { name: 'x'.repeat(80) }],
    ];
    for (const [label, over] of accepted) {
      const reply = await create(over);
      expect([label, reply.status]).toEqual([label, 201]);
    }
    expect(await offerCount()).toBe(before + accepted.length);
  });

  it('creates no offer when its stock cannot be created, and does not leak the cause', async () => {
    const before = await offerCount();
    const failing = vi.spyOn(world.app.get(InventoryService, { strict: false }), 'createStock').mockRejectedValueOnce(new Error('disk on fire'));
    const reply = await create({ name: 'Admin Half Made', stockType: 'numbered', quantity: 10 });
    failing.mockRestore();
    expect([reply.status, reply.json.error?.code, reply.json.error?.message]).toEqual([500, 'INTERNAL_ERROR', 'Internal server error']);
    expect(await offerCount()).toBe(before);
  });

  it('shows each payment with player, recipient, serials, order and its full webhook history, newest first', async () => {
    const [buyer, friend] = (await world.createPlayers(2, 'adm-pay')) as [Player, Player];
    const numbered = await createDrop({ name: 'Admin Pay Numbered', stockType: 'numbered', quantity: 20, perPlayerLimit: 10 });
    const pooled = await createDrop({ name: 'Admin Pay Pooled', quantity: 50, perPlayerLimit: 10 });

    // One: a gift of two serials, the success delivered three times.
    const first = await checkout(world, buyer, numbered, { quantity: 2, recipient: friend.username }, PRICE);
    const firstEvent = event(first.paymentId, 'payment.succeeded', first.amountCents, 'adm-evt-first');
    for (let delivery = 0; delivery < 3; delivery += 1) expect(await postWebhook(world, SECRET, firstEvent)).toBe(200);

    // Two: fails, then succeeds ten seconds later.
    world.clock.set(world.at(1000));
    const second = await checkout(world, buyer, pooled, { quantity: 1 }, PRICE);
    expect(await postWebhook(world, SECRET, event(second.paymentId, 'payment.failed', second.amountCents, 'adm-evt-failed'))).toBe(200);
    world.clock.set(world.at(11_000));
    expect(await postWebhook(world, SECRET, event(second.paymentId, 'payment.succeeded', second.amountCents, 'adm-evt-retry'))).toBe(200);

    // Three: the success arrives after the hold has expired.
    world.clock.set(world.at(12_000));
    const third = await checkout(world, buyer, pooled, { quantity: 1 }, PRICE);
    world.clock.set(world.at(12_000 + TTL_MS + 1000));
    expect(await postWebhook(world, SECRET, event(third.paymentId, 'payment.succeeded', third.amountCents, 'adm-evt-late'))).toBe(200);

    const ids = [first.paymentId, second.paymentId, third.paymentId];
    const mine = (rows: PaymentRow[]): PaymentRow[] => rows.filter((row) => ids.includes(row.paymentId));
    const rows = mine(await payments());
    expect(rows.map((row) => row.paymentId)).toEqual([third.paymentId, second.paymentId, first.paymentId]);
    const [lateRow, retryRow, giftRow] = rows as [PaymentRow, PaymentRow, PaymentRow];

    const soldSerials = (await world.pool.query<{ serials: number[] }>(`SELECT array_agg(serial ORDER BY serial) AS serials FROM units WHERE offer_id = $1::uuid AND status = 'sold'`, [numbered])).rows[0]?.serials;
    expect(soldSerials).toHaveLength(2);
    expect(giftRow).toMatchObject({ player: buyer.username, recipient: friend.username, offer: { id: numbered, name: 'Admin Pay Numbered' }, quantity: 2, serials: soldSerials, status: 'succeeded', amountCents: 2 * PRICE, createdAt: NOW.toISOString() });
    expect(giftRow.orderId).toMatch(UUID);
    expect(giftRow.events).toEqual([{ eventId: 'adm-evt-first', type: 'payment.succeeded', deliveryCount: 3, outcome: 'applied', firstReceivedAt: NOW.toISOString(), lastReceivedAt: NOW.toISOString() }]);

    expect(retryRow).toMatchObject({ player: buyer.username, recipient: buyer.username, quantity: 1, serials: [], status: 'succeeded' });
    expect(retryRow.events.map((e) => [e.eventId, e.type, e.outcome])).toEqual([
      ['adm-evt-retry', 'payment.succeeded', 'applied'],
      ['adm-evt-failed', 'payment.failed', 'applied'],
    ]);

    expect(lateRow.status).toBe('refund_required');
    expect(lateRow.orderId).toBeNull();
    expect(lateRow.events.map((e) => [e.eventId, e.outcome])).toEqual([['adm-evt-late', 'refund_required']]);

    expect(mine(await payments('?status=refund_required')).map((row) => row.paymentId)).toEqual([third.paymentId]);
    expect(mine(await payments(`?offerId=${numbered}`)).map((row) => row.paymentId)).toEqual([first.paymentId]);
    expect(mine(await payments(`?offerId=${pooled}&status=succeeded`)).map((row) => row.paymentId)).toEqual([second.paymentId]);
    expect((await world.call('GET', '/admin/payments?status=bogus', world.admin.token)).status).toBe(400);
    expect((await world.call('GET', '/admin/payments?offerId=nope', world.admin.token)).status).toBe(400);

    // Two hundred more, all older: only the 200 newest are returned, and the newest come first.
    const pooledOffer = pooled;
    await world.pool.query(
      `WITH made AS (
         INSERT INTO reservations (offer_id, buyer_id, recipient_id, quantity, status, expires_at, created_at, updated_at)
         SELECT $1::uuid, $2::uuid, $2::uuid, 1, 'expired', $3::timestamptz, $4::timestamptz, $4::timestamptz FROM generate_series(1, 205) RETURNING id
       )
       INSERT INTO payments (reservation_id, buyer_id, amount_cents, currency, status, created_at, updated_at)
       SELECT id, $2::uuid, 1000, 'USD', 'failed', $4::timestamptz, $4::timestamptz FROM made`,
      [pooledOffer, buyer.id, world.at(-48 * HOUR + TTL_MS).toISOString(), world.at(-48 * HOUR).toISOString()],
    );
    const capped = await payments();
    expect(capped).toHaveLength(200);
    expect(capped.slice(0, 3).map((row) => row.paymentId)).toEqual([third.paymentId, second.paymentId, first.paymentId]);
  });
});
