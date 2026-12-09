const FORMAT = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** A server instant in the browser's time zone, for example `9 Dec 2026, 14:30`. */
export function formatInstant(iso: string): string {
  return FORMAT.format(new Date(iso));
}
