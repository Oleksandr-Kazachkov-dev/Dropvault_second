import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { advanceClock, api, clockNow, createDrop, createPlayers, loginAdmin, record, reserve, resetClock, settle, stockOf } from '../src/client.js';

const TITLE = 'with a controlled clock an unpaid hold expires, its units return to stock and another player takes them';

describe('proof 4: an unpaid reservation expires and its units can be reserved again', () => {
  let admin: string;

  beforeAll(async () => {
    admin = await loginAdmin();
    await resetClock(admin);
  });

  // Whatever happens, leave the shared api clock at real time.
  afterAll(async () => {
    await resetClock(admin);
  });

  it(TITLE, async (context) => {
    record(context, '4', TITLE, undefined);
    const offerId = await createDrop(admin, { name: '4 pooled, 2 units, limit 2', stockType: 'pooled', quantity: 2, limit: 2 });
    const [playerA, playerB] = await createPlayers(admin, 'pf4', 2);

    const held = await reserve(playerA?.token ?? '', offerId, { quantity: 2 });
    const whileHeld = await stockOf(admin, offerId);

    // Move the api's clock past the hold's expiry; nothing waits in real time.
    const now = Date.parse((await clockNow(admin)).now);
    await advanceClock(admin, Math.max(0, Date.parse(held.body.data?.expiresAt ?? '') - now) + 1000);

    const released = await settle(() => stockOf(admin, offerId), (value) => value.reserved === 0 && value.available === 2);
    const holdOfA = await api<{ status: string }>('GET', `/reservations/${held.body.data?.id ?? ''}`, playerA?.token);
    const second = await reserve(playerB?.token ?? '', offerId, { quantity: 2 });
    const stock = await stockOf(admin, offerId);
    record(context, '4', TITLE, stock);

    expect(held.status).toBe(201);
    expect(whileHeld).toMatchObject({ stock: 2, sold: 0, reserved: 2, available: 0 });
    expect(released).toMatchObject({ stock: 2, sold: 0, reserved: 0, available: 2 });
    expect(holdOfA.body.data?.status).toBe('expired');
    expect(second.status, JSON.stringify(second.body)).toBe(201);
    expect(stock).toMatchObject({ stock: 2, sold: 0, reserved: 2, available: 0 });
  });
});
