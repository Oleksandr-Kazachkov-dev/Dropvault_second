import { useState, type FormEvent } from 'react';
import { ApiRequestError, messageOf } from '../../api/client';
import { useCreateDrop, useGames } from '../../api/hooks';
import { CATEGORY_LABELS, type Category, type CreateDropInput } from '../../api/types';
import { Button, DateTimeField, FieldGrid, Modal, Notice, Segmented, SelectInput, Stack, TextInput, type Option } from '../../ui';

/** The limits the server enforces (apps/api/src/admin/dto.ts). The form repeats them only to answer before the round trip. */
const LIMITS = { nameMin: 3, nameMax: 80, maxPriceCents: 1_000_000, maxPooled: 100_000, maxNumbered: 10_000, maxPerPlayer: 100 };

type Field = 'game' | 'name' | 'category' | 'price' | 'quantity' | 'opensAt' | 'endsAt' | 'limit';
type Errors = Partial<Record<Field, string>>;

interface Values {
  gameId: string;
  name: string;
  category: Category | '';
  price: string;
  stockType: 'pooled' | 'numbered';
  quantity: string;
  opensAt: string;
  endsAt: string;
  limit: string;
}

const EMPTY: Values = { gameId: '', name: '', category: '', price: '', stockType: 'pooled', quantity: '', opensAt: '', endsAt: '', limit: '' };

const CATEGORY_OPTIONS: Array<Option<Category>> = (Object.keys(CATEGORY_LABELS) as Category[]).map((value) => ({ value, label: CATEGORY_LABELS[value] }));

/** The names the server uses in its validation messages, mapped to this form's fields. */
const SERVER_FIELDS: Record<string, Field> = {
  gameId: 'game',
  name: 'name',
  category: 'category',
  priceCents: 'price',
  quantity: 'quantity',
  opensAt: 'opensAt',
  endsAt: 'endsAt',
  perPlayerLimit: 'limit',
};

const isWhole = (text: string): boolean => /^\d+$/.test(text.trim());
const toCents = (text: string): number => Math.round(Number(text) * 100);

function validate(values: Values): Errors {
  const errors: Errors = {};
  if (values.gameId === '') errors.game = 'Choose a game.';
  const name = values.name.trim();
  if (name.length < LIMITS.nameMin || name.length > LIMITS.nameMax) errors.name = `Enter ${LIMITS.nameMin} to ${LIMITS.nameMax} characters.`;
  if (values.category === '') errors.category = 'Choose a category.';
  if (!/^\d+(\.\d{1,2})?$/.test(values.price.trim()) || toCents(values.price) < 1 || toCents(values.price) > LIMITS.maxPriceCents) {
    errors.price = `Enter a price in dollars from 0.01 to ${(LIMITS.maxPriceCents / 100).toFixed(2)}, with at most two decimals.`;
  }
  const maxQuantity = values.stockType === 'numbered' ? LIMITS.maxNumbered : LIMITS.maxPooled;
  if (!isWhole(values.quantity) || Number(values.quantity) < 1 || Number(values.quantity) > maxQuantity) errors.quantity = `Enter a whole number from 1 to ${maxQuantity}.`;
  if (values.opensAt === '') errors.opensAt = 'Pick the opening date and time.';
  if (values.endsAt === '') errors.endsAt = 'Pick the end date and time.';
  else if (values.opensAt !== '' && Date.parse(values.endsAt) <= Date.parse(values.opensAt)) errors.endsAt = 'The end must be later than the opening.';
  if (!isWhole(values.limit) || Number(values.limit) < 1 || Number(values.limit) > LIMITS.maxPerPlayer) errors.limit = `Enter a whole number from 1 to ${LIMITS.maxPerPlayer}.`;
  return errors;
}

/** Splits the server's `a ...; b ...` validation message and hands each part to the field it names. */
function fromServer(message: string): { fields: Errors; general: string[] } {
  const fields: Errors = {};
  const general: string[] = [];
  for (const part of message.split('; ')) {
    const field = SERVER_FIELDS[part.split(' ')[0] ?? ''];
    if (field) fields[field] = fields[field] ? `${fields[field]} ${part}.` : `${part}.`;
    else general.push(part);
  }
  return { fields, general };
}

