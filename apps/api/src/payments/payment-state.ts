export type PaymentStatus = 'pending' | 'succeeded' | 'failed' | 'refund_required';
export type WebhookEventType = 'payment.succeeded' | 'payment.failed';
/** What a received event did. `mismatch` is decided before the state machine runs and changes nothing. */
export type WebhookOutcome = 'applied' | 'ignored' | 'refund_required' | 'mismatch';

export interface Transition {
  next: PaymentStatus;
  /** `confirm` means: sell the held units and create the order and receipt. */
  effect: 'confirm' | 'none';
  outcome: Exclude<WebhookOutcome, 'mismatch'>;
}

/**
 * The payment state machine (decision 4). Pure: it knows nothing about the database.
 * `succeeded` and `refund_required` are final, so a late or out-of-order event can never undo them.
 * A failed attempt is not final, because the player may pay again while the hold lasts.
 * A success needs a live hold; without one the money is flagged for refund and no stock is touched.
 */
export function nextPaymentState(current: PaymentStatus, type: WebhookEventType, holdActive: boolean): Transition {
  if (current === 'succeeded' || current === 'refund_required') return { next: current, effect: 'none', outcome: 'ignored' };
  if (type === 'payment.failed') return { next: 'failed', effect: 'none', outcome: current === 'failed' ? 'ignored' : 'applied' };
  return holdActive ? { next: 'succeeded', effect: 'confirm', outcome: 'applied' } : { next: 'refund_required', effect: 'none', outcome: 'refund_required' };
}
