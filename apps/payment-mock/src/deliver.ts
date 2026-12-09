import { signatureHeader } from './signing.js';
import type { EventType, PaymentSpec, PaymentStore, WebhookEvent } from './store.js';

export interface DeliveryConfig {
  webhookUrl: string;
  secret: string;
  /** Waits between attempts after a non-2xx answer: one retry per entry. */
  retryDelaysMs: readonly number[];
}

/** What to send for one payment: `repeat` identical copies of an event, starting `delayMs` after the request. */
export interface EventSpec {
  type: EventType;
  repeat: number;
  delayMs: number;
}

export interface DeliveryResult {
  eventId: string;
  type: EventType;
  /** The last HTTP status the api answered with, or `network_error` when it could not be reached. */
  status: number | 'network_error';
  attempts: number;
}

const ATTEMPT_TIMEOUT_MS = 10_000;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function post(config: DeliveryConfig, body: string): Promise<number | 'network_error'> {
  try {
    // A fresh timestamp per attempt, as a real provider does, so a retry is never rejected as too old.
    const response = await fetch(config.webhookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'dropvault-signature': signatureHeader(config.secret, Math.floor(Date.now() / 1000), body) },
      body,
      signal: AbortSignal.timeout(ATTEMPT_TIMEOUT_MS),
    });
    await response.body?.cancel();
    return response.status;
  } catch {
    return 'network_error';
  }
}

/** Send one event, retrying a non-2xx answer after each configured delay. Logs the id, type and status only. */
export async function deliverEvent(config: DeliveryConfig, event: WebhookEvent): Promise<DeliveryResult> {
  const body = JSON.stringify(event);
  let attempts = 0;
  for (;;) {
    attempts += 1;
    const status = await post(config, body);
    const retryDelay = config.retryDelaysMs[attempts - 1];
    const delivered = typeof status === 'number' && status >= 200 && status < 300;
    if (delivered || retryDelay === undefined) {
      console.log(JSON.stringify({ msg: 'webhook sent', eventId: event.eventId, type: event.type, status, attempts }));
      return { eventId: event.eventId, type: event.type, status, attempts };
    }
    await sleep(retryDelay);
  }
}

/**
 * Send the requested events. They go out in the order of their delays (ties keep the list order), one after
 * another, so a later entry with a shorter delay arrives first. In parallel mode every copy of every event is
 * sent at its own delay without waiting for the others, which is how concurrent duplicates are produced.
 */
export async function runDeliveries(config: DeliveryConfig, store: PaymentStore, payment: PaymentSpec, specs: readonly EventSpec[], parallel: boolean): Promise<DeliveryResult[]> {
  const jobs = specs
    .flatMap((spec, index) => Array.from({ length: spec.repeat }, () => ({ event: store.eventFor(payment, spec.type, index), delayMs: spec.delayMs })))
    .sort((a, b) => a.delayMs - b.delayMs);

  if (parallel) {
    return Promise.all(
      jobs.map(async (job) => {
        await sleep(job.delayMs);
        return deliverEvent(config, job.event);
      }),
    );
  }

  const startedAt = Date.now();
  const results: DeliveryResult[] = [];
  for (const job of jobs) {
    const wait = job.delayMs - (Date.now() - startedAt);
    if (wait > 0) await sleep(wait);
    results.push(await deliverEvent(config, job.event));
  }
  return results;
}
