import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { messageOf } from '../api/client';
import { useGames, useOffers } from '../api/hooks';
import { CATEGORY_LABELS, type Category, type Offer } from '../api/types';
import { useDebouncedText } from '../hooks/useDebouncedText';
import {
  Button,
  CardGrid,
  Countdown,
  DateTimeRangeFilter,
  DROP_STATE_OPTIONS,
  EmptyView,
  ErrorView,
  FieldGrid,
  Heading,
  LoadingView,
  Money,
  MultiSelect,
  Page,
  Pagination,
  Panel,
  SelectInput,
  Stack,
  StateBadge,
  Text,
  TextInput,
  type DateTimeRange,
  type DropState,
  type Option,
} from '../ui';

const PAGE_SIZE = 12;

/** The query keys the catalog understands. They are the API's own names, so the URL and the API query match. */
const FILTER_KEYS = ['q', 'games', 'category', 'state', 'priceMin', 'priceMax', 'opensFrom', 'opensTo'] as const;

const CATEGORY_OPTIONS: Array<Option<string>> = (Object.keys(CATEGORY_LABELS) as Category[]).map((value) => ({ value, label: CATEGORY_LABELS[value] }));

/** The URL carries prices in cents (as the API does); the fields show dollars. */
const centsToDollars = (cents: string): string => (cents === '' ? '' : String(Number(cents) / 100));
function dollarsToCents(text: string): string {
  const dollars = Number(text);
  return text.trim() === '' || !Number.isFinite(dollars) || dollars < 0 ? '' : String(Math.round(dollars * 100));
}

/** The API query for the current URL: only known keys, plus the page. Anything else in the URL is ignored. */
function apiQuery(params: URLSearchParams): string {
  const query = new URLSearchParams();
  for (const key of FILTER_KEYS) {
    const value = params.get(key);
    if (value) query.set(key, value);
  }
  const page = Number(params.get('page'));
  if (Number.isInteger(page) && page > 1) query.set('page', String(page));
  query.set('pageSize', String(PAGE_SIZE));
  return query.toString();
}

function OfferCard({ offer, skewMs, onElapsed }: { offer: Offer; skewMs: number; onElapsed: () => void }) {
  return (
    <Panel>
      <Stack gap={1.5}>
        <Stack direction="row" justify="space-between" align="center">
          <Text muted small>{offer.game.name}</Text>
          <StateBadge state={offer.state} />
        </Stack>
        <Heading level={3}>{offer.name}</Heading>
        <Stack direction="row" justify="space-between" align="center">
          <Text small muted>{CATEGORY_LABELS[offer.category]}</Text>
          <Text><Money cents={offer.priceCents} /></Text>
        </Stack>
        <Stack gap={0.5}>
          <Text small>
            {offer.available} of {offer.stock} left
            {offer.stockType === 'numbered' ? ' (numbered)' : ''}
          </Text>
          <Text small muted>Limit {offer.perPlayerLimit} per player</Text>
          {offer.state === 'upcoming' ? (
            <Text small><Countdown targetIso={offer.opensAt} skewMs={skewMs} prefix="Opens in" onElapsed={onElapsed} /></Text>
          ) : offer.state === 'ended' ? (
            <Text small muted>This drop has ended</Text>
          ) : (
            <Text small muted><Countdown targetIso={offer.endsAt} skewMs={skewMs} prefix="Ends in" onElapsed={onElapsed} /></Text>
          )}
        </Stack>
        <Stack direction="row">
          <Button variant="secondary" to={`/offers/${offer.id}`} aria-label={`View drop: ${offer.name}`}>View drop</Button>
        </Stack>
      </Stack>
    </Panel>
  );
}

