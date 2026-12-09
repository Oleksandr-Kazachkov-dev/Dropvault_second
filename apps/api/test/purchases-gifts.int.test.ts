import { createHmac } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Logger } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { hashToken } from '../src/auth/token.js';
import { type GiftMail, Mailer } from '../src/gifts/mailer.js';
import { HOUR, NOW, type Player, startWorld, TTL_MS, type World } from './support/world.js';

const SECRET = 'whsec_gifts_test';
const WEB = 'http://shop.test';
const PRICE = 1500;
const GIFT_TTL_MS = 72 * HOUR;
const CLAIM_URL = /^http:\/\/shop\.test\/claim\/([A-Za-z0-9_-]{43})$/;

/** Stands in for SMTP: records what would have been sent, and can be told to fail. */
class FakeMailer {
  sent: GiftMail[] = [];
  attempted: GiftMail[] = [];
  failing = false;

  sendGiftMail(mail: GiftMail): Promise<void> {
    this.attempted.push(mail);
    if (this.failing) return Promise.reject(new Error('smtp down'));
    this.sent.push(mail);
    return Promise.resolve();
  }
}

interface Bought {
  paymentId: string;
  event: Record<string, unknown>;
  status?: string;
  orderId?: string;
  receiptId?: string;
}

interface PurchaseRow {
  orderId: string | null;
  status: string;
  offer: { id: string; name: string };
  quantity: number;
  serials: number[];
  receiptId: string | null;
  giftFrom?: string;
  giftTo?: string;
}