function CreateDropForm({ onCreated, onClose }: { onCreated: (name: string) => void; onClose: () => void }) {
  const games = useGames();
  const create = useCreateDrop();
  const [values, setValues] = useState<Values>(EMPTY);
  const [submitted, setSubmitted] = useState(false);

  const set = <K extends keyof Values>(key: K, value: Values[K]): void => {
    setValues((current) => ({ ...current, [key]: value }));
    if (create.isError) create.reset();
  };

  const local = validate(values);
  const server = create.error instanceof ApiRequestError && create.error.code === 'VALIDATION_ERROR' ? fromServer(create.error.message) : undefined;
  const shown = (field: Field): string | undefined => (submitted ? local[field] : undefined) ?? server?.fields[field];
  const generalError = create.isError ? (server ? server.general.join('; ') : messageOf(create.error)) : '';

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    setSubmitted(true);
    if (Object.keys(local).length > 0 || create.isPending) return;
    const input: CreateDropInput = {
      gameId: values.gameId,
      name: values.name.trim(),
      category: values.category as Category,
      priceCents: toCents(values.price),
      stockType: values.stockType,
      quantity: Number(values.quantity),
      opensAt: values.opensAt,
      endsAt: values.endsAt,
      perPlayerLimit: Number(values.limit),
    };
    create.mutate(input, {
      onSuccess: (created) => {
        onCreated(created.name);
        onClose();
      },
    });
  };

  const gameOptions: Array<Option<string>> = (games.data ?? []).map((game) => ({ value: game.id, label: game.name }));

  return (
    <form onSubmit={submit} noValidate>
      <Stack gap={2}>
        <FieldGrid>
          <SelectInput label="Game" value={values.gameId} options={gameOptions} emptyLabel="Choose a game" onChange={(value) => set('gameId', value)} error={shown('game')} />
          <SelectInput<Category> label="Category" value={values.category} options={CATEGORY_OPTIONS} emptyLabel="Choose a category" onChange={(value) => set('category', value)} error={shown('category')} />
        </FieldGrid>
        <TextInput label="Name" name="name" value={values.name} onChange={(value) => set('name', value)} error={shown('name')} />
        <FieldGrid>
          <TextInput label="Price (USD)" name="price" type="number" min={0} value={values.price} onChange={(value) => set('price', value)} error={shown('price')} helperText="For example 4.99" />
          <TextInput label="Limit per player" name="limit" type="number" min={1} value={values.limit} onChange={(value) => set('limit', value)} error={shown('limit')} />
        </FieldGrid>
        <Segmented
          label="Stock type"
          value={values.stockType}
          options={[{ value: 'pooled', label: 'Pooled stock' }, { value: 'numbered', label: 'Numbered stock' }]}
          onChange={(value) => set('stockType', value)}
        />
        <TextInput
          label="Quantity"
          name="quantity"
          type="number"
          min={1}
          value={values.quantity}
          onChange={(value) => set('quantity', value)}
          error={shown('quantity')}
          helperText={values.stockType === 'numbered' ? 'One serial number per unit, 1 up.' : 'Units in the shared pool.'}
        />
        <FieldGrid>
          <DateTimeField label="Opens at" onChange={(iso) => set('opensAt', iso)} error={shown('opensAt')} />
          <DateTimeField label="Ends at" onChange={(iso) => set('endsAt', iso)} error={shown('endsAt')} />
        </FieldGrid>
        {generalError ? <Notice tone="error">{generalError}</Notice> : null}
        <Stack direction="row">
          <Button type="submit" busy={create.isPending}>
            Create drop
          </Button>
        </Stack>
      </Stack>
    </form>
  );
}

/** The create-drop form in a dialog. The form remounts on every open, so it always starts empty. */
export function CreateDropDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (name: string) => void }) {
  return (
    <Modal open={open} title="Create drop" onClose={onClose} width="sm">
      <CreateDropForm onCreated={onCreated} onClose={onClose} />
    </Modal>
  );
}
