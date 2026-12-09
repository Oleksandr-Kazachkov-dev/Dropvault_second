import { useState } from 'react';
import { messageOf } from '../../api/client';
import { useAdminDrops } from '../../api/hooks';
import type { AdminDrop } from '../../api/types';
import { Button, DataTable, DROP_STATE_OPTIONS, EmptyView, ErrorView, formatInstant, Heading, LoadingView, Notice, Page, Pagination, SelectInput, Stack, StateBadge, Text, type Column, type DropState } from '../../ui';
import { CreateDropDialog } from './CreateDropDialog';

const PAGE_SIZE = 20;

const columns: Array<Column<AdminDrop>> = [
  {
    header: 'Drop',
    cell: (drop) => (
      <Stack gap={0.25}>
        <Text>{drop.name}</Text>
        <Text small muted>{drop.game.name}</Text>
      </Stack>
    ),
  },
  { header: 'State', cell: (drop) => <StateBadge state={drop.state} /> },
  { header: 'Stock type', cell: (drop) => <Text small>{drop.stockType === 'numbered' ? 'Numbered' : 'Pooled'}</Text> },
  { header: 'Total', cell: (drop) => <Text mono>{drop.stock}</Text> },
  { header: 'Available', cell: (drop) => <Text mono>{drop.available}</Text> },
  { header: 'Reserved', cell: (drop) => <Text mono>{drop.reserved}</Text> },
  { header: 'Sold', cell: (drop) => <Text mono>{drop.sold}</Text> },
  { header: 'Limit', cell: (drop) => <Text mono>{drop.perPlayerLimit}</Text> },
  { header: 'Opens', cell: (drop) => <Text small>{formatInstant(drop.opensAt)}</Text> },
  { header: 'Ends', cell: (drop) => <Text small>{formatInstant(drop.endsAt)}</Text> },
];

/** Every drop with its stock, newest opening first. Stock refreshes by itself while any listed drop is live. */
export function AdminDropsPage() {
  const [state, setState] = useState<DropState | ''>('');
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<string | null>(null);
  const drops = useAdminDrops(state);

  const all = drops.data ?? [];
  const pageCount = Math.max(1, Math.ceil(all.length / PAGE_SIZE));
  const current = Math.min(page, pageCount);
  const rows = all.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);
  const watching = all.some((drop) => drop.state === 'live' || drop.state === 'sold_out');

  return (
    <Page width="lg">
      <Stack gap={3}>
        <Stack direction="row" justify="space-between" align="center" wrap>
          <Heading level={1}>Drops</Heading>
          <Button
            onClick={() => {
              setCreated(null);
              setCreating(true);
            }}
          >
            Create drop
          </Button>
        </Stack>

        {created ? <Notice tone="success">Created {created}.</Notice> : null}

        <Stack direction="row" gap={2} align="center" wrap>
          <div style={{ minWidth: 220 }}>
            <SelectInput<DropState>
              label="State"
              value={state}
              options={DROP_STATE_OPTIONS}
              emptyLabel="Any state"
              onChange={(value) => {
                setState(value);
                setPage(1);
              }}
            />
          </div>
          {drops.data ? (
            <Text small muted>
              <span aria-live="polite">{all.length} {all.length === 1 ? 'drop' : 'drops'}</span>
              {watching ? '. Stock refreshes every 2 seconds while drops are live.' : '.'}
            </Text>
          ) : null}
        </Stack>

        {drops.isPending ? <LoadingView label="Loading drops" /> : null}
        {drops.isError ? <ErrorView message={messageOf(drops.error)} onRetry={() => void drops.refetch()} /> : null}
        {drops.data && all.length === 0 ? <EmptyView title="No drops" hint={state ? 'No drop is in that state.' : 'Create the first drop.'} /> : null}
        {drops.data && all.length > 0 ? (
          <>
            <DataTable caption="Drops" columns={columns} rows={rows} rowKey={(drop) => drop.id} />
            <Stack direction="row" justify="center">
              <Pagination page={current} pageCount={pageCount} onChange={setPage} />
            </Stack>
          </>
        ) : null}
      </Stack>
      <CreateDropDialog open={creating} onClose={() => setCreating(false)} onCreated={setCreated} />
    </Page>
  );
}
