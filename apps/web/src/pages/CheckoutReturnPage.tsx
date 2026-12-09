import { useSearchParams } from 'react-router-dom';
import { messageOf } from '../api/client';
import { usePayment } from '../api/hooks';
import type { PaymentStatus } from '../api/types';
import { Button, ErrorView, Heading, LoadingView, Notice, Page, Panel, Stack, Text } from '../ui';

/** What each final or pending status tells the player. Only the server's payment status picks one, never the address bar. */
function Outcome({ status }: { status: PaymentStatus }) {
  if (status === 'succeeded') {
    return (
      <Stack gap={2}>
        <Notice tone="success">Confirmed</Notice>
        <Text>Your payment is confirmed and the order is created.</Text>
        <Stack direction="row" gap={1.5} wrap>
          <Button to="/purchases">My purchases</Button>
          <Button variant="secondary" to="/">Back to the catalog</Button>
        </Stack>
      </Stack>
    );
  }
  if (status === 'failed') {
    return (
      <Stack gap={2}>
        <Notice tone="error">Payment failed</Notice>
        <Text>No order was created. The units stay held until the hold runs out, then they go back to stock. While the hold lasts you can open the drop and pay again.</Text>
        <Stack direction="row"><Button to="/">Back to the catalog</Button></Stack>
      </Stack>
    );
  }
  if (status === 'refund_required') {
    return (
      <Stack gap={2}>
        <Notice tone="warning">Payment arrived after the hold expired</Notice>
        <Text>The units had already been released, so no order was created. The payment is recorded as needing a refund. Nothing has been refunded automatically.</Text>
        <Stack direction="row"><Button to="/">Back to the catalog</Button></Stack>
      </Stack>
    );
  }
  return (
    <Stack gap={2}>
      <Notice tone="info">Waiting for payment confirmation</Notice>
      <Text muted>This page checks with the server every second or two. You can leave it; the result will appear in My purchases once confirmed.</Text>
    </Stack>
  );
}

/** Where the payment provider sends the player back. It asks the server for the payment's status and polls until it is final. */
export function CheckoutReturnPage() {
  const [params] = useSearchParams();
  const paymentId = params.get('payment') ?? undefined;
  const payment = usePayment(paymentId);

  return (
    <Page width="sm">
      <Stack gap={3}>
        <Heading level={1}>Payment</Heading>
        <Panel>
          {paymentId === undefined ? (
            <ErrorView message="There is no payment to check. Start from a drop page." />
          ) : payment.isPending ? (
            <LoadingView label="Waiting for payment confirmation" />
          ) : payment.isError ? (
            <ErrorView message={messageOf(payment.error)} onRetry={() => void payment.refetch()} />
          ) : (
            <Outcome status={payment.data.status} />
          )}
        </Panel>
      </Stack>
    </Page>
  );
}
