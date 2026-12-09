import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Popover from '@mui/material/Popover';
import Typography from '@mui/material/Typography';
import { alpha } from '@mui/material/styles';
import { AdapterDayjs } from '@mui/x-date-pickers/AdapterDayjs';
import { DateCalendar } from '@mui/x-date-pickers/DateCalendar';
import { DigitalClock } from '@mui/x-date-pickers/DigitalClock';
import { LocalizationProvider } from '@mui/x-date-pickers/LocalizationProvider';
import { PickerDay, type PickerDayProps } from '@mui/x-date-pickers/PickerDay';
import dayjs, { type Dayjs } from 'dayjs';
import { createContext, useContext, useId, useState } from 'react';
import { Button } from './Button';
import { CONTROL_LINE } from './theme';

/** The chosen range as ISO instants. Either side may be missing. */
export interface DateTimeRange {
  from?: string;
  to?: string;
}

interface Draft {
  start: Dayjs | null;
  end: Dayjs | null;
  /** null means the start of the first day / the end of the last day. */
  fromTime: Dayjs | null;
  toTime: Dayjs | null;
}

const DISPLAY = 'D MMM YYYY HH:mm';

/** The days of the range, read by the day cell without recreating the cell type (which would drop keyboard focus). */
const RangeContext = createContext<{ start: Dayjs | null; end: Dayjs | null }>({ start: null, end: null });

/** A calendar day that paints the start, the end and everything between. */
function RangeDay(props: PickerDayProps) {
  const { start, end } = useContext(RangeContext);
  const day = props.day as Dayjs;
  const isEdge = (start !== null && day.isSame(start, 'day')) || (end !== null && day.isSame(end, 'day'));
  const isInside = start !== null && end !== null && day.isAfter(start, 'day') && day.isBefore(end, 'day');
  return (
    <PickerDay
      {...props}
      selected={isEdge}
      sx={(theme) => ({
        ...(isInside ? { backgroundColor: alpha(theme.palette.primary.main, 0.22), borderRadius: 0 } : {}),
        // Both ends look the same whether or not they have focus; the keyboard focus ring stays visible.
        '&.Mui-selected, &.Mui-selected:hover, &.Mui-selected:focus': { backgroundColor: theme.palette.primary.main, color: theme.palette.primary.contrastText },
        '&.Mui-focusVisible': { outline: `2px solid ${theme.palette.text.primary}`, outlineOffset: 2 },
      })}
    />
  );
}

function draftFrom(value: DateTimeRange): Draft {
  const from = value.from ? dayjs(value.from) : null;
  const to = value.to ? dayjs(value.to) : null;
  return {
    start: from,
    end: to,
    fromTime: from && !from.isSame(from.startOf('day')) ? from : null,
    toTime: to && !to.isSame(to.endOf('day')) ? to : null,
  };
}

function withTime(day: Dayjs, time: Dayjs | null, edge: 'start' | 'end'): Dayjs {
  if (time) return day.hour(time.hour()).minute(time.minute()).second(0).millisecond(0);
  return edge === 'start' ? day.startOf('day') : day.endOf('day');
}

function instants(draft: Draft): { from: Dayjs; to: Dayjs } | null {
  if (!draft.start) return null;
  return { from: withTime(draft.start, draft.fromTime, 'start'), to: withTime(draft.end ?? draft.start, draft.toTime, 'end') };
}

export function formatRange(value: DateTimeRange): string {
  if (!value.from && !value.to) return 'Any time';
  const from = value.from ? dayjs(value.from).format(DISPLAY) : 'Any time';
  const to = value.to ? dayjs(value.to).format(DISPLAY) : 'Any time';
  return `${from} \u2192 ${to}`;
}

