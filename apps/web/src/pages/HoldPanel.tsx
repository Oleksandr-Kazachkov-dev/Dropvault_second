import { useState } from 'react';
import { messageOf } from '../api/client';
import { useCheckout, useReservation } from '../api/hooks';
import type { Reservation } from '../api/types';
import { Button, Countdown, Heading, Notice, Panel, Stack, Text } from '../ui';

function describe(hold: Reservation): string {
  const units = `${hold.quantity} ${hold.quantity === 1 ? 'unit' : 'units'}`;
  const serials = hold.serials.length > 0 ? ` (serials ${hold.serials.join(', ')})` : '';
  const gift = hold.recipient ? `, as a gift for ${hold.recipient}` : '';
  return `${units}${serials}${gift}`;
}

/**
 * One hold of the signed-in player. It follows the hold's own record on the server, so it learns the true outcome
 * (still active, expired, or paid) even when the active list has already dropped it. The countdown follows the
 * server's deadline; when it reaches zero Pay goes away at once and the server is asked what happened.
 */
export function HoldPanel({ initial, onChanged, onDismiss }: { initial: Reservation; onChanged: () => void; onDismiss: () => void }) {
  const record = useReservation(initial.id);
  const checkout = useCheckout();
  const [elapsed, setElapsed] = useState(false);
  const hold = record.data ?? initial;
  // The countdown can reach zero a moment before the server's answer; only an active hold is overridden.
  const status = hold.status === 'active' && elapsed ? 'expired' : hold.status;
  // The checkout answer only says where to pay. The button stays disabled while the browser leaves for that page.
  const leaving = checkout.isPending || checkout.isSuccess;

  const pay = (): void => {
    checkout.mutate(hold.id, { onSuccess: ({ payUrl }) => window.location.assign(payUrl) });
  };
  const onElapsed = (): void => {
    setElapsed(true);
    void record.refetch();
    onChanged();
  };

  return (
    <Panel>
      <Stack gap={1.5}>
        <Heading level={3}>{status === 'active' ? 'Your hold' : status === 'expired' ? 'Hold expired' : 'Hold paid'}</Heading>
        <Text>{describe(hold)}</Text>
        {status === 'active' ? (
          <>
            <Text>
              <Countdown targetIso={hold.expiresAt} skewMs={hold.skewMs} prefix="Time left" onElapsed={onElapsed} />
            </Text>
            <Text small muted>The hold is not extended. If the time runs out before payment is confirmed, the units go back to stock.</Text>
            {checkout.isError ? <Notice tone="error">{messageOf(checkout.error)}</Notice> : null}
            <Stack direction="row">
              <Button busy={leaving} onClick={pay}>
                Pay
              </Button>
            </Stack>
          </>
        ) : status === 'expired' ? (
          <>
            <Notice tone="warning">Hold expired - units returned to stock. Reserve again if you still want them.</Notice>
            <Stack direction="row"><Button variant="text" onClick={onDismiss}>Dismiss</Button></Stack>
          </>
        ) : (
          <>
            <Notice tone="success">This hold was paid and the purchase is confirmed.</Notice>
            <Stack direction="row" gap={1.5} wrap>
              <Button to="/purchases">My purchases</Button>
              <Button variant="text" onClick={onDismiss}>Dismiss</Button>
            </Stack>
          </>
        )}
      </Stack>
    </Panel>
  );
}
