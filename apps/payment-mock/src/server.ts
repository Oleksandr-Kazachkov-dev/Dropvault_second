import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { type DeliveryConfig, type EventSpec, runDeliveries } from './deliver.js';
import { eventsFor, type PayAction, renderPayPage } from './pay-page.js';
import { ConflictError, type EventType, type PaymentSpec, PaymentStore } from './store.js';

export interface MockConfig extends DeliveryConfig {
  /** The address a browser reaches this mock at, used to build pay-page links. */
  publicUrl: string;
  /** Turns on `/control/*`. Off, those routes do not exist (404). */
  verifyMode: boolean;
  /** How late the pay page's "slow" outcome arrives. */
  slowDelayMs: number;
}

const MAX_BODY_BYTES = 16 * 1024;
const MAX_EVENTS = 10;
const MAX_REPEAT = 10;
const MAX_DELAY_MS = 60_000;
const PAYMENT_ID = /^[A-Za-z0-9_-]{1,64}$/;
const EVENT_TYPES: readonly EventType[] = ['payment.succeeded', 'payment.failed'];

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const notFound = (): HttpError => new HttpError(404, 'NOT_FOUND', 'Not found');
const invalid = (message: string): HttpError => new HttpError(400, 'VALIDATION_ERROR', message);

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  response.end(JSON.stringify(body));
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'PAYLOAD_TOO_LARGE', 'Request body too large');
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function parseJson(text: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw invalid('Body must be valid JSON');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw invalid('Body must be a JSON object');
  return value as Record<string, unknown>;
}

function parsePayment(body: Record<string, unknown>): PaymentSpec {
  const { paymentId, amountCents, currency, returnUrl } = body;
  if (typeof paymentId !== 'string' || !PAYMENT_ID.test(paymentId)) throw invalid('paymentId must be 1-64 letters, digits, "-" or "_"');
  if (typeof amountCents !== 'number' || !Number.isSafeInteger(amountCents) || amountCents < 1 || amountCents > 100_000_000) throw invalid('amountCents must be a positive whole number');
  if (currency !== 'USD') throw invalid('currency must be USD');
  if (typeof returnUrl !== 'string' || returnUrl.length > 2048) throw invalid('returnUrl must be an http(s) URL');
  let parsed: URL;
  try {
    parsed = new URL(returnUrl);
  } catch {
    throw invalid('returnUrl must be an http(s) URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw invalid('returnUrl must be an http(s) URL');
  return { paymentId, amountCents, currency, returnUrl };
}

function parseDeliverRequest(body: Record<string, unknown>): { events: EventSpec[]; parallel: boolean } {
  const { events, parallel } = body;
  if (!Array.isArray(events) || events.length < 1 || events.length > MAX_EVENTS) throw invalid(`events must be a list of 1 to ${MAX_EVENTS} entries`);
  if (parallel !== undefined && typeof parallel !== 'boolean') throw invalid('parallel must be true or false');
  const specs = events.map((entry: unknown): EventSpec => {
    const spec = (typeof entry === 'object' && entry !== null ? entry : {}) as Record<string, unknown>;
    const { type, repeat = 1, delayMs = 0 } = spec;
    if (typeof type !== 'string' || !EVENT_TYPES.includes(type as EventType)) throw invalid(`type must be one of ${EVENT_TYPES.join(', ')}`);
    if (typeof repeat !== 'number' || !Number.isInteger(repeat) || repeat < 1 || repeat > MAX_REPEAT) throw invalid(`repeat must be a whole number from 1 to ${MAX_REPEAT}`);
    if (typeof delayMs !== 'number' || !Number.isInteger(delayMs) || delayMs < 0 || delayMs > MAX_DELAY_MS) throw invalid(`delayMs must be a whole number from 0 to ${MAX_DELAY_MS}`);
    return { type: type as EventType, repeat, delayMs };
  });
  return { events: specs, parallel: parallel === true };
}

/** The mock provider. Build it with a config, then `listen` on a port of your choice. */
export function createMockServer(config: MockConfig): Server {
  const store = new PaymentStore();

  const payment = (id: string | undefined): PaymentSpec => {
    const found = id && PAYMENT_ID.test(id) ? store.find(id) : undefined;
    if (!found) throw notFound();
    return found;
  };

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const method = request.method ?? 'GET';
    const path = new URL(request.url ?? '/', 'http://mock').pathname;

    if (method === 'GET' && path === '/health') return sendJson(response, 200, { status: 'ok' });

    if (method === 'POST' && path === '/payments') {
      const spec = parsePayment(parseJson(await readBody(request)));
      const created = store.register(spec);
      return sendJson(response, created ? 201 : 200, { payUrl: `${config.publicUrl}/pay/${spec.paymentId}` });
    }

    const page = /^\/pay\/([^/]+)$/.exec(path);
    if (method === 'GET' && page) {
      // Look the payment up first: once headers are written, a 404 can no longer be sent.
      const html = renderPayPage(payment(page[1]));
      response.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
      });
      response.end(html);
      return;
    }

    const press = /^\/pay\/([^/]+)\/(succeed|fail|slow)$/.exec(path);
    if (method === 'POST' && press) {
      const found = payment(press[1]);
      const specs = eventsFor(press[2] as PayAction, new URLSearchParams(await readBody(request)), config.slowDelayMs);
      // Delivery runs on its own: the buyer is sent back to the shop at once, even for the slow outcome.
      void runDeliveries(config, store, found, specs, false).catch((error: unknown) => console.error(JSON.stringify({ msg: 'delivery failed', error: String(error) })));
      response.writeHead(303, { location: found.returnUrl });
      response.end();
      return;
    }

    const control = /^\/control\/payments\/([^/]+)\/deliver$/.exec(path);
    if (method === 'POST' && control && config.verifyMode) {
      const found = payment(control[1]);
      const { events, parallel } = parseDeliverRequest(parseJson(await readBody(request)));
      return sendJson(response, 200, { deliveries: await runDeliveries(config, store, found, events, parallel) });
    }

    throw notFound();
  }

  return createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      if (response.headersSent) return response.destroy();
      if (error instanceof HttpError) return sendJson(response, error.status, { error: { code: error.code, message: error.message } });
      if (error instanceof ConflictError) return sendJson(response, 409, { error: { code: 'PAYMENT_CONFLICT', message: error.message } });
      console.error(JSON.stringify({ msg: 'unhandled error', error: String(error) }));
      sendJson(response, 500, { error: { code: 'INTERNAL_ERROR', message: 'Something went wrong' } });
    });
  });
}
