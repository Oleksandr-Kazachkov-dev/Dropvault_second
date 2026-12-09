export type EventType = 'payment.succeeded' | 'payment.failed';

export interface PaymentSpec {
  paymentId: string;
  amountCents: number;
  currency: string;
  returnUrl: string;
}

export interface WebhookEvent {
  eventId: string;
  paymentId: string;
  type: EventType;
  amountCents: number;
  currency: string;
  occurredAt: string;
}

export class ConflictError extends Error {}

/**
 * The payments the api registered and the events sent for them.
 * SHORTCUT: in memory with no eviction, so a restart forgets pending payments. That is fine for a mock that
 * lives for a demo or a test run; put a store behind these methods if payments must survive a restart.
 */
export class PaymentStore {
  private readonly payments = new Map<string, PaymentSpec>();
  private readonly events = new Map<string, WebhookEvent>();

  /** Register a payment. Returns false when the same payment was already registered; different details are a conflict. */
  register(spec: PaymentSpec): boolean {
    const existing = this.payments.get(spec.paymentId);
    if (!existing) {
      this.payments.set(spec.paymentId, { ...spec });
      return true;
    }
    if (existing.amountCents !== spec.amountCents || existing.currency !== spec.currency || existing.returnUrl !== spec.returnUrl) {
      throw new ConflictError(`Payment ${spec.paymentId} is already registered with different details`);
    }
    return false;
  }

  find(paymentId: string): PaymentSpec | undefined {
    return this.payments.get(paymentId);
  }

  /**
   * The event for (payment, type, position in the request). The first call fixes its id and time, so a repeat,
   * a retry or a later request for the same position sends the identical event: the brief's "same webhook again".
   */
  eventFor(payment: PaymentSpec, type: EventType, index: number): WebhookEvent {
    const eventId = `evt_${payment.paymentId}_${index}_${type === 'payment.succeeded' ? 'succeeded' : 'failed'}`;
    let event = this.events.get(eventId);
    if (!event) {
      event = { eventId, paymentId: payment.paymentId, type, amountCents: payment.amountCents, currency: payment.currency, occurredAt: new Date().toISOString() };
      this.events.set(eventId, event);
    }
    return event;
  }
}
