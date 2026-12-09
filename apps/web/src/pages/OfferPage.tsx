import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { messageOf } from '../api/client';
import { useMe, useMyReservations, useOffer, usePurchases } from '../api/hooks';
import { CATEGORY_LABELS, type Reservation } from '../api/types';
import { Button, Countdown, ErrorView, formatInstant, Heading, LoadingView, Money, Notice, Page, Panel, Stack, StateBadge, Text } from '../ui';
import { HoldPanel } from './HoldPanel';
import { ReserveForm } from './ReserveForm';

const sum = (values: number[]): number => values.reduce((total, value) => total + value, 0);

/** One drop: what it is, how much is left, the player's own holds, and the form to reserve. */
export function OfferPage() {
  const { id = '' } = useParams();
  const client = useQueryClient();
  const me = useMe();
  const offer = useOffer(id);
  const holds = useMyReservations(id);
  const purchases = usePurchases();
  // Every hold this page has seen. The active list forgets a hold the moment it expires or is paid, so each panel
  // keeps following its own record and tells the player what became of it, until they dismiss it.
  const [known, setKnown] = useState<Reservation[]>([]);

  const isPlayer = me.data?.role === 'player';

  useEffect(() => {
    const fresh = holds.data;
    if (!fresh) return;
    setKnown((current) => {
      const seen = new Set(current.map((hold) => hold.id));
      const added = fresh.filter((hold) => !seen.has(hold.id));
      return added.length > 0 ? [...added, ...current] : current;
    });
  }, [holds.data]);

  /** Stock, serials and the active list change when a hold ends; read them again. */
  const refreshStock = (): void => {
    void holds.refetch();
    void offer.refetch();
    void client.invalidateQueries({ queryKey: ['units', id] });
  };

  if (offer.isPending) return <LoadingView label="Loading the drop" />;
  if (offer.isError) {
    return (
      <Page width="sm">
        <Stack gap={2}>
          <ErrorView message={messageOf(offer.error)} onRetry={() => void offer.refetch()} />
          <Stack direction="row"><Button variant="secondary" to="/">Back to the catalog</Button></Stack>
        </Stack>
      </Page>
    );
  }

  const data = offer.data;
  const active = holds.data ?? [];
  // What the player already counts for themselves in this drop, so the form can cap a new reservation.
  const owned =
    sum((purchases.data ?? []).filter((purchase) => purchase.offer.id === id && purchase.status === 'confirmed' && purchase.giftTo === undefined).map((purchase) => purchase.quantity)) +
    sum(active.filter((hold) => hold.recipient === null).map((hold) => hold.quantity));

  return (
    <Page width="lg">
      <Stack gap={3}>
        <Stack direction="row"><Button variant="text" to="/">All drops</Button></Stack>

        <Panel>
          <Stack gap={1.5}>
            <Stack direction="row" justify="space-between" align="center">
              <Text muted>{data.game.name} - {CATEGORY_LABELS[data.category]}</Text>
              <StateBadge state={data.state} />
            </Stack>
            <Heading level={1}>{data.name}</Heading>
            <Text><Money cents={data.priceCents} /> each</Text>
            <Stack gap={0.5}>
              <Text>
                {data.available} of {data.stock} left{data.stockType === 'numbered' ? ' (numbered)' : ''}
              </Text>
              <Text small muted>Limit {data.perPlayerLimit} per player. Opens {formatInstant(data.opensAt)}, ends {formatInstant(data.endsAt)}.</Text>
              {data.state === 'upcoming' ? (
                <Text><Countdown targetIso={data.opensAt} skewMs={data.skewMs} prefix="Opens in" onElapsed={() => void offer.refetch()} /></Text>
              ) : data.state === 'ended' ? (
                <Text muted>This drop has ended</Text>
              ) : (
                <Text muted><Countdown targetIso={data.endsAt} skewMs={data.skewMs} prefix="Ends in" onElapsed={() => void offer.refetch()} /></Text>
              )}
            </Stack>
          </Stack>
        </Panel>

        {holds.isError ? <Notice tone="error">{messageOf(holds.error)}</Notice> : null}
        {known.map((hold) => (
          <HoldPanel key={hold.id} initial={hold} onChanged={refreshStock} onDismiss={() => setKnown((current) => current.filter((item) => item.id !== hold.id))} />
        ))}

        {isPlayer ? <ReserveForm offer={data} owned={owned} /> : <Notice tone="info">Only player accounts can reserve units.</Notice>}
      </Stack>
    </Page>
  );
}
