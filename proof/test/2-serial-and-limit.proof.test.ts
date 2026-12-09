import { beforeAll, describe, expect, it } from 'vitest';
import { api, checkout, createDrop, createPlayers, deliver, loginAdmin, outcomeOf, paymentsOf, record, reserve, resetClock, settle, stockOf, tally } from '../src/client.js';

const TITLE = 'one serial has one winner; one player firing 20 requests against a limit of 2 gets 2 units';

describe('proof 2: a serial is sold once and the per-player limit holds under parallel requests', () => {
  let admin: string;

  beforeAll(async () => {
    admin = await loginAdmin();
    await resetClock(admin);
  });

  it('2a: 20 players reserve serial 7 at the same moment: 1 winner, and the serial is sold once', async (context) => {
    record(context, '2a', TITLE, undefined);
    const offerId = await createDrop(admin, { name: '2a numbered, 10 serials', stockType: 'numbered', quantity: 10, limit: 5 });
    const players = await createPlayers(admin, 'pf2a', 20);

    const attempts = await Promise.all(players.map(async (player) => ({ player, reply: await reserve(player.token, offerId, { serials: [7] }) })));
    const outcomes = attempts.map(({ reply }) => outcomeOf(reply));
    const winner = attempts.find(({ reply }) => reply.status === 201);
    expect(tally(outcomes)).toEqual({ 'refused:SERIAL_TAKEN': 19, won: 1 });

    const paid = await checkout((winner?.player.token ?? ''), winner?.reply.body.data?.id ?? '');
    const sent = await deliver(paid.body.data?.paymentId ?? '', [{ type: 'payment.succeeded', repeat: 1, delayMs: 0 }]);
    expect(sent.map((delivery) => delivery.status)).toEqual([200]);

    const stock = await settle(() => stockOf(admin, offerId), (value) => value.sold === 1 && value.reserved === 0);
    record(context, '2a', TITLE, stock);
    const serials = (await api<{ units: { serial: number; state: string }[] }>('GET', `/offers/${offerId}/units?from=1&to=10`)).body.data?.units ?? [];
    const payments = await paymentsOf(admin, offerId);

    expect(stock).toMatchObject({ stock: 10, sold: 1, reserved: 0, available: 9 });
    expect(serials.filter((unit) => unit.state === 'sold').map((unit) => unit.serial)).toEqual([7]);
    expect(serials.filter((unit) => unit.state === 'free')).toHaveLength(9);
    expect(payments.map((payment) => [payment.status, payment.serials])).toEqual([['succeeded', [7]]]);
  });

  it('2b: one player sends 20 parallel reserves against a limit of 2: 2 units, never more', async (context) => {
    record(context, '2b', TITLE, undefined);
    const offerId = await createDrop(admin, { name: '2b pooled, 100 units, limit 2', stockType: 'pooled', quantity: 100, limit: 2 });
    const [player] = await createPlayers(admin, 'pf2b', 1);

    const outcomes = await Promise.all(Array.from({ length: 20 }, async () => outcomeOf(await reserve(player?.token ?? '', offerId, { quantity: 1 }))));

    const stock = await stockOf(admin, offerId);
    record(context, '2b', TITLE, stock);

    expect(tally(outcomes)).toEqual({ 'refused:LIMIT_EXCEEDED': 18, won: 2 });
    expect(stock).toMatchObject({ stock: 100, sold: 0, reserved: 2, available: 98 });
  });
});
