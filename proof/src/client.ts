import type { TestContext } from 'vitest';
import { loadConfig } from './config.js';

/**
 * A black-box client for the running stack. The proofs use only what a client or an operator has:
 * the public api, the admin test hooks (VERIFY_MODE) and the mock provider's control route.
 * They never touch the database and never sign a webhook themselves.
 */
const config = loadConfig();
const REQUEST_TIMEOUT_MS = 90_000;

export interface Reply<T = unknown> {
  status: number;
  body: { data?: T; error?: { code: string; message: string } };
}

export interface Player {
  username: string;
  token: string;
}

export interface Stock {
  stock: number;
  available: number;
  reserved: number;
  sold: number;
  state: string;
  serverNow: string;
}

export interface PaymentRow {
  paymentId: string;
  status: string;
  orderId: string | null;
  serials: number[];
  events: { eventId: string; type: string; deliveryCount: number; outcome: string }[];
}

export interface Delivery {
  eventId: string;
  type: string;
  status: number | 'network_error';
}

/** Distinguishes the players and drops of one run from earlier runs on the same stack. */
export const runId = Date.now().toString(36);

async function request(method: string, url: string, token?: string, body?: unknown): Promise<{ status: number; json: unknown }> {
  const headers: Record<string, string> = {};
  if (token) headers.cookie = `dv_session=${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  return { status: response.status, json: parseJson(await response.text()) };
}

function parseJson(text: string): unknown {
  try {
    return text === '' ? {} : JSON.parse(text);
  } catch {
    return { error: { code: 'NOT_JSON', message: text.slice(0, 200) } };
  }
}

/** A call to the api. Answers are `{data}` or `{error:{code,message}}`. */
export async function api<T = unknown>(method: string, path: string, token?: string, body?: unknown): Promise<Reply<T>> {
  const reply = await request(method, `${config.apiUrl}${path}`, token, body);
  return { status: reply.status, body: reply.json as Reply<T>['body'] };
}

/** Log in as the seeded admin and return its session token. */
export async function loginAdmin(): Promise<string> {
  const response = await fetch(`${config.apiUrl}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: config.adminUsername, password: config.adminPassword }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const token = /dv_session=([^;]+)/.exec(response.headers.getSetCookie()[0] ?? '')?.[1];
  if (response.status !== 200 || !token) throw new Error(`admin login failed with ${response.status}; check ADMIN_USERNAME and ADMIN_PASSWORD`);
  return token;
}

/** `count` players (`<tag>-<run>-1` ...) with a live session each, made through the admin test hook. */
export async function createPlayers(admin: string, tag: string, count: number): Promise<Player[]> {
  const made = await api<Player[]>('POST', '/admin/test/players', admin, { prefix: `${tag}-${runId}`, count });
  if (made.status !== 201 || !made.body.data) throw new Error(`could not create players: ${made.status} ${JSON.stringify(made.body)}`);
  return made.body.data;
}

export async function clockNow(admin: string): Promise<{ now: string; offsetMs: number }> {
  return ((await api<{ now: string; offsetMs: number }>('GET', '/admin/test/clock', admin)).body.data ?? { now: '', offsetMs: 0 }) as { now: string; offsetMs: number };
}

export async function resetClock(admin: string): Promise<void> {
  await api('PUT', '/admin/test/clock', admin, { offsetMs: 0 });
}

export async function advanceClock(admin: string, ms: number): Promise<void> {
  const moved = await api('POST', '/admin/test/clock/advance', admin, { ms });
  if (moved.status !== 200) throw new Error(`could not advance the clock: ${moved.status} ${JSON.stringify(moved.body)}`);
}

/** Create a `[proof]` drop that opens at the api's own clock now and stays open for an hour of api time. */
export async function createDrop(admin: string, drop: { name: string; stockType: 'pooled' | 'numbered'; quantity: number; limit: number }): Promise<string> {
  const game = (await api<{ items: { game: { id: string } }[] }>('GET', '/offers?pageSize=1')).body.data?.items[0]?.game.id;
  if (!game) throw new Error('the catalog has no game to attach the drop to; was the stack seeded?');
  const opensAt = new Date((await clockNow(admin)).now);
  const made = await api<{ id: string }>('POST', '/admin/drops', admin, {
    gameId: game,
    name: `[proof] ${drop.name}`,
    category: 'skin',
    priceCents: 1500,
    stockType: drop.stockType,
    quantity: drop.quantity,
    opensAt: opensAt.toISOString(),
    endsAt: new Date(opensAt.getTime() + 3_600_000).toISOString(),
    perPlayerLimit: drop.limit,
  });
  if (made.status !== 201 || !made.body.data) throw new Error(`could not create the drop: ${made.status} ${JSON.stringify(made.body)}`);
  return made.body.data.id;
}

export async function stockOf(admin: string, offerId: string): Promise<Stock> {
  return (await api<Stock>('GET', `/admin/drops/${offerId}/stock`, admin)).body.data as Stock;
}

export async function paymentsOf(admin: string, offerId: string): Promise<PaymentRow[]> {
  return (await api<PaymentRow[]>('GET', `/admin/payments?offerId=${offerId}`, admin)).body.data ?? [];
}

export const reserve = (token: string, offerId: string, body: { quantity?: number; serials?: number[] }) => api<{ id: string; expiresAt: string; status: string }>('POST', `/offers/${offerId}/reservations`, token, body);

export const checkout = (token: string, reservationId: string) => api<{ paymentId: string }>('POST', `/reservations/${reservationId}/checkout`, token, {});

/** Ask the mock provider to send webhooks for a payment. The api still verifies and validates every one. */
export async function deliver(paymentId: string, events: { type: 'payment.succeeded' | 'payment.failed'; repeat: number; delayMs: number }[], parallel = false): Promise<Delivery[]> {
  const sent = await request('POST', `${config.mockUrl}/control/payments/${paymentId}/deliver`, undefined, { events, parallel });
  return ((sent.json as { deliveries?: Delivery[] }).deliveries ?? []) as Delivery[];
}

/**
 * Read until `done` holds or the time is up, and return the last value either way, so the test can
 * record it and then assert on it. A slow stack shows up as a failed assertion with real numbers.
 */
export async function settle<T>(read: () => Promise<T>, done: (value: T) => boolean, timeoutMs = 30_000, intervalMs = 250): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let value = await read();
  while (!done(value) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
    value = await read();
  }
  return value;
}

/** Count outcomes by label, with the labels in a stable order. */
export function tally(outcomes: readonly string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const outcome of outcomes) counts[outcome] = (counts[outcome] ?? 0) + 1;
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
}

/** What a reserve call came to, as one short label. */
export function outcomeOf(reply: Reply<unknown>): string {
  return reply.status === 201 ? 'won' : `refused:${reply.body.error?.code ?? reply.status}`;
}

export interface ProofMeta {
  label: string;
  title: string;
  stock?: { stock: number; sold: number; reserved: number; available: number };
}

/** Hand the label and the final stock numbers to the reporter. Call before asserting, so a failure still reports them. */
export function record(context: TestContext, label: string, title: string, stock: Stock | undefined): void {
  const meta: ProofMeta = { label, title, ...(stock ? { stock: { stock: stock.stock, sold: stock.sold, reserved: stock.reserved, available: stock.available } } : {}) };
  (context.task.meta as { proof?: ProofMeta }).proof = meta;
}