/** One time list. The list's accessible name is a locale string in the picker library, so each column sets its own: "From time" and "To time" must not both read "Select time". */
function TimeColumn({ label, value, onChange }: { label: string; value: Dayjs | null; onChange: (value: Dayjs | null) => void }) {
  return (
    <LocalizationProvider localeText={{ timePickerToolbarTitle: label }}>
      <Box sx={{ display: 'flex', flexDirection: 'column', minWidth: 96, borderLeft: 1, borderColor: 'divider' }}>
        <Typography variant="subtitle2" sx={{ px: 2, pt: 1.5, pb: 1 }} color="text.secondary">
          {label}
        </Typography>
        <DigitalClock value={value} onChange={onChange} timeStep={30} ampm={false} sx={{ maxHeight: 280 }} />
      </Box>
    </LocalizationProvider>
  );
}

/**
 * One control for a date-time range: a popover with a single calendar for both days
 * and the from and to times beside it, so no separate time inputs sit next to a date picker.
 * Click a day to start, click a later day to end, click an earlier day to start over.
 */
export function DateTimeRangeFilter({ label, value, onChange }: { label: string; value: DateTimeRange; onChange: (value: DateTimeRange) => void }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [draft, setDraft] = useState<Draft>(() => draftFrom(value));
  const labelId = useId();

  const range = instants(draft);
  const invalid = range !== null && range.to.isBefore(range.from);

  const open = (element: HTMLElement): void => {
    setDraft(draftFrom(value));
    setAnchor(element);
  };
  const pickDay = (day: Dayjs | null): void => {
    if (!day) return;
    setDraft((current) => {
      if (!current.start || current.end) return { ...current, start: day, end: null };
      if (day.isBefore(current.start, 'day')) return { ...current, start: day };
      return { ...current, end: day };
    });
  };
  const apply = (): void => {
    if (!range || invalid) return;
    onChange({ from: range.from.toISOString(), to: range.to.toISOString() });
    setAnchor(null);
  };
  const clear = (): void => {
    onChange({});
    setAnchor(null);
  };

  return (
    <LocalizationProvider dateAdapter={AdapterDayjs}>
      <Box>
        <ButtonBase
          onClick={(event) => open(event.currentTarget)}
          aria-haspopup="dialog"
          aria-expanded={anchor !== null}
          aria-labelledby={labelId}
          sx={{
            width: '100%',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'flex-start',
            px: 1.75,
            py: 0.75,
            borderRadius: 1,
            border: 1,
            borderColor: CONTROL_LINE,
            bgcolor: '#0f131a',
            textAlign: 'left',
            '&:hover': { borderColor: 'text.secondary' },
          }}
        >
          <Typography id={labelId} variant="caption" color="text.secondary" component="span">
            {label}
          </Typography>
          <Typography component="span" sx={{ fontVariantNumeric: 'tabular-nums', lineHeight: 1.6 }}>
            {formatRange(value)}
          </Typography>
        </ButtonBase>

        <Popover
          open={anchor !== null}
          anchorEl={anchor}
          onClose={() => setAnchor(null)}
          anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
          slotProps={{ paper: { role: 'dialog', 'aria-label': label } }}
        >
          <RangeContext.Provider value={{ start: draft.start, end: draft.end }}>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start' }}>
              <DateCalendar value={null} onChange={pickDay} slots={{ day: RangeDay }} referenceDate={draft.start ?? undefined} />
              <TimeColumn label="From time" value={draft.fromTime} onChange={(time) => setDraft((current) => ({ ...current, fromTime: time }))} />
              <TimeColumn label="To time" value={draft.toTime} onChange={(time) => setDraft((current) => ({ ...current, toTime: time }))} />
            </Box>
          </RangeContext.Provider>
          <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 2, px: 2, py: 1.5, borderTop: 1, borderColor: 'divider' }}>
            <Typography variant="body2" color={invalid ? 'error' : 'text.secondary'} aria-live="polite" sx={{ fontVariantNumeric: 'tabular-nums' }}>
              {invalid
                ? 'The end is before the start'
                : range
                  ? formatRange({ from: range.from.toISOString(), to: range.to.toISOString() })
                  : 'Pick a first day, then a last day'}
            </Typography>
            <Box sx={{ display: 'flex', gap: 1 }}>
              <Button variant="text" onClick={clear}>Clear</Button>
              <Button onClick={apply} disabled={!range || invalid}>Apply</Button>
            </Box>
          </Box>
        </Popover>
      </Box>
    </LocalizationProvider>
  );
}
