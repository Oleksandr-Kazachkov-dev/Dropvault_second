import Chip from '@mui/material/Chip';
import { dropStateColors } from './theme';

export type DropState = keyof typeof dropStateColors;

const LABELS: Record<DropState, string> = { upcoming: 'Upcoming', live: 'Live', sold_out: 'Sold out', ended: 'Ended' };

export const DROP_STATE_OPTIONS: Array<{ value: DropState; label: string }> = (Object.keys(LABELS) as DropState[]).map((value) => ({ value, label: LABELS[value] }));

/** The state comes from the server; this only displays it. The label always carries the meaning, color is a second cue. */
export function StateBadge({ state }: { state: DropState }) {
  const color = dropStateColors[state];
  return <Chip size="small" label={LABELS[state]} variant="outlined" sx={{ color, borderColor: color }} />;
}
