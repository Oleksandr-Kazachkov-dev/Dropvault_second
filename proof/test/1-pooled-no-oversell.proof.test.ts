import { beforeAll, describe, expect, it } from 'vitest';
import { checkout, createDrop, createPlayers, deliver, loginAdmin, outcomeOf, paymentsOf, record, reserve, resetClock, settle, stockOf, tally } from '../src/client.js';

const PLAYERS = 500;
const STOCK = 50;
const TITLE = '500 parallel reserve-and-pay attempts on 50 units: exactly 50 purchases, stock ends at 0';

describe('proof 1: pooled stock is never oversold', () => {
  let admin: string;

  beforeAll(async () => {
    admin = await loginAdmin();
    await resetClock(admin);
  });

  it(TITLE, async (context) => {
    record(context, '1', TITLE, undefined);
    const offerId = await createDrop(admin, { name: '1 pooled, 50 units, limit 1', stockType: 'pooled', quantity: STOCK, limit: 1 });
    const players = await createPlayers(admin, 'pf1', PLAYERS);

    // Every player runs the whole flow at once: reserve one unit, check out, and the provider confirms with a signed webhook.
    const outcomes = await Promise.all(
      players.map(async (player) => {
        const held = await reserve(player.token, offerId, { quantity: 1 });
        if (held.status !== 201 || !held.body.data) return outcomeOf(held);
        const paid = await checkout(player.token, held.body.data.id);
        if (paid.status !== 201 || !paid.body.data) return `checkout:${paid.status}`;
        const sent = await deliver(paid.body.data.paymentId, [{ type: 'payment.succeeded', repeat: 1, delayMs: 0 }]);
        return sent.length === 1 && sent[0]?.status === 200 ? 'bought' : 'webhook-not-accepted';
      }),
    );

    const stock = await settle(() => stockOf(admin, offerId), (value) => value.sold === STOCK && value.reserved === 0);
    record(context, '1', TITLE, stock);
    const payments = await paymentsOf(admin, offerId);
    const orderIds = payments.map((payment) => payment.orderId);

    expect(tally(outcomes)).toEqual({ bought: STOCK, 'refused:INSUFFICIENT_STOCK': PLAYERS - STOCK });
    expect(stock).toMatchObject({ stock: STOCK, sold: STOCK, reserved: 0, available: 0 });
    expect(payments).toHaveLength(STOCK);
    expect(payments.every((payment) => payment.status === 'succeeded')).toBe(true);
    expect(orderIds.every((id) => typeof id === 'string')).toBe(true);
    expect(new Set(orderIds).size).toBe(STOCK);
  });
});