describe('my purchases, receipts and gifts', () => {
  let world: World;
  let provider: Server;
  const mailer = new FakeMailer();
  let eventSeq = 0;
  let groupSeq = 0;
  let pooled: string;
  let numbered: string;

  const token = (mail: GiftMail | undefined): string => CLAIM_URL.exec(mail?.claimUrl ?? '')?.[1] ?? '';
  const claim = (player: Player | undefined, value: string) => world.call('POST', '/gifts/claim', player?.token, { token: value });
  const purchases = async (player: Player): Promise<PurchaseRow[]> => (await world.call<PurchaseRow[]>('GET', '/me/purchases', player.token)).json.data ?? [];
  const giftExpiry = async (orderId: string): Promise<Date> =>
    ((await world.pool.query<{ expires_at: Date }>('SELECT expires_at FROM gifts WHERE order_id = $1::uuid', [orderId])).rows[0] as { expires_at: Date }).expires_at;

  async function post(event: object): Promise<number> {
    const raw = JSON.stringify(event);
    const t = Math.floor(world.clock.systemNow().getTime() / 1000);
    const signature = `t=${t},v1=${createHmac('sha256', SECRET).update(`${t}.${raw}`).digest('hex')}`;
    const response = await fetch(`${world.url}/webhooks/payment`, { method: 'POST', headers: { 'content-type': 'application/json', 'dropvault-signature': signature }, body: raw });
    return response.status;
  }

  /** The buyer holds, checks out and the provider reports success, `lateMs` after the hold was made if given. */
  async function buy(buyer: Player, offerId: string, options: { quantity?: number; to?: Player; lateMs?: number } = {}): Promise<Bought> {
    const quantity = options.quantity ?? 2;
    const held = await world.reserve(buyer.token, offerId, { quantity, ...(options.to ? { recipient: options.to.username } : {}) });
    expect(held.status, JSON.stringify(held.json)).toBe(201);
    const paid = await world.call('POST', `/reservations/${String(held.json.data?.id)}/checkout`, buyer.token, {});
    expect(paid.status, JSON.stringify(paid.json)).toBe(201);
    const paymentId = String(paid.json.data?.paymentId);
    if (options.lateMs !== undefined) world.clock.set(world.at(options.lateMs));
    eventSeq += 1;
    const event = { eventId: `gift-evt-${eventSeq}`, paymentId, type: 'payment.succeeded', amountCents: quantity * PRICE, currency: 'USD', occurredAt: world.clock.systemNow().toISOString() };
    expect(await post(event)).toBe(200);
    const state = await world.call<{ status: string; orderId?: string; receiptId?: string }>('GET', `/payments/${paymentId}`, buyer.token);
    return { paymentId, event, ...state.json.data };
  }

  async function threePlayers(): Promise<[Player, Player, Player]> {
    groupSeq += 1;
    const [a, b, c] = await world.createPlayers(3, `g${groupSeq}`);
    return [a as Player, b as Player, c as Player];
  }

  beforeAll(async () => {
    provider = createServer((request, response) => {
      request.resume();
      request.on('end', () => response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ payUrl: 'http://pay.test/pay/x' })));
    });
    await new Promise<void>((resolve) => provider.listen(0, '127.0.0.1', resolve));
    const providerUrl = `http://127.0.0.1:${(provider.address() as AddressInfo).port}`;
    world = await startWorld({ webhookSecret: SECRET, paymentProviderUrl: providerUrl, webPublicUrl: WEB, giftClaimTtlMs: GIFT_TTL_MS }, [{ provide: Mailer, useValue: mailer }]);
    pooled = await world.createOffer({ stockType: 'pooled', stock: 200, limit: 10, priceCents: PRICE });
    numbered = await world.createOffer({ stockType: 'numbered', stock: 40, limit: 10, priceCents: PRICE });
  });

  beforeEach(() => {
    world.clock.set(NOW);
    mailer.failing = false;
    mailer.sent.length = 0;
    mailer.attempted.length = 0;
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await world.close();
    await new Promise<void>((resolve) => {
      provider.closeAllConnections();
      provider.close(() => resolve());
    });
  });

  it('shows a purchase and its receipt only to the buyer and, for a gift, the recipient, and flags a late payment to the buyer only', async () => {
    const [a, b, c] = await threePlayers();
    const own = await buy(a, pooled);
    const gift = await buy(a, numbered, { to: b });
    const late = await buy(a, pooled, { quantity: 1, lateMs: TTL_MS });
    expect([own.status, gift.status, late.status]).toEqual(['succeeded', 'succeeded', 'refund_required']);

    const forA = await purchases(a);
    expect(forA.map((row) => [row.status, row.quantity, row.giftTo ?? null, row.giftFrom ?? null, row.receiptId])).toEqual(
      expect.arrayContaining([
        ['confirmed', 2, null, null, own.receiptId],
        ['confirmed', 2, b.username, null, gift.receiptId],
        ['refund_required', 1, null, null, null],
      ]),
    );
    expect(forA).toHaveLength(3);
    expect(forA.find((row) => row.status === 'refund_required')?.orderId).toBeNull();

    const forB = await purchases(b);
    expect(forB).toHaveLength(1);
    expect(forB[0]).toMatchObject({ status: 'confirmed', quantity: 2, giftFrom: a.username, receiptId: gift.receiptId, serials: expect.any(Array) });
    expect(forB[0]?.serials).toHaveLength(2);
    expect(await purchases(c)).toEqual([]);

    const hidden = { error: { code: 'RECEIPT_NOT_FOUND', message: 'Receipt not found' } };
    for (const [who, id, expected] of [[b, own.receiptId, 404], [c, own.receiptId, 404], [c, gift.receiptId, 404], [a, gift.receiptId, 200], [b, gift.receiptId, 200], [a, own.receiptId, 200]] as const) {
      const reply = await world.call('GET', `/receipts/${String(id)}`, who.token);
      expect([who.username, reply.status]).toEqual([who.username, expected]);
      if (expected === 404) expect(reply.json).toEqual(hidden);
    }
    const receipt = (await world.call('GET', `/receipts/${String(gift.receiptId)}`, b.token)).json.data;
    expect(receipt).toMatchObject({ receiptId: gift.receiptId, orderId: gift.orderId, quantity: 2, amountCents: 3000, currency: 'USD', buyer: a.username, recipient: b.username });
    expect((receipt as { serials: number[] }).serials).toEqual(forB[0]?.serials);

    expect((await world.call('GET', '/receipts/not-a-receipt-id', a.token)).status).toBe(404);
    expect((await world.call('GET', `/receipts/${String(own.receiptId)}`)).status).toBe(401);
    expect((await world.call('GET', '/me/purchases')).status).toBe(401);
    expect((await world.call('GET', '/me/purchases', world.admin.token)).status).toBe(403);
  });

  it('lets only the recipient claim a gift, once, until exactly its expiry, and leaves the token usable after a wrong claimant', async () => {
    const [a, b, c] = await threePlayers();
    const first = await buy(a, pooled, { to: b });
    const second = await buy(a, pooled, { to: b });
    const third = await buy(a, pooled, { to: b });
    const [mailFirst, mailSecond, mailThird] = mailer.sent;

    const claimed = await claim(b, token(mailFirst));
    expect(claimed.status, JSON.stringify(claimed.json)).toBe(200);
    expect(claimed.json.data).toMatchObject({ claimedAt: NOW.toISOString(), purchase: { orderId: first.orderId, receiptId: first.receiptId, giftFrom: a.username, quantity: 2 } });
    const again = await claim(b, token(mailFirst));
    expect([again.status, again.json.error?.code]).toEqual([410, 'GIFT_ALREADY_CLAIMED']);
    expect((await claim(a, token(mailFirst))).json.error?.code, 'the buyer is not the recipient, so even a claimed gift looks unknown to them').toBe('GIFT_NOT_FOUND');

    for (const who of [a, c]) {
      const wrong = await claim(who, token(mailSecond));
      expect([wrong.status, wrong.json.error?.code]).toEqual([404, 'GIFT_NOT_FOUND']);
    }
    // Before the clock moves: the admin's session lasts 12 hours and would expire during the expiry check below.
    expect((await claim(b, 'short')).status).toBe(400);
    expect((await claim(undefined, token(mailThird))).status).toBe(401);
    expect((await claim({ ...b, token: world.admin.token }, token(mailThird))).status).toBe(403);
    const unknown = await claim(b, 'A'.repeat(43));
    expect([unknown.status, unknown.json.error?.code]).toEqual([404, 'GIFT_NOT_FOUND']);
    expect(await world.pool.query('SELECT 1 FROM gifts WHERE order_id = $1::uuid AND claimed_at IS NULL', [second.orderId]), 'a wrong claimant does not use the token up').toHaveProperty('rowCount', 1);
    expect((await claim(b, token(mailSecond))).status).toBe(200);

    const expiresAt = await giftExpiry(String(third.orderId));
    expect(expiresAt.toISOString()).toBe(new Date(NOW.getTime() + GIFT_TTL_MS).toISOString());
    world.clock.set(expiresAt);
    const expired = await claim(b, token(mailThird));
    expect([expired.status, expired.json.error?.code], 'at the expiry instant').toEqual([410, 'GIFT_EXPIRED']);
    world.clock.set(new Date(expiresAt.getTime() - 1));
    expect((await claim(b, token(mailThird))).status, 'one millisecond before').toBe(200);
  });

  it('lets exactly one of ten parallel claims of the same gift succeed', async () => {
    const [a, b] = await threePlayers();
    await buy(a, pooled, { to: b });
    const link = token(mailer.sent[0]);

    const replies = await Promise.all(Array.from({ length: 10 }, () => claim(b, link)));
    expect(replies.filter((reply) => reply.status === 200)).toHaveLength(1);
    expect(replies.filter((reply) => reply.status === 410).map((reply) => reply.json.error?.code)).toEqual(Array(9).fill('GIFT_ALREADY_CLAIMED'));
  });

  it('mails the claim link once, after the order is saved, never stores or logs the token, and keeps the order when the mail fails', async () => {
    const [a, b] = await threePlayers();
    const self = await buy(a, pooled);
    expect(mailer.attempted, 'a purchase for oneself has no gift and no mail').toHaveLength(0);
    expect((await world.pool.query('SELECT 1 FROM gifts WHERE order_id = $1::uuid', [self.orderId])).rowCount).toBe(0);

    const gift = await buy(a, pooled, { to: b });
    expect(mailer.sent).toHaveLength(1);
    const mail = mailer.sent[0] as GiftMail;
    const plain = token(mail);
    expect(plain).toHaveLength(43);
    expect(mail).toMatchObject({ to: `${b.username}@players.dropvault.test`, buyer: a.username, quantity: 2, expiresAt: new Date(NOW.getTime() + GIFT_TTL_MS) });
    expect(mail.offerName).toBe('Test offer');
    const stored = await world.pool.query<{ token_hash: string }>('SELECT token_hash FROM gifts WHERE order_id = $1::uuid', [gift.orderId]);
    expect(stored.rows).toEqual([{ token_hash: hashToken(plain) }]);

    expect(await post(gift.event), 'the same success delivered again').toBe(200);
    expect(mailer.attempted, 'a redelivery sends no second mail').toHaveLength(1);

    mailer.failing = true;
    const logged = [vi.spyOn(Logger.prototype, 'error'), vi.spyOn(Logger.prototype, 'warn'), vi.spyOn(Logger.prototype, 'log')];
    const unlucky = await buy(a, pooled, { to: b });
    expect(unlucky.status, 'a failed mail does not undo a paid order').toBe('succeeded');
    expect(unlucky.orderId).toBeDefined();
    expect((await purchases(b)).map((row) => row.orderId)).toContain(unlucky.orderId);
    const lostToken = token(mailer.attempted.at(-1));
    await vi.waitFor(() => expect(logged[0]).toHaveBeenCalledWith(expect.stringContaining(`gift mail failed for order ${String(unlucky.orderId)}`)));
    for (const spy of logged) for (const call of spy.mock.calls) expect(JSON.stringify(call), 'the token never reaches a log line').not.toContain(lostToken);
  });
});
