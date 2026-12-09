import { describe, expect, it } from 'vitest';
import { nextPaymentState, type PaymentStatus, type WebhookEventType } from '../src/payments/payment-state.js';

type Row = [current: PaymentStatus, event: WebhookEventType, holdActive: boolean, next: PaymentStatus, effect: 'confirm' | 'none', outcome: 'applied' | 'ignored' | 'refund_required'];

const SUCCEEDED = 'payment.succeeded';
const FAILED = 'payment.failed';

// Every combination of current status, event and hold state: the written transition table of decision 4.
const TABLE: Row[] = [
  ['pending', SUCCEEDED, true, 'succeeded', 'confirm', 'applied'],
  ['pending', SUCCEEDED, false, 'refund_required', 'none', 'refund_required'],
  ['pending', FAILED, true, 'failed', 'none', 'applied'],
  ['pending', FAILED, false, 'failed', 'none', 'applied'],
  ['failed', SUCCEEDED, true, 'succeeded', 'confirm', 'applied'],
  ['failed', SUCCEEDED, false, 'refund_required', 'none', 'refund_required'],
  ['failed', FAILED, true, 'failed', 'none', 'ignored'],
  ['failed', FAILED, false, 'failed', 'none', 'ignored'],
  ['succeeded', SUCCEEDED, true, 'succeeded', 'none', 'ignored'],
  ['succeeded', SUCCEEDED, false, 'succeeded', 'none', 'ignored'],
  ['succeeded', FAILED, true, 'succeeded', 'none', 'ignored'],
  ['succeeded', FAILED, false, 'succeeded', 'none', 'ignored'],
  ['refund_required', SUCCEEDED, true, 'refund_required', 'none', 'ignored'],
  ['refund_required', SUCCEEDED, false, 'refund_required', 'none', 'ignored'],
  ['refund_required', FAILED, true, 'refund_required', 'none', 'ignored'],
  ['refund_required', FAILED, false, 'refund_required', 'none', 'ignored'],
];

describe('payment state machine', () => {
  it.each(TABLE)('%s + %s (hold active: %s) -> %s, effect %s, outcome %s', (current, event, holdActive, next, effect, outcome) => {
    expect(nextPaymentState(current, event, holdActive)).toEqual({ next, effect, outcome });
  });
});
