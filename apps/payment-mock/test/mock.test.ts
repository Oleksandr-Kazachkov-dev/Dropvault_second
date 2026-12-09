import { createHmac } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createMockServer, type MockConfig } from '../src/server.js';
import { signatureHeader } from '../src/signing.js';

const SECRET = 'whsec_test_secret';
const RETURN_URL = 'http://127.0.0.1:8180/checkout/return?payment=pay-1';

interface Received {
  signature: string;
  body: string;
  at: number;
}

const servers: Server[] = [];

async function listen(server: Server): Promise<string> {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** Stands in for the api: records every webhook POST and answers with the queued statuses, then 200. */
async function startCapture(options: { statuses?: number[]; holdMs?: number } = {}): Promise<{ url: string; received: Received[] }> {
  const received: Received[] = [];
  const statuses = [...(options.statuses ?? [])];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      received.push({ signature: String(request.headers['dropvault-signature']), body: Buffer.concat(chunks).toString('utf8'), at: Date.now() });
      setTimeout(() => {
        response.writeHead(statuses.shift() ?? 200).end();
      }, options.holdMs ?? 0);
    });
  });
  return { url: await listen(server), received };
}

async function startMock(webhookUrl: string, overrides: Partial<MockConfig> = {}): Promise<string> {
  const config: MockConfig = { webhookUrl, secret: SECRET, publicUrl: '', verifyMode: true, slowDelayMs: 100, retryDelaysMs: [5, 5, 5], ...overrides };
  const url = await listen(createMockServer(config));
  config.publicUrl = url;
  return url;
}

async function json(url: string, method: string, body?: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

const register = (mock: string, paymentId = 'pay-1', amountCents = 1999): ReturnType<typeof json> =>
  json(`${mock}/payments`, 'POST', { paymentId, amountCents, currency: 'USD', returnUrl: RETURN_URL.replace('pay-1', paymentId) });

async function waitFor(condition: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 3000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function expectSigned(request: Received): void {
  const parts = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(request.signature);
  expect(parts, request.signature).not.toBeNull();
  expect(parts?.[2]).toBe(createHmac('sha256', SECRET).update(`${parts?.[1]}.${request.body}`).digest('hex'));
  expect(Math.abs(Number(parts?.[1]) - Date.now() / 1000)).toBeLessThan(10);
}

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
});

