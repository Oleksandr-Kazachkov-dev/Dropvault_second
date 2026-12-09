import { useEffect, useRef, useState, type FormEvent } from 'react';
import { messageOf } from '../api/client';
import { useReserve, useUnits } from '../api/hooks';
import type { OfferDetail, ReserveInput } from '../api/types';
import { Button, ErrorView, Heading, LoadingView, Notice, Panel, Segmented, SerialPicker, Stack, Text, TextInput } from '../ui';

/** The most units one reservation can hold (decision 3 in DECISIONS.md). The server enforces the same cap. */
const MAX_QUANTITY = 10;
/** The server hands out serials in windows of at most 500. */
const SERIAL_WINDOW = 500;

type Mode = 'pick' | 'any';

const NOT_LIVE: Record<string, string> = {
  upcoming: 'Reserving opens when the drop goes live.',
  sold_out: 'Nothing is available to reserve right now.',
  ended: 'This drop has ended.',
};

/**
 * Reserve units of one offer: a quantity for pooled stock, or for numbered stock either exact serials or "any available".
 * The server is the authority on the opening time, stock and limits; the caps here only keep the form honest.
 * `owned` is how many units of this drop the player already holds or has bought for themselves.
 */
export function ReserveForm({ offer, owned }: { offer: OfferDetail; owned: number }) {
  const reserve = useReserve(offer.id);
  const numbered = offer.stockType === 'numbered';
  const [mode, setMode] = useState<Mode>('pick');
  const [quantity, setQuantity] = useState('1');
  const [selected, setSelected] = useState<number[]>([]);
  const [recipient, setRecipient] = useState('');
  const [from, setFrom] = useState(1);
  // The pending state reaches React a tick late; a fast second click must still not send a second request.
  const sending = useRef(false);

  const live = offer.state === 'live';
  const picking = numbered && mode === 'pick';
  const to = Math.min(offer.stock, from + SERIAL_WINDOW - 1);
  const units = useUnits(offer.id, from, to, picking);

  // A gift counts toward the recipient's limit, not the buyer's, so the buyer's own holdings do not cap it.
  const gifting = recipient.trim() !== '';
  const room = gifting ? offer.perPlayerLimit : Math.max(0, offer.perPlayerLimit - owned);
  const cap = Math.min(MAX_QUANTITY, room, offer.available);
  const chosen = selected.slice(0, cap);

  // Serials that someone else took since the last look are no longer selectable; drop them from the selection.
  useEffect(() => {
    if (!units.data) return;
    const taken = new Set(units.data.units.filter((unit) => unit.state !== 'free').map((unit) => unit.serial));
    setSelected((current) => (current.some((serial) => taken.has(serial)) ? current.filter((serial) => !taken.has(serial)) : current));
  }, [units.data]);

  const amount = Number(quantity);
  const amountValid = Number.isInteger(amount) && amount >= 1 && amount <= cap;
  const ready = picking ? chosen.length >= 1 : amountValid;
  const canSubmit = live && ready && cap > 0;

  const edited = (): void => {
    if (reserve.isError) reserve.reset();
  };

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (!canSubmit || sending.current) return;
    sending.current = true;
    const input: ReserveInput = picking ? { serials: chosen } : { quantity: amount };
    if (gifting) input.recipient = recipient.trim();
    reserve.mutate(input, {
      onSuccess: () => {
        setSelected([]);
        setQuantity('1');
        setRecipient('');
      },
      onSettled: () => {
        sending.current = false;
      },
    });
  };

  const toggle = (serial: number): void => {
    edited();
    setSelected(chosen.includes(serial) ? chosen.filter((value) => value !== serial) : chosen.length < cap ? [...chosen, serial] : chosen);
  };

  const quantityHelp = cap > 0 ? `Between 1 and ${cap}.` : undefined;

  return (
    <Panel>
      <form onSubmit={submit} noValidate>
        <Stack gap={2}>
          <Heading level={2}>Reserve</Heading>
          {!live ? <Notice tone="info">{NOT_LIVE[offer.state]}</Notice> : null}
          {live && cap === 0 ? <Notice tone="warning">You already hold or own the limit of {offer.perPlayerLimit} for this drop. A gift to another player still counts toward their own limit.</Notice> : null}

          {numbered ? (
            <Segmented
              label="How to choose serials"
              value={mode}
              options={[{ value: 'pick', label: 'Pick serials' }, { value: 'any', label: 'Any available' }]}
              onChange={(next) => {
                edited();
                setMode(next);
              }}
              disabled={!live}
            />
          ) : null}

          {picking ? (
            units.isPending ? (
              <LoadingView label="Loading serials" />
            ) : units.isError ? (
              <ErrorView message={messageOf(units.error)} onRetry={() => void units.refetch()} />
            ) : (
              <SerialPicker
                cells={units.data.units}
                selected={chosen}
                max={cap}
                onToggle={toggle}
                onPage={(direction) => setFrom((current) => Math.max(1, current + direction * SERIAL_WINDOW))}
                hasPrev={from > 1}
                hasNext={to < offer.stock}
                rangeLabel={`Serials ${units.data.from}-${units.data.to} of ${offer.stock}`}
                disabled={!live}
              />
            )
          ) : (
            <TextInput
              label="Quantity"
              type="number"
              name="quantity"
              min={1}
              value={quantity}
              onChange={(value) => {
                edited();
                setQuantity(value);
              }}
              error={live && cap > 0 && !amountValid ? `Enter a whole number from 1 to ${cap}.` : undefined}
              helperText={quantityHelp}
            />
          )}

          <TextInput
            label="Gift to player (username, optional)"
            name="recipient"
            value={recipient}
            onChange={(value) => {
              edited();
              setRecipient(value);
            }}
            helperText="Leave empty to keep the units. The recipient gets a one-time link to claim them."
          />

          {reserve.isError ? <Notice tone="error">{messageOf(reserve.error)}</Notice> : null}

          <Stack direction="row" align="center" gap={2} wrap>
            <Button type="submit" busy={reserve.isPending} disabled={!canSubmit}>
              Reserve
            </Button>
            {picking && live ? <Text small muted>{chosen.length === 0 ? 'Select at least one serial.' : `${chosen.length} selected.`}</Text> : null}
          </Stack>
        </Stack>
      </form>
    </Panel>
  );
}
