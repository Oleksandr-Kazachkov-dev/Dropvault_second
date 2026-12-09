export type DropState = 'upcoming' | 'live' | 'sold_out' | 'ended';

export const DROP_STATES: readonly DropState[] = ['upcoming', 'live', 'sold_out', 'ended'];

/**
 * The state of a drop at `now`. The server decides; the UI only displays it.
 * The window is half-open: live from `opensAt` (inclusive) to `endsAt` (exclusive).
 * Sold out means nothing can be reserved right now, so it returns to live when holds expire.
 */
export function dropState(now: Date, opensAt: Date, endsAt: Date, stock: number, reserved: number, sold: number): DropState {
  if (now.getTime() >= endsAt.getTime()) return 'ended';
  if (now.getTime() < opensAt.getTime()) return 'upcoming';
  if (stock - sold - reserved <= 0) return 'sold_out';
  return 'live';
}