describe('payment mock', () => {
  it('signs the timestamp and body with HMAC-SHA256, matching a value computed with openssl', () => {
    const body = '{"eventId":"evt-1","type":"payment.succeeded"}';
    expect(signatureHeader(SECRET, 1767225600, body)).toBe('t=1767225600,v1=7a58a67287c5a271824923bfbc6b486700df60caa5cc576911f370559b47bd72');
  });

  it('registers a payment once, returns the same pay page for a repeat, and refuses other details or bad input', async () => {
    const capture = await startCapture();
    const mock = await startMock(capture.url);

    const first = await register(mock);
    expect([first.status, first.body]).toEqual([201, { payUrl: `${mock}/pay/pay-1` }]);
    const again = await register(mock);
    expect([again.status, again.body]).toEqual([200, { payUrl: `${mock}/pay/pay-1` }]);
    expect((await register(mock, 'pay-1', 2999)).status).toBe(409);

    const bad = [
      { paymentId: 'pay 2', amountCents: 100, currency: 'USD', returnUrl: RETURN_URL },
      { paymentId: 'pay-2', amountCents: 0, currency: 'USD', returnUrl: RETURN_URL },
      { paymentId: 'pay-2', amountCents: 1.5, currency: 'USD', returnUrl: RETURN_URL },
      { paymentId: 'pay-2', amountCents: 100, currency: 'EUR', returnUrl: RETURN_URL },
      { paymentId: 'pay-2', amountCents: 100, currency: 'USD', returnUrl: 'javascript:alert(1)' },
    ];
    for (const body of bad) expect((await json(`${mock}/payments`, 'POST', body)).status, JSON.stringify(body)).toBe(400);
  });

  it('delivers a repeated event under one id with a valid signature each time, then the failed event', async () => {
    const capture = await startCapture();
    const mock = await startMock(capture.url);
    await register(mock);

    const sent = await json(`${mock}/control/payments/pay-1/deliver`, 'POST', { events: [{ type: 'payment.succeeded', repeat: 3 }, { type: 'payment.failed' }] });
    expect(sent.status).toBe(200);
    expect(capture.received).toHaveLength(4);

    capture.received.forEach(expectSigned);
    const events = capture.received.map((request) => JSON.parse(request.body) as Record<string, string | number>);
    expect(events.slice(0, 3).map((event) => event.type)).toEqual(['payment.succeeded', 'payment.succeeded', 'payment.succeeded']);
    expect(new Set(capture.received.slice(0, 3).map((request) => request.body)).size, 'identical bytes, identical id').toBe(1);
    expect(events[3]?.type).toBe('payment.failed');
    expect(events[3]?.eventId).not.toBe(events[0]?.eventId);
    expect(events[0]).toMatchObject({ paymentId: 'pay-1', amountCents: 1999, currency: 'USD' });
    expect(Number.isNaN(Date.parse(String(events[0]?.occurredAt)))).toBe(false);

    // Asking again later re-sends the very same event (same bytes, including its time), never a new one.
    await new Promise((resolve) => setTimeout(resolve, 10));
    await json(`${mock}/control/payments/pay-1/deliver`, 'POST', { events: [{ type: 'payment.succeeded' }] });
    expect(capture.received).toHaveLength(5);
    expect(capture.received[4]?.body).toBe(capture.received[0]?.body);
  });

  it('delivers in the order of the delays, not the order of the list', async () => {
    const capture = await startCapture();
    const mock = await startMock(capture.url);
    await register(mock);

    await json(`${mock}/control/payments/pay-1/deliver`, 'POST', { events: [{ type: 'payment.succeeded', delayMs: 150 }, { type: 'payment.failed', delayMs: 0 }] });
    expect(capture.received.map((request) => (JSON.parse(request.body) as { type: string }).type)).toEqual(['payment.failed', 'payment.succeeded']);
  });

  it('sends duplicates at the same moment when asked to run in parallel', async () => {
    const capture = await startCapture({ holdMs: 200 });
    const mock = await startMock(capture.url);
    await register(mock);

    await json(`${mock}/control/payments/pay-1/deliver`, 'POST', { events: [{ type: 'payment.succeeded', repeat: 3 }], parallel: true });
    expect(capture.received).toHaveLength(3);
    const arrivals = capture.received.map((request) => request.at);
    expect(Math.max(...arrivals) - Math.min(...arrivals), 'one after another would be at least 400 ms apart').toBeLessThan(150);
  });

  it('retries a non-2xx answer with the same, validly signed event, and gives up after three retries', async () => {
    const flaky = await startCapture({ statuses: [500, 500, 200] });
    const mock = await startMock(flaky.url);
    await register(mock);
    const recovered = await json(`${mock}/control/payments/pay-1/deliver`, 'POST', { events: [{ type: 'payment.succeeded' }] });
    expect(flaky.received).toHaveLength(3);
    expect(new Set(flaky.received.map((request) => request.body)).size).toBe(1);
    flaky.received.forEach(expectSigned);
    expect(recovered.body).toMatchObject({ deliveries: [{ type: 'payment.succeeded', status: 200, attempts: 3 }] });

    const down = await startCapture({ statuses: [500, 500, 500, 500, 500] });
    const mockDown = await startMock(down.url);
    await register(mockDown);
    const gaveUp = await json(`${mockDown}/control/payments/pay-1/deliver`, 'POST', { events: [{ type: 'payment.failed' }] });
    expect(down.received).toHaveLength(4);
    expect(gaveUp.body).toMatchObject({ deliveries: [{ type: 'payment.failed', status: 500, attempts: 4 }] });
  });

  it('keeps the control routes off unless VERIFY_MODE is on, and only for registered payments and valid requests', async () => {
    const capture = await startCapture();
    const off = await startMock(capture.url, { verifyMode: false });
    await register(off);
    expect((await json(`${off}/control/payments/pay-1/deliver`, 'POST', { events: [{ type: 'payment.succeeded' }] })).status).toBe(404);

    const on = await startMock(capture.url);
    expect((await json(`${on}/control/payments/unknown/deliver`, 'POST', { events: [{ type: 'payment.succeeded' }] })).status).toBe(404);
    await register(on);
    for (const body of [{}, { events: [] }, { events: [{ type: 'payment.refunded' }] }, { events: [{ type: 'payment.failed', repeat: 11 }] }, { events: [{ type: 'payment.failed', delayMs: -1 }] }]) {
      expect((await json(`${on}/control/payments/pay-1/deliver`, 'POST', body)).status, JSON.stringify(body)).toBe(400);
    }
    expect(capture.received).toHaveLength(0);
  });

  it('serves a pay page whose buttons send the chosen events and send the buyer back to the shop', async () => {
    const capture = await startCapture();
    const mock = await startMock(capture.url);
    await register(mock);
    await register(mock, 'pay-2');

    const page = await fetch(`${mock}/pay/pay-1`);
    const html = await page.text();
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toContain('text/html');
    for (const action of ['succeed', 'fail', 'slow']) expect(html).toContain(`formaction="/pay/pay-1/${action}"`);
    expect(html).toContain('19.99');
    expect((await fetch(`${mock}/pay/unknown`)).status).toBe(404);

    const form = { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' } } as const;
    const succeed = await fetch(`${mock}/pay/pay-1/succeed`, { ...form, body: 'repeat3=on&failedAfter=on' });
    expect([succeed.status, succeed.headers.get('location')]).toEqual([303, RETURN_URL]);
    await waitFor(() => capture.received.length === 4, 'three succeeded events and one failed');
    expect(capture.received.map((request) => (JSON.parse(request.body) as { type: string }).type)).toEqual(['payment.succeeded', 'payment.succeeded', 'payment.succeeded', 'payment.failed']);

    const before = capture.received.length;
    const slow = await fetch(`${mock}/pay/pay-2/slow`, { ...form, body: '' });
    expect([slow.status, slow.headers.get('location')]).toEqual([303, RETURN_URL.replace('pay-1', 'pay-2')]);
    expect(capture.received.length, 'the redirect does not wait for the slow event').toBe(before);
    await waitFor(() => capture.received.length === before + 1, 'the slow event');
  });
});
