import { useState } from 'react';
import { messageOf } from '../../api/client';
import { useAdminPayments } from '../../api/hooks';
import type { AdminPayment, PaymentStatus } from '../../api/types';
import { DataTable, Disclosure, EmptyView, ErrorView, formatInstant, formatMoney, Heading, LoadingView, Page, Pagination, SelectInput, Stack, Text, type Column, type Option } from '../../ui';

const PAGE_SIZE = 20;
/** `GET /admin/payments` returns at most this many (PAYMENTS_LIMIT in apps/api/src/admin/admin.service.ts). */
const API_PAYMENT_CAP = 200;

const STATUS_LABEL: Record<PaymentStatus, string> = { pending: 'Pending', succeeded: 'Succeeded', failed: 'Failed', refund_required: 'Refund required' };
const STATUS_OPTIONS: Array<Option<PaymentStatus>> = (Object.keys(STATUS_LABEL) as PaymentStatus[]).map((value) => ({ value, label: STATUS_LABEL[value] }));

function History({ payment }: { payment: AdminPayment }) {
  if (payment.events.length === 0) return <Text small muted>No webhook received yet.</Text>;
  return (
    <Disclosure summary={`Webhook history (${payment.events.length})`}>
      <Stack gap={1}>
        {payment.events.map((event) => (
          <Stack key={event.eventId} gap={0.25}>
            <Text small mono>{event.eventId}</Text>
            <Text small>{event.type}, delivered {event.deliveryCount} {event.deliveryCount === 1 ? 'time' : 'times'}, outcome {event.outcome}</Text>
            <Text small muted>First {formatInstant(event.firstReceivedAt)}, last {formatInstant(event.lastReceivedAt)}</Text>
          </Stack>
        ))}
      </Stack>
    </Disclosure>
  );
}

const columns: Array<Column<AdminPayment>> = [
  {
    header: 'Player',
    cell: (payment) => (
      <Stack gap={0.25}>
        <Text>{payment.player}</Text>
        {payment.recipient !== payment.player ? <Text small muted>Gift for {payment.recipient}</Text> : null}
      </Stack>
    ),
  },
  { header: 'Drop', cell: (payment) => <Text>{payment.offer.name}</Text> },
  {
    header: 'Quantity',
    cell: (payment) => (
      <Stack gap={0.25}>
        <Text mono>{payment.quantity}</Text>
        {payment.serials.length > 0 ? <Text small muted>Serials {payment.serials.join(', ')}</Text> : null}
      </Stack>
    ),
  },
  { header: 'Time', cell: (payment) => <Text small>{formatInstant(payment.createdAt)}</Text> },
  { header: 'Amount', cell: (payment) => <Text mono>{formatMoney(payment.amountCents)}</Text> },
  {
    header: 'Status',
    cell: (payment) => (
      <Stack gap={0.25}>
        <Text>{STATUS_LABEL[payment.status]}</Text>
        {payment.status === 'refund_required' ? <Text small>Paid after the hold expired. No order. Nothing refunded yet.</Text> : null}
      </Stack>
    ),
  },
  { header: 'Webhooks', cell: (payment) => <History payment={payment} /> },
];

/** The newest payments, each with the player, what they hold or bought, and every webhook event received for it. */
export function AdminPaymentsPage() {
  const [status, setStatus] = useState<PaymentStatus | ''>('');
  const [page, setPage] = useState(1);
  const payments = useAdminPayments(status);

  const all = payments.data ?? [];
  const pageCount = Math.max(1, Math.ceil(all.length / PAGE_SIZE));
  const current = Math.min(page, pageCount);
  const rows = all.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);

  return (
    <Page width="lg">
      <Stack gap={3}>
        <Heading level={1}>Orders and payments</Heading>
        <Stack direction="row" gap={2} align="center" wrap>
          <div style={{ minWidth: 220 }}>
            <SelectInput<PaymentStatus>
              label="Status"
              value={status}
              options={STATUS_OPTIONS}
              emptyLabel="Any status"
              onChange={(value) => {
                setStatus(value);
                setPage(1);
              }}
            />
          </div>
          {payments.data ? (
            <Text small muted>
              <span aria-live="polite">{payments.data.length} {payments.data.length === 1 ? 'payment' : 'payments'}</span>
              . The newest first, refreshed every 5 seconds.
              {payments.data.length >= API_PAYMENT_CAP ? ` The server returns at most the newest ${API_PAYMENT_CAP}; older ones are not listed.` : ''}
            </Text>
          ) : null}
        </Stack>

        {payments.isPending ? <LoadingView label="Loading payments" /> : null}
        {payments.isError ? <ErrorView message={messageOf(payments.error)} onRetry={() => void payments.refetch()} /> : null}
        {payments.data && payments.data.length === 0 ? <EmptyView title="No payments" hint={status ? 'No payment has that status.' : 'Payments appear here once a player pays.'} /> : null}
        {payments.data && payments.data.length > 0 ? (
          <>
            <DataTable caption="Payments" columns={columns} rows={rows} rowKey={(payment) => payment.paymentId} rowTone={(payment) => (payment.status === 'refund_required' ? 'warning' : undefined)} />
            <Stack direction="row" justify="center">
              <Pagination page={current} pageCount={pageCount} onChange={setPage} />
            </Stack>
          </>
        ) : null}
      </Stack>
    </Page>
  );
}