export function CatalogPage() {
  const [params, setParams] = useSearchParams();
  const offers = useOffers(apiQuery(params));
  const games = useGames();
  const [resetKey, setResetKey] = useState(0);

  const read = (key: (typeof FILTER_KEYS)[number]): string => params.get(key) ?? '';
  /**
   * Sets or removes filters. Changing a filter goes back to page 1.
   * It starts from the address bar as it is right now, not from the last render: two debounced fields can commit
   * a few milliseconds apart, before the first write has been rendered, and must not undo each other.
   */
  const update = (patch: Partial<Record<(typeof FILTER_KEYS)[number] | 'page', string | undefined>>, replace = false): void => {
    const next = new URLSearchParams(window.location.search);
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined || value === '') next.delete(key);
      else next.set(key, value);
    }
    if (!('page' in patch)) next.delete('page');
    setParams(next, { replace });
  };

  const [searchText, setSearchText] = useDebouncedText({
    urlValue: read('q'),
    format: (value) => value,
    parse: (text) => text.trim(),
    commit: (value) => update({ q: value }, true),
    resetKey,
  });
  const [minText, setMinText] = useDebouncedText({ urlValue: read('priceMin'), format: centsToDollars, parse: dollarsToCents, commit: (value) => update({ priceMin: value }), resetKey });
  const [maxText, setMaxText] = useDebouncedText({ urlValue: read('priceMax'), format: centsToDollars, parse: dollarsToCents, commit: (value) => update({ priceMax: value }), resetKey });

  const gameOptions: Array<Option<string>> = (games.data ?? []).map((game) => ({ value: game.id, label: game.name }));
  const selectedGames = read('games') === '' ? [] : read('games').split(',');
  const range: DateTimeRange = { from: read('opensFrom') || undefined, to: read('opensTo') || undefined };

  const clearFilters = (): void => {
    setResetKey((key) => key + 1);
    setParams(new URLSearchParams());
  };

  const page = offers.data;
  const pageNumber = page?.page ?? 1;
  const pageCount = page ? Math.max(1, Math.ceil(page.total / page.pageSize)) : 1;

  return (
    <Page>
      <Stack gap={3}>
        <Stack gap={0.5}>
          <Heading>Drops</Heading>
          <Text muted>Limited stock, short reservations. A purchase is confirmed only when the payment provider says so.</Text>
        </Stack>

        <Panel>
          <Stack gap={2}>
            <FieldGrid>
              <TextInput label="Search by name" type="search" name="q" value={searchText} onChange={setSearchText} />
              <MultiSelect label="Games" value={selectedGames} options={gameOptions} onChange={(ids) => update({ games: ids.join(',') })} />
              <SelectInput label="Category" value={read('category')} options={CATEGORY_OPTIONS} emptyLabel="Any category" onChange={(value) => update({ category: value })} />
              <SelectInput<DropState>
                label="State"
                value={read('state') as DropState | ''}
                options={DROP_STATE_OPTIONS}
                emptyLabel="Any state"
                onChange={(value) => update({ state: value })}
              />
              <TextInput label="Min price (USD)" type="number" name="priceMin" min={0} value={minText} onChange={setMinText} />
              <TextInput label="Max price (USD)" type="number" name="priceMax" min={0} value={maxText} onChange={setMaxText} />
              <DateTimeRangeFilter label="Opens between" value={range} onChange={(next) => update({ opensFrom: next.from, opensTo: next.to })} />
            </FieldGrid>
            <Stack direction="row" justify="flex-end">
              <Button variant="secondary" onClick={clearFilters}>Clear filters</Button>
            </Stack>
          </Stack>
        </Panel>

        {offers.isPending ? (
          <LoadingView label="Loading drops" />
        ) : offers.isError && !page ? (
          <ErrorView message={messageOf(offers.error)} onRetry={() => void offers.refetch()} />
        ) : page && page.items.length === 0 ? (
          <EmptyView title="No drops match these filters" hint="Try widening the price range or the opening time." action={<Button variant="secondary" onClick={clearFilters}>Clear filters</Button>} />
        ) : page ? (
          <Stack gap={2}>
            {offers.isError ? <ErrorView message={`Could not refresh: ${messageOf(offers.error)}`} onRetry={() => void offers.refetch()} /> : null}
            <Text muted small>
              <span aria-live="polite">{page.total} {page.total === 1 ? 'drop' : 'drops'}</span>
            </Text>
            <CardGrid>
              {page.items.map((offer) => (
                <OfferCard key={offer.id} offer={offer} skewMs={page.skewMs} onElapsed={() => void offers.refetch()} />
              ))}
            </CardGrid>
            <Stack direction="row" justify="center">
              <Pagination page={pageNumber} pageCount={pageCount} onChange={(next) => update({ page: next === 1 ? '' : String(next) })} />
            </Stack>
          </Stack>
        ) : null}
      </Stack>
    </Page>
  );
}
