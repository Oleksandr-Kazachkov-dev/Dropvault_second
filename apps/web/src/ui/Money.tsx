const FORMAT = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

/** Prices travel as integer cents; they are formatted for display only. */
export function formatMoney(cents: number): string {
  return FORMAT.format(cents / 100);
}

export function Money({ cents }: { cents: number }) {
  return <span style={{ fontVariantNumeric: 'tabular-nums' }}>{formatMoney(cents)}</span>;
}
