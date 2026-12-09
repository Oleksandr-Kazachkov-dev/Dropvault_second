import { useState } from 'react';
import { messageOf } from '../api/client';
import { usePurchases, useReceipt } from '../api/hooks';
import type { Purchase } from '../api/types';
import { Button, DataTable, EmptyView, ErrorView, formatInstant, formatMoney, Heading, LoadingView, Modal, Page, ReceiptQr, Stack, Text, type Column } from '../ui';

const STATUS_LABEL: Record<Purchase['status'], string> = { confirmed: 'Confirmed', refund_required: 'Refund required' };

function ReceiptDialog({ receiptId, onClose }: { receiptId: string | null; onClose: () => void }) {
  const receipt = useReceipt(receiptId);
  return (
    <Modal open={receiptId !== null} title="Receipt" onClose={onClose}>
      {receipt.isPending ? (
        <LoadingView label="Loading the receipt" />
      ) : receipt.isError ? (
        <ErrorView message={messageOf(receipt.error)} onRetry={() => void receipt.refetch()} />
      ) : (
        <Stack gap={2} align="center">
          <ReceiptQr receiptId={receipt.data.receiptId} />
          <Stack gap={0.5} align="center">
            <Text small muted>Receipt ID</Text>
            <Text mono>{receipt.data.receiptId}</Text>
          </Stack>
          <Stack gap={0.5} align="center">
            <Text>{receipt.data.offer.name} ({receipt.data.offer.game}) x {receipt.data.quantity}</Text>
            <Text small muted>{formatMoney(receipt.data.amountCents)} - {formatInstant(receipt.data.createdAt)}</Text>
            <Text small muted>Bought by {receipt.data.buyer} for {receipt.data.recipient}</Text>
          </Stack>
        </Stack>
      )}
    </Modal>
  );
}

/** The signed-in player's orders: bought for themselves, received as gifts, and gifts they sent. */
export function PurchasesPage() {
  const purchases = usePurchases();
  const [receiptId, setReceiptId] = useState<string | null>(null);

  const columns: Array<Column<Purchase>> = [
    {
      header: 'Drop',
      cell: (purchase) => (
        <Stack gap={0.25}>
          <Text>{purchase.offer.name}</Text>
          <Text small muted>{purchase.offer.game}</Text>
          {purchase.giftFrom ? <Text small>Gift from {purchase.giftFrom}</Text> : null}
          {purchase.giftTo ? <Text small>Gift to {purchase.giftTo}</Text> : null}
        </Stack>
      ),
    },
    {
      header: 'Quantity',
      cell: (purchase) => (
        <Stack gap={0.25}>
          <Text mono>{purchase.quantity}</Text>
          {purchase.serials.length > 0 ? <Text small muted>Serials {purchase.serials.join(', ')}</Text> : null}
        </Stack>
      ),
    },
    { header: 'Time', cell: (purchase) => <Text small>{formatInstant(purchase.createdAt)}</Text> },
    {
      header: 'Status',
      cell: (purchase) => (
        <Stack gap={0.25}>
          <Text>{STATUS_LABEL[purchase.status]}</Text>
          {purchase.status === 'refund_required' ? <Text small muted>Paid after the hold expired. No units were delivered and nothing has been refunded yet.</Text> : null}
        </Stack>
      ),
    },
    {
      header: 'Receipt',
      cell: (purchase) =>
        purchase.receiptId ? (
          <Button variant="secondary" aria-label={`Open the receipt for ${purchase.offer.name}`} onClick={() => setReceiptId(purchase.receiptId)}>
            Receipt
          </Button>
        ) : (
          <Text small muted>None</Text>
        ),
    },
  ];

  return (
    <Page width="lg">
      <Stack gap={3}>
        <Heading level={1}>My purchases</Heading>
        {purchases.isPending ? <LoadingView label="Loading your purchases" /> : null}
        {purchases.isError ? <ErrorView message={messageOf(purchases.error)} onRetry={() => void purchases.refetch()} /> : null}
        {purchases.data && purchases.data.length === 0 ? (
          <EmptyView title="Nothing here yet" hint="Confirmed purchases and gifts show up here once payment is confirmed." action={<Button to="/">Browse drops</Button>} />
        ) : null}
        {purchases.data && purchases.data.length > 0 ? (
          <DataTable caption="Purchases" columns={columns} rows={purchases.data} rowKey={(purchase) => purchase.paymentId} />
        ) : null}
      </Stack>
      <ReceiptDialog receiptId={receiptId} onClose={() => setReceiptId(null)} />
    </Page>
  );
}
