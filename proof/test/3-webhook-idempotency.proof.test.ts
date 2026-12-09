import { beforeAll, describe, expect, it } from 'vitest';
import { api, checkout, createDrop, createPlayers, deliver, loginAdmin, paymentsOf, record, reserve, resetClock, settle, stockOf } from '../src/client.js';

const TITLE = 'a success delivered 3 times and a late failed after it give exactly 1 order and correct stock';
const TITLE_CONCURRENT = 'three copies of one success sent at the same moment give exactly 1 order';

describe('proof 3: webhooks are idempotent and a late failure cannot undo a success', () => {
  let admin: string;

  beforeAll(async () => {
    admin = await loginAdmin();
    await resetClock(admin);
  });

  it(TITLE, async (context) => {
    record(context, '3a', TITLE, undefined);
    const offerId = await createDrop(admin, { name: '3 pooled, 5 units, limit 5', stockType: 'pooled', quantity: 5, limit: 5 });
    const [buyer] = await createPlayers(admin, 'pf3', 1);
    const token = buyer?.token ?? '';

    const held = await reserve(token, offerId, { quantity: 1 });
    const paid = await checkout(token, held.body.data?.id ?? '');
    const paymentId = paid.body.data?.paymentId ?? '';

    // The same succeeded event three times, then a failed one, one after the other.
    const sent = await deliver(paymentId, [
      { type: 'payment.succeeded', repeat: 3, delayMs: 0 },
      { type: 'payment.failed', repeat: 1, delayMs: 200 },
    ]);

    const payments = await settle(
      () => paymentsOf(admin, offerId),
      (rows) => rows[0]?.events.reduce((total, event) => total + event.deliveryCount, 0) === 4,
    );
    const stock = await stockOf(admin, offerId);
    record(context, '3a', TITLE, stock);
    const mine = (await api<{ orderId: string | null; status: string; receiptId: string | null }[]>('GET', '/me/purchases', token)).body.data ?? [];

    expect(sent.map((delivery) => delivery.status)).toEqual([200, 200, 200, 200]);
    expect(payments).toHaveLength(1);
    expect(payments[0]).toMatchObject({ status: 'succeeded' });
    expect(typeof payments[0]?.orderId).toBe('string');
    expect(payments[0]?.events.map((event) => [event.type, event.deliveryCount, event.outcome]).sort()).toEqual([
      ['payment.failed', 1, 'ignored'],
      ['payment.succeeded', 3, 'applied'],
    ]);
    expect(mine.filter((purchase) => purchase.orderId !== null)).toHaveLength(1);
    expect(mine[0]).toMatchObject({ status: 'confirmed' });
    expect(typeof mine[0]?.receiptId).toBe('string');
    expect(stock).toMatchObject({ stock: 5, sold: 1, reserved: 0, available: 4 });
  });

  it(TITLE_CONCURRENT, async (context) => {
    record(context, '3b', TITLE_CONCURRENT, undefined);
    const offerId = await createDrop(admin, { name: '3b pooled, 5 units, limit 5', stockType: 'pooled', quantity: 5, limit: 5 });
    const [buyer] = await createPlayers(admin, 'pf3b', 1);
    const token = buyer?.token ?? '';

    const held = await reserve(token, offerId, { quantity: 1 });
    const paid = await checkout(token, held.body.data?.id ?? '');
    const paymentId = paid.body.data?.paymentId ?? '';

    // Parallel mode sends every copy at once, so the three deliveries reach the api together instead of one after another.
    const sent = await deliver(paymentId, [{ type: 'payment.succeeded', repeat: 3, delayMs: 0 }], true);

    const payments = await settle(
      () => paymentsOf(admin, offerId),
      (rows) => rows[0]?.events.reduce((total, event) => total + event.deliveryCount, 0) === 3,
    );
    const stock = await stockOf(admin, offerId);
    record(context, '3b', TITLE_CONCURRENT, stock);
    const mine = (await api<{ orderId: string | null; status: string }[]>('GET', '/me/purchases', token)).body.data ?? [];

    expect(sent.map((delivery) => delivery.status)).toEqual([200, 200, 200]);
    expect(payments).toHaveLength(1);
    expect(payments[0]).toMatchObject({ status: 'succeeded' });
    expect(payments[0]?.events.map((event) => [event.type, event.deliveryCount, event.outcome])).toEqual([['payment.succeeded', 3, 'applied']]);
    expect(mine.filter((purchase) => purchase.orderId !== null)).toHaveLength(1);
    expect(stock).toMatchObject({ stock: 5, sold: 1, reserved: 0, available: 4 });
  });
});
