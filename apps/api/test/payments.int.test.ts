import { createHmac, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ExpirySweeper } from '../src/reservations/expiry.sweeper.js';
import { HOUR, NOW, type Player, startWorld, TTL_MS, type World } from './support/world.js';

const SECRET = 'whsec_payments_test';
const WEB = 'http://shop.test';

interface Provider {
  server: Server;
  url: string;
  received: Array<Record<string, unknown>>;
  /** Sessions that had an open transaction at the moment the provider was called. */
  openTransactions: number[];
  mode: 'ok' | 'down';
}

interface Checkout {
  offerId: string;
  player: Player;
  reservationId: string;
  paymentId: string;
  amountCents: number;
  quantity: number;
}

interface SendOptions {
  secret?: string;
  timestamp?: number;
  /** `null` sends no signature header at all. */
  header?: string | null;
  /** Send these bytes instead of the signed ones (a tampered body). */
  sendBody?: string;
}

type EventType = 'payment.succeeded' | 'payment.failed';

describe('checkout, webhooks and the payment state machine', () => {
  let world: World;
  let provider: Provider;
  let sweeper: ExpirySweeper;
  let eventSeq = 0;
  let buyerSeq = 0;

  async function startProvider(): Promise<Provider> {
    const state: Provider = { server: undefined as unknown as Server, url: '', received: [], openTransactions: [], mode: 'ok' };
    state.server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        void (async () => {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
          state.received.push(body);
          const open = await world.pool.query<{ n: number }>(
            `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND state LIKE 'idle in transaction%'`,
          );
          state.openTransactions.push(open.rows[0]?.n ?? -1);
          if (state.mode === 'down') return void response.writeHead(500).end();
          response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ payUrl: `http://pay.test/pay/${String(body.paymentId)}` }));
        })();
      });
    });
    await new Promise<void>((resolve) => state.server.listen(0, '127.0.0.1', resolve));
    state.url = `http://127.0.0.1:${(state.server.address() as AddressInfo).port}`;
    return state;
  }

  async function webhook(event: object, options: SendOptions = {}): Promise<{ status: number; json: { error?: { code: string } } }> {
    const raw = JSON.stringify(event);
    const t = options.timestamp ?? Math.floor(world.clock.systemNow().getTime() / 1000);
    const signed = `t=${t},v1=${createHmac('sha256', options.secret ?? SECRET).update(`${t}.${raw}`).digest('hex')}`;
    const header = options.header === undefined ? signed : options.header;
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (header !== null) headers['dropvault-signature'] = header;
    const response = await fetch(`${world.url}/webhooks/payment`, { method: 'POST', headers, body: options.sendBody ?? raw });
    return { status: response.status, json: (await response.json()) as { error?: { code: string } } };
  }

  function event(c: Pick<Checkout, 'paymentId' | 'amountCents'>, type: EventType, overrides: Record<string, unknown> = {}): Record<string, unknown> {
    eventSeq += 1;
    return { eventId: `evt-${eventSeq}`, paymentId: c.paymentId, type, amountCents: c.amountCents, currency: 'USD', occurredAt: world.clock.systemNow().toISOString(), ...overrides };
  }

  /** A player holds `quantity` units of a fresh offer and has started checkout. */
  async function startCheckout(options: { quantity?: number; stockType?: 'pooled' | 'numbered'; stock?: number; endsAt?: Date; limit?: number } = {}): Promise<Checkout> {
    const quantity = options.quantity ?? 2;
    // Taken before the first await: parallel callers must not share a username.
    buyerSeq += 1;
    const username = `buyer${buyerSeq}`;
    const offerId = await world.createOffer({ stockType: options.stockType ?? 'pooled', stock: options.stock ?? 20, limit: options.limit ?? 5, priceCents: 1500, endsAt: options.endsAt });
    const [player] = await world.createPlayers(1, username);
    const held = await world.reserve(player?.token, offerId, { quantity });
    const reservationId = String(held.json.data?.id);
    const paid = await world.call('POST', `/reservations/${reservationId}/checkout`, player?.token, {});
    expect(paid.status, JSON.stringify(paid.json)).toBe(201);
    return { offerId, player: player as Player, reservationId, paymentId: String(paid.json.data?.paymentId), amountCents: quantity * 1500, quantity };
  }

  const one = async <T>(sql: string, params: unknown[]): Promise<T> => (await world.pool.query(sql, params)).rows[0] as T;
  const paymentStatus = async (id: string): Promise<string> => (await one<{ status: string }>('SELECT status FROM payments WHERE id = $1::uuid', [id])).status;
  const reservationStatus = async (id: string): Promise<string> => (await one<{ status: string }>('SELECT status FROM reservations WHERE id = $1::uuid', [id])).status;
  const orderCount = async (paymentId: string): Promise<number> => (await one<{ n: number }>('SELECT count(*)::int AS n FROM orders WHERE payment_id = $1::uuid', [paymentId])).n;
  const eventRow = (eventId: string): Promise<{ delivery_count: number; outcome: string }> => one('SELECT delivery_count, outcome FROM webhook_events WHERE event_id = $1::text', [eventId]);

  /** Row counts of every table that a rejected request must leave alone, plus the counters. */
  async function snapshot(): Promise<string> {
    const row = await one<Record<string, unknown>>(
      `SELECT (SELECT count(*) FROM payments)::int AS payments, (SELECT count(*) FROM webhook_events)::int AS events, (SELECT COALESCE(sum(delivery_count), 0) FROM webhook_events)::int AS deliveries,
              (SELECT count(*) FROM orders)::int AS orders, (SELECT count(*) FROM receipts)::int AS receipts, (SELECT count(*) FROM gifts)::int AS gifts, (SELECT count(*) FROM reservations)::int AS reservations,
              (SELECT COALESCE(sum(reserved), 0) FROM offers)::int AS reserved, (SELECT COALESCE(sum(sold), 0) FROM offers)::int AS sold,
              (SELECT string_agg(id::text || status, ',' ORDER BY id) FROM payments) AS payment_states, (SELECT string_agg(id::text || status, ',' ORDER BY id) FROM reservations) AS reservation_states`,
      [],
    );
    return JSON.stringify(row);
  }

  async function expectConfirmed(c: Checkout): Promise<void> {
    expect(await paymentStatus(c.paymentId)).toBe('succeeded');
    expect(await orderCount(c.paymentId)).toBe(1);
    expect(await reservationStatus(c.reservationId)).toBe('confirmed');
    expect(await world.counters(c.offerId)).toEqual({ reserved: 0, sold: c.quantity });
  }

  async function expectRefundRequired(c: Checkout): Promise<void> {
    expect(await paymentStatus(c.paymentId)).toBe('refund_required');
    expect(await orderCount(c.paymentId)).toBe(0);
    expect(await world.counters(c.offerId)).toEqual({ reserved: 0, sold: 0 });
  }

  beforeAll(async () => {
    provider = await startProvider();
    world = await startWorld({ webhookSecret: SECRET, paymentProviderUrl: provider.url, webPublicUrl: WEB });
    sweeper = world.app.get(ExpirySweeper);
  });

  beforeEach(() => {
    world.clock.set(NOW);
    provider.mode = 'ok';
    provider.received.length = 0;
    provider.openTransactions.length = 0;
  });

  afterAll(async () => {
    await world.close();
    await new Promise<void>((resolve) => {
      provider.server.closeAllConnections();
      provider.server.close(() => resolve());
    });
  });

  it('creates one pending payment per hold, registers it after the transaction, and answers only the buyer', async () => {
    const offerId = await world.createOffer({ stockType: 'pooled', stock: 10, limit: 5, priceCents: 1500 });
    const [buyer, other] = await world.createPlayers(2, 'checkout');
    const held = await world.reserve(buyer?.token, offerId, { quantity: 2 });
    const reservationId = String(held.json.data?.id);

    const first = await world.call('POST', `/reservations/${reservationId}/checkout`, buyer?.token, {});
    expect(first.status).toBe(201);
    const paymentId = String(first.json.data?.paymentId);
    expect(first.json.data?.payUrl).toBe(`http://pay.test/pay/${paymentId}`);
    expect(provider.received.at(-1)).toEqual({ paymentId, amountCents: 3000, currency: 'USD', returnUrl: `${WEB}/checkout/return?payment=${paymentId}` });
    expect(provider.received.length, 'the provider was called once').toBe(1);
    expect(provider.openTransactions, 'no database transaction was open during any provider call').toEqual([0]);
    expect(await paymentStatus(paymentId)).toBe('pending');

    const again = await world.call('POST', `/reservations/${reservationId}/checkout`, buyer?.token, {});
    expect([again.status, again.json.data?.paymentId]).toEqual([201, paymentId]);
    expect((await one<{ n: number }>('SELECT count(*)::int AS n FROM payments WHERE reservation_id = $1::uuid', [reservationId])).n).toBe(1);

    for (const [label, token, expected] of [['another player', other?.token, 404], ['the admin', world.admin.token, 403], ['no session', undefined, 401]] as const) {
      expect((await world.call('POST', `/reservations/${reservationId}/checkout`, token, {})).status, label).toBe(expected);
    }
    expect((await world.call('POST', `/reservations/${randomUUID()}/checkout`, buyer?.token, {})).json.error?.code).toBe('RESERVATION_NOT_FOUND');

    // The provider is down: the payment stays pending, the hold stays, and a later retry reuses the same payment.
    const second = await world.reserve(other?.token, offerId, { quantity: 1 });
    const secondId = String(second.json.data?.id);
    provider.mode = 'down';
    const failed = await world.call('POST', `/reservations/${secondId}/checkout`, other?.token, {});
    expect([failed.status, failed.json.error?.code]).toEqual([502, 'PAYMENT_PROVIDER_UNAVAILABLE']);
    const pending = await one<{ id: string; status: string }>('SELECT id, status FROM payments WHERE reservation_id = $1::uuid', [secondId]);
    expect(pending.status).toBe('pending');
    expect(await reservationStatus(secondId)).toBe('active');
    provider.mode = 'ok';
    const retried = await world.call('POST', `/reservations/${secondId}/checkout`, other?.token, {});
    expect([retried.status, retried.json.data?.paymentId]).toEqual([201, pending.id]);
  });

  it('refuses checkout from the instant a hold expires and once it has been paid', async () => {
    const early = await startCheckout();
    const [late] = await world.createPlayers(1, 'late');
    const offerId = await world.createOffer({ stockType: 'pooled', stock: 5, limit: 5 });
    const held = await world.reserve(late?.token, offerId, { quantity: 1 });
    const lateId = String(held.json.data?.id);

    world.clock.set(world.at(TTL_MS - 1));
    expect((await world.call('POST', `/reservations/${early.reservationId}/checkout`, early.player.token, {})).status).toBe(201);
    expect((await webhook(event(early, 'payment.succeeded'))).status).toBe(200);
    const paid = await world.call('POST', `/reservations/${early.reservationId}/checkout`, early.player.token, {});
    expect([paid.status, paid.json.error?.code]).toEqual([409, 'RESERVATION_ALREADY_PAID']);

    world.clock.set(world.at(TTL_MS));
    const expired = await world.call('POST', `/reservations/${lateId}/checkout`, late?.token, {});
    expect([expired.status, expired.json.error?.code]).toEqual([409, 'RESERVATION_EXPIRED']);
    expect((await one<{ n: number }>('SELECT count(*)::int AS n FROM payments WHERE reservation_id = $1::uuid', [lateId])).n).toBe(0);
  });

  it('turns one succeeded event delivered three times, in sequence and in parallel, into exactly one order', async () => {
    const sequential = await startCheckout();
    const succeeded = event(sequential, 'payment.succeeded');
    for (let i = 0; i < 3; i += 1) expect((await webhook(succeeded)).status).toBe(200);
    const failedLater = event(sequential, 'payment.failed');
    expect((await webhook(failedLater)).status).toBe(200);
    await expectConfirmed(sequential);
    expect(await eventRow(String(succeeded.eventId))).toEqual({ delivery_count: 3, outcome: 'applied' });
    expect(await eventRow(String(failedLater.eventId))).toEqual({ delivery_count: 1, outcome: 'ignored' });

    const concurrent = await startCheckout({ stockType: 'numbered', stock: 6, quantity: 3 });
    const same = event(concurrent, 'payment.succeeded');
    const replies = await Promise.all([webhook(same), webhook(same), webhook(same)]);
    expect(replies.map((reply) => reply.status)).toEqual([200, 200, 200]);
    await expectConfirmed(concurrent);
    expect(await eventRow(String(same.eventId))).toEqual({ delivery_count: 3, outcome: 'applied' });
    const units = await world.pool.query<{ status: string; n: number }>('SELECT status, count(*)::int AS n FROM units WHERE offer_id = $1::uuid GROUP BY status ORDER BY status', [concurrent.offerId]);
    expect(units.rows).toEqual([{ status: 'free', n: 3 }, { status: 'sold', n: 3 }]);
  });

  it('keeps succeeded and refund_required final, lets a failed attempt be followed by a success, and refuses an event id of another payment', async () => {
    const twice = await startCheckout();
    const firstEvent = event(twice, 'payment.succeeded');
    const secondEvent = event(twice, 'payment.succeeded');
    expect([(await webhook(firstEvent)).status, (await webhook(secondEvent)).status]).toEqual([200, 200]);
    await expectConfirmed(twice);
    expect((await eventRow(String(secondEvent.eventId))).outcome).toBe('ignored');

    const retry = await startCheckout();
    const failedAttempt = event(retry, 'payment.failed');
    expect((await webhook(failedAttempt)).status).toBe(200);
    expect(await paymentStatus(retry.paymentId)).toBe('failed');
    expect(await world.counters(retry.offerId)).toEqual({ reserved: 2, sold: 0 });
    expect((await webhook(event(retry, 'payment.succeeded'))).status).toBe(200);
    await expectConfirmed(retry);
    expect((await eventRow(String(failedAttempt.eventId))).outcome).toBe('applied');

    const lost = await startCheckout({ stockType: 'numbered', stock: 4 });
    expect((await webhook(event(lost, 'payment.failed'))).status).toBe(200);
    world.clock.set(world.at(TTL_MS + 1000));
    expect((await webhook(event(lost, 'payment.succeeded'))).status).toBe(200);
    await expectRefundRequired(lost);
    expect(await reservationStatus(lost.reservationId)).toBe('expired');
    expect((await world.pool.query(`SELECT 1 FROM units WHERE offer_id = $1::uuid AND status <> 'free'`, [lost.offerId])).rowCount).toBe(0);
    expect((await webhook(event(lost, 'payment.succeeded'))).status).toBe(200);
    expect((await webhook(event(lost, 'payment.failed'))).status).toBe(200);
    await expectRefundRequired(lost);

    const reused = event(twice, 'payment.succeeded');
    expect((await webhook(reused)).status).toBe(200);
    const stolen = await webhook({ ...reused, paymentId: lost.paymentId });
    expect([stolen.status, stolen.json.error?.code]).toEqual([409, 'EVENT_ID_REUSED']);

    // The same id and payment with another type is a different event, not a redelivery: it must not be swallowed.
    const before = await eventRow(String(reused.eventId));
    const relabelled = await webhook({ ...reused, type: 'payment.failed' });
    expect([relabelled.status, relabelled.json.error?.code]).toEqual([409, 'EVENT_ID_REUSED']);
    expect(await eventRow(String(reused.eventId))).toEqual(before);
  });

  it('counts a confirmed purchase against the limit, so a player who paid for it all cannot hold more', async () => {
    const c = await startCheckout({ quantity: 2, limit: 2 });
    expect((await webhook(event(c, 'payment.succeeded'))).status).toBe(200);
    await expectConfirmed(c);

    const more = await world.reserve(c.player.token, c.offerId, { quantity: 1 });
    expect([more.status, more.json.error?.code]).toEqual([409, 'LIMIT_EXCEEDED']);
    expect(await world.counters(c.offerId)).toEqual({ reserved: 0, sold: 2 });
  });

  it('decides at exactly expires_at: a success one millisecond before is an order, at the instant it is refund_required with the units released once', async () => {
    const before = await startCheckout();
    const atExpiry = await startCheckout({ stockType: 'numbered', stock: 5, quantity: 3 });

    world.clock.set(world.at(TTL_MS - 1));
    expect((await webhook(event(before, 'payment.succeeded'))).status).toBe(200);
    await expectConfirmed(before);

    world.clock.set(world.at(TTL_MS));
    expect((await webhook(event(atExpiry, 'payment.succeeded'))).status).toBe(200);
    await expectRefundRequired(atExpiry);
    expect(await reservationStatus(atExpiry.reservationId)).toBe('expired');
    expect(await sweeper.sweep(world.at(TTL_MS), atExpiry.offerId), 'the webhook already released the hold; nothing is left for the sweeper').toBe(0);
    expect(await world.counters(atExpiry.offerId)).toEqual({ reserved: 0, sold: 0 });
    expect((await world.pool.query(`SELECT 1 FROM units WHERE offer_id = $1::uuid AND status <> 'free'`, [atExpiry.offerId])).rowCount).toBe(0);
  });

  it('writes nothing for an unsigned, tampered, wrongly signed, stale or malformed webhook, and checks a signed one before using it', async () => {
    const c = await startCheckout();
    const good = event(c, 'payment.succeeded');
    const raw = JSON.stringify(good);
    const now = Math.floor(world.clock.systemNow().getTime() / 1000);
    const before = await snapshot();

    const rejected: Array<[string, SendOptions]> = [
      ['no signature header', { header: null }],
      ['a tampered body', { sendBody: raw.replace(String(c.amountCents), '1') }],
      ['the wrong secret', { secret: 'not-the-secret' }],
      ['a timestamp 301 seconds old', { timestamp: now - 301 }],
      ['a timestamp 301 seconds ahead', { timestamp: now + 301 }],
      ['a malformed header', { header: 't=abc,v1=zz' }],
      ['a header with only a timestamp', { header: `t=${now}` }],
      ['a signature over another timestamp', { header: `t=${now + 1},v1=${createHmac('sha256', SECRET).update(`${now}.${raw}`).digest('hex')}` }],
    ];
    for (const [label, options] of rejected) {
      const reply = await webhook(good, options);
      expect([reply.status, reply.json.error?.code], label).toEqual([401, 'INVALID_SIGNATURE']);
    }
    expect(await snapshot(), 'a rejected request changes no table').toBe(before);

    const invalid: Array<[string, Record<string, unknown>, number]> = [
      ['an unknown event type', { ...good, type: 'payment.refunded' }, 400],
      ['an extra property', { ...good, extra: true }, 400],
      ['a missing amount', { ...good, amountCents: undefined }, 400],
      ['a payment that does not exist', { ...good, paymentId: randomUUID() }, 404],
    ];
    for (const [label, body, status] of invalid) expect((await webhook(body)).status, label).toBe(status);
    expect(await snapshot(), 'a signed but invalid event changes no table').toBe(before);

    expect((await webhook(good, { timestamp: now - 300 })).status, 'exactly at the tolerance is accepted').toBe(200);
    await expectConfirmed(c);
  });

  it('settles a hold at its expiry instant either way, in a fixed order: sweeper first gives a refund flag, webhook first gives an order', async () => {
    // The success is stamped one millisecond before expiry in both cases; only who reaches the hold first differs.
    const sweeperFirst = await startCheckout({ stockType: 'numbered', stock: 5, quantity: 2 });
    world.clock.set(world.at(TTL_MS - 1));
    expect(await sweeper.sweep(world.at(TTL_MS), sweeperFirst.offerId)).toBe(1);
    expect((await webhook(event(sweeperFirst, 'payment.succeeded'))).status).toBe(200);
    await expectRefundRequired(sweeperFirst);
    expect(await reservationStatus(sweeperFirst.reservationId)).toBe('expired');

    const webhookFirst = await startCheckout({ stockType: 'numbered', stock: 5, quantity: 2 });
    world.clock.set(world.at(TTL_MS - 1));
    expect((await webhook(event(webhookFirst, 'payment.succeeded'))).status).toBe(200);
    expect(await sweeper.sweep(world.at(TTL_MS), webhookFirst.offerId), 'a confirmed hold is not released').toBe(0);
    await expectConfirmed(webhookFirst);
    const units = await world.pool.query<{ status: string; n: number }>('SELECT status, count(*)::int AS n FROM units WHERE offer_id = $1::uuid GROUP BY status ORDER BY status', [webhookFirst.offerId]);
    expect(units.rows).toEqual([{ status: 'free', n: 3 }, { status: 'sold', n: 2 }]);
  });

  it('never makes both an order and a refund when the sweeper and a succeeded webhook race for the same hold', async () => {
    const outcomes = { order: 0, refund: 0 };
    const races = await Promise.all(Array.from({ length: 50 }, () => startCheckout({ stockType: 'numbered', stock: 5, quantity: 2 })));
    // The webhook reads a time just before expiry while the sweeper acts at expiry: whoever locks the hold first decides.
    // The webhook needs an HTTP hop before it reaches the database, so the sweeper is started 0 to 9 ms after it
    // (a deliberate head start spread, not a wait for a condition); on the reference machine each side wins a share
    // of the 50 races (measured 41 orders to 9 refunds at 1.5 ms steps). How the 50 split depends on the machine, so
    // this test does not assert a split: the test above fixes each order of arrival, and this one shows that under
    // real interleaving every race ends in exactly one consistent outcome (an order or a refund flag, never both).
    world.clock.set(world.at(TTL_MS - 1));
    for (const [index, c] of races.entries()) {
      const sweepLater = async (): Promise<number> => {
        await new Promise<void>((resolve) => setTimeout(resolve, index % 10));
        return sweeper.sweep(world.at(TTL_MS), c.offerId);
      };
      const [reply] = await Promise.all([webhook(event(c, 'payment.succeeded')), sweepLater()]);
      expect(reply.status).toBe(200);
      const status = await paymentStatus(c.paymentId);
      const units = (await world.pool.query<{ status: string; n: number }>('SELECT status, count(*)::int AS n FROM units WHERE offer_id = $1::uuid GROUP BY status ORDER BY status', [c.offerId])).rows;
      if (status === 'succeeded') {
        outcomes.order += 1;
        await expectConfirmed(c);
        expect(units).toEqual([{ status: 'free', n: 3 }, { status: 'sold', n: 2 }]);
      } else {
        outcomes.refund += 1;
        expect(status).toBe('refund_required');
        await expectRefundRequired(c);
        expect(units).toEqual([{ status: 'free', n: 5 }]);
        expect(await reservationStatus(c.reservationId)).toBe('expired');
      }
    }
    expect(outcomes.order + outcomes.refund).toBe(50);
  });

  it('keeps every counter equal to its rows when reserves, checkouts, webhooks and expiry all hit one offer together', async () => {
    const offerId = await world.createOffer({ stockType: 'numbered', stock: 40, limit: 3, priceCents: 1500 });
    const holders = await world.createPlayers(20, 'hot-holder');
    const newcomers = await world.createPlayers(20, 'hot-newcomer');
    const startPayment = async (player: Player): Promise<{ held: number; paid: number; paymentId: string }> => {
      const held = await world.reserve(player.token, offerId, { quantity: 1 });
      const paid = await world.call('POST', `/reservations/${String(held.json.data?.id)}/checkout`, player.token, {});
      return { held: held.status, paid: paid.status, paymentId: String(paid.json.data?.paymentId) };
    };
    const started = await Promise.all(holders.map(startPayment));
    expect(started.map((s) => [s.held, s.paid])).toEqual(Array.from({ length: 20 }, () => [201, 201]));

    // One instant for everything: the holds are still live for the webhooks and the sweepers act at their expiry,
    // while 20 more players reserve and start paying on the same offer.
    world.clock.set(world.at(TTL_MS - 1));
    const [webhooks, , fresh] = await Promise.all([
      Promise.all(started.map(async ({ paymentId }) => (await webhook(event({ paymentId, amountCents: 1500 }, 'payment.succeeded'))).status)),
      Promise.all(Array.from({ length: 6 }, () => sweeper.sweep(world.at(TTL_MS), offerId))),
      Promise.all(newcomers.map(startPayment)),
    ]);
    expect(webhooks, 'no webhook may fail, whichever of the sweeper and the webhook reached its hold first').toEqual(Array.from({ length: 20 }, () => 200));
    expect(fresh.map((s) => [s.held, s.paid])).toEqual(Array.from({ length: 20 }, () => [201, 201]));

    const counters = (await world.pool.query<Record<string, number>>(
      `SELECT o.reserved, o.sold,
              COALESCE((SELECT sum(quantity) FROM reservations r WHERE r.offer_id = o.id AND r.status = 'active'), 0)::int AS active_quantity,
              COALESCE((SELECT sum(quantity) FROM reservations r WHERE r.offer_id = o.id AND r.status = 'confirmed'), 0)::int AS confirmed_quantity,
              (SELECT count(*) FROM units u WHERE u.offer_id = o.id AND u.status = 'reserved')::int AS reserved_units,
              (SELECT count(*) FROM units u WHERE u.offer_id = o.id AND u.status = 'sold')::int AS sold_units
       FROM offers o WHERE o.id = $1::uuid`,
      [offerId],
    )).rows[0] as Record<string, number>;
    expect([counters.reserved, counters.reserved_units]).toEqual([counters.active_quantity, counters.active_quantity]);
    expect([counters.sold, counters.sold_units]).toEqual([counters.confirmed_quantity, counters.confirmed_quantity]);
    expect(counters.active_quantity, 'only the 20 newcomers still hold units; every holder ended confirmed or expired').toBe(20);

    // Each holder's payment ended as exactly one of the two outcomes, and an order exists exactly when it succeeded.
    const outcomes = await world.pool.query<{ status: string; orders: number }>(
      `SELECT p.status, (SELECT count(*) FROM orders o WHERE o.payment_id = p.id)::int AS orders
       FROM payments p JOIN reservations r ON r.id = p.reservation_id WHERE r.offer_id = $1::uuid AND r.buyer_id = ANY($2::uuid[])`,
      [offerId, holders.map((holder) => holder.id)],
    );
    expect(outcomes.rows).toHaveLength(20);
    for (const row of outcomes.rows) expect([row.status, row.orders]).toEqual(row.status === 'succeeded' ? ['succeeded', 1] : ['refund_required', 0]);
  });

  it('records an amount or currency that differs from the stored payment as a mismatch and changes nothing', async () => {
    const c = await startCheckout();
    const before = await snapshot();
    const wrongAmount = event(c, 'payment.succeeded', { amountCents: c.amountCents - 1 });
    const wrongCurrency = event(c, 'payment.succeeded', { currency: 'EUR' });
    expect([(await webhook(wrongAmount)).status, (await webhook(wrongCurrency)).status]).toEqual([200, 200]);

    expect(await paymentStatus(c.paymentId)).toBe('pending');
    expect(await orderCount(c.paymentId)).toBe(0);
    expect(await world.counters(c.offerId)).toEqual({ reserved: 2, sold: 0 });
    expect(await eventRow(String(wrongAmount.eventId))).toEqual({ delivery_count: 1, outcome: 'mismatch' });
    expect(await eventRow(String(wrongCurrency.eventId))).toEqual({ delivery_count: 1, outcome: 'mismatch' });
    const after = JSON.parse(await snapshot()) as Record<string, number>;
    expect({ ...after, events: 0, deliveries: 0 }).toEqual({ ...(JSON.parse(before) as Record<string, number>), events: 0, deliveries: 0 });

    expect((await webhook(event(c, 'payment.succeeded'))).status).toBe(200);
    await expectConfirmed(c);
  });

  it('lets a hold made before the drop ended be paid after the end, while new holds are refused', async () => {
    const endsAt = world.at(HOUR);
    const offerId = await world.createOffer({ stockType: 'pooled', stock: 5, limit: 5, priceCents: 1500, endsAt });
    const [buyer, latecomer] = await world.createPlayers(2, 'ending');

    world.clock.set(new Date(endsAt.getTime() - 1000));
    const held = await world.reserve(buyer?.token, offerId, { quantity: 2 });
    expect(held.status).toBe(201);

    world.clock.set(new Date(endsAt.getTime() + 1000));
    expect((await world.call('GET', `/offers/${offerId}`)).json.data?.state).toBe('ended');
    const refused = await world.reserve(latecomer?.token, offerId, { quantity: 1 });
    expect([refused.status, refused.json.error?.code]).toEqual([409, 'DROP_ENDED']);

    const paid = await world.call('POST', `/reservations/${String(held.json.data?.id)}/checkout`, buyer?.token, {});
    expect(paid.status).toBe(201);
    const c: Checkout = { offerId, player: buyer as Player, reservationId: String(held.json.data?.id), paymentId: String(paid.json.data?.paymentId), amountCents: 3000, quantity: 2 };
    expect((await webhook(event(c, 'payment.succeeded'))).status).toBe(200);
    await expectConfirmed(c);
  });

  it('shows a payment, its order and its receipt only to the buyer, with an unguessable receipt id', async () => {
    const c = await startCheckout();
    const other = await startCheckout();
    const pending = await world.call('GET', `/payments/${c.paymentId}`, c.player.token);
    expect([pending.status, pending.json.data]).toEqual([200, { status: 'pending' }]);

    expect((await webhook(event(c, 'payment.succeeded'))).status).toBe(200);
    expect((await webhook(event(other, 'payment.succeeded'))).status).toBe(200);
    const paid = await world.call('GET', `/payments/${c.paymentId}`, c.player.token);
    const receipt = await one<{ id: string; order_id: string }>('SELECT r.id, r.order_id FROM receipts r JOIN orders o ON o.id = r.order_id WHERE o.payment_id = $1::uuid', [c.paymentId]);
    expect(paid.json.data).toEqual({ status: 'succeeded', orderId: receipt.order_id, receiptId: receipt.id });
    expect(receipt.id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    const otherReceipt = await one<{ id: string }>('SELECT r.id FROM receipts r JOIN orders o ON o.id = r.order_id WHERE o.payment_id = $1::uuid', [other.paymentId]);
    expect(otherReceipt.id).not.toBe(receipt.id);

    const hidden = { error: { code: 'PAYMENT_NOT_FOUND', message: 'Payment not found' } };
    for (const token of [other.player.token, world.admin.token]) {
      const denied = await world.call('GET', `/payments/${c.paymentId}`, token);
      expect([denied.status, denied.json]).toEqual([404, hidden]);
    }
    expect((await world.call('GET', `/payments/${c.paymentId}`)).status).toBe(401);
  });
});
