import { describe, expect, it } from 'vitest';
import { dropState } from '../src/catalog/drop-state.js';

const OPENS = new Date('2026-12-10T12:00:00.000Z');
const ENDS = new Date('2026-12-10T14:00:00.000Z');
const shift = (date: Date, ms: number): Date => new Date(date.getTime() + ms);

describe('dropState', () => {
  it.each([
    ['one millisecond before opening is upcoming', shift(OPENS, -1), 10, 0, 0, 'upcoming'],
    ['exactly at opening is live', OPENS, 10, 0, 0, 'live'],
    ['one millisecond before the end is live', shift(ENDS, -1), 10, 0, 0, 'live'],
    ['exactly at the end is ended', ENDS, 10, 0, 0, 'ended'],
    ['nothing left to reserve is sold out', shift(OPENS, 60_000), 10, 4, 6, 'sold_out'],
    ['sold out returns to live when holds expire and free a unit', shift(OPENS, 60_000), 10, 3, 6, 'live'],
    ['ended wins over sold out', ENDS, 10, 0, 10, 'ended'],
    ['upcoming wins over full counters', shift(OPENS, -1), 10, 0, 10, 'upcoming'],
  ] as const)('%s', (_name, now, stock, reserved, sold, expected) => {
    expect(dropState(now, OPENS, ENDS, stock, reserved, sold)).toBe(expected);
  });
});
