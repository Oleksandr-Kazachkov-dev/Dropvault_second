import type { EventSpec } from './deliver.js';
import type { PaymentSpec } from './store.js';

export type PayAction = 'succeed' | 'fail' | 'slow';

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = (value: string): string => value.replace(/[&<>"']/g, (character) => ESCAPES[character] ?? character);

/** The hosted pay page: three outcomes and two switches that make the mock misbehave the way real providers do. */
export function renderPayPage(payment: PaymentSpec): string {
  const id = escapeHtml(payment.paymentId);
  const amount = `${(payment.amountCents / 100).toFixed(2)} ${escapeHtml(payment.currency)}`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Mock payment provider</title>
<style>
  body { font-family: system-ui, sans-serif; max-width: 30rem; margin: 3rem auto; padding: 0 1rem; color: #1b1b1f; }
  .notice { background: #fff4d6; border: 1px solid #e6c15a; padding: .6rem .8rem; border-radius: .4rem; }
  .amount { font-size: 2rem; font-weight: 600; margin: 1rem 0; }
  label { display: block; margin: .4rem 0; }
  .actions { display: flex; gap: .6rem; margin-top: 1.2rem; flex-wrap: wrap; }
  button { font: inherit; padding: .6rem 1rem; border-radius: .4rem; border: 1px solid #555; background: #fff; cursor: pointer; }
  button.primary { background: #1b1b1f; color: #fff; }
</style>
</head>
<body>
<p class="notice">This is a mock payment provider for DropVault. No money moves.</p>
<h1>Pay for payment ${id}</h1>
<p class="amount">${amount}</p>
<form method="post">
  <label><input type="checkbox" name="repeat3"> Deliver the result 3 times (same event)</label>
  <label><input type="checkbox" name="failedAfter"> Send a failed event after the success</label>
  <div class="actions">
    <button class="primary" type="submit" formaction="/pay/${id}/succeed">Succeed</button>
    <button type="submit" formaction="/pay/${id}/fail">Fail</button>
    <button type="submit" formaction="/pay/${id}/slow">Succeed slowly</button>
  </div>
</form>
</body>
</html>
`;
}

/** The events a pay-page button and its switches ask for. "Slow" is a success that arrives after `slowDelayMs`. */
export function eventsFor(action: PayAction, form: URLSearchParams, slowDelayMs: number): EventSpec[] {
  const repeat = form.get('repeat3') === 'on' ? 3 : 1;
  if (action === 'fail') return [{ type: 'payment.failed', repeat, delayMs: 0 }];
  const delayMs = action === 'slow' ? slowDelayMs : 0;
  const specs: EventSpec[] = [{ type: 'payment.succeeded', repeat, delayMs }];
  if (form.get('failedAfter') === 'on') specs.push({ type: 'payment.failed', repeat: 1, delayMs });
  return specs;
}
