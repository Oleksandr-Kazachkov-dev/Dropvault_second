import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Button } from './Button';

export interface SerialCell {
  serial: number;
  state: 'free' | 'reserved' | 'sold';
  /** The signed-in player holds this serial in a live reservation. */
  mine: boolean;
}

export interface SerialPickerProps {
  /** The serials of the current window, ascending. */
  cells: SerialCell[];
  selected: number[];
  /** The most serials the player may select at once. */
  max: number;
  onToggle: (serial: number) => void;
  /** The previous (-1) or next (+1) window of serials. */
  onPage: (direction: -1 | 1) => void;
  hasPrev: boolean;
  hasNext: boolean;
  /** For example "Serials 1-500 of 2000". */
  rangeLabel: string;
  disabled?: boolean;
}

type Look = 'free' | 'selected' | 'mine' | 'others' | 'sold';

const COLUMNS = 20;
const LABELS: Record<Look, string> = {
  free: 'free',
  selected: 'free, selected',
  mine: 'reserved by you',
  others: 'reserved by someone else',
  sold: 'sold',
};
const LEGEND: Array<{ look: Look; text: string }> = [
  { look: 'free', text: 'Free' },
  { look: 'selected', text: 'Selected' },
  { look: 'mine', text: 'Reserved by me' },
  { look: 'others', text: 'Reserved by others' },
  { look: 'sold', text: 'Sold' },
];

function lookOf(cell: SerialCell, selected: boolean): Look {
  if (cell.state === 'sold') return 'sold';
  if (cell.state === 'reserved') return cell.mine ? 'mine' : 'others';
  return selected ? 'selected' : 'free';
}

/** Each state differs in fill, border style and a text marker, never in colour alone. */
const LOOKS: Record<Look, Record<string, unknown>> = {
  free: { border: '1px solid #5b6678', color: 'text.primary', bgcolor: '#0f131a' },
  selected: { border: '1px solid #f2b94b', color: '#17120a', bgcolor: '#f2b94b', fontWeight: 700 },
  mine: { border: '2px solid #6ea8ff', color: '#6ea8ff', bgcolor: '#0f131a', fontWeight: 700 },
  others: { border: '1px dashed #6b7380', color: '#9aa3b2', bgcolor: '#151a23' },
  sold: { border: '1px solid #262d3a', color: '#8b93a1', bgcolor: '#151a23', textDecoration: 'line-through' },
};

function Swatch({ look }: { look: Look }) {
  return <Box aria-hidden sx={{ width: 20, height: 20, borderRadius: 0.75, flexShrink: 0, ...LOOKS[look] }} />;
}

/**
 * A grid of serial numbers, fully operable from the keyboard. Arrow keys move, Home and End jump to the first and
 * last serial of the window, Space or Enter toggles, PageUp and PageDown change the window. Cells that cannot be
 * chosen stay focusable (aria-disabled) so a screen reader still announces why.
 */
export function SerialPicker({ cells, selected, max, onToggle, onPage, hasPrev, hasNext, rangeLabel, disabled = false }: SerialPickerProps) {
  const gridRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<number | null>(null);
  const refocus = useRef(false);
  const firstSerial = cells[0]?.serial;

  const activeIndex = Math.max(0, cells.findIndex((cell) => cell.serial === active));

  const focusIndex = (index: number): void => {
    const target = cells[index];
    if (!target) return;
    setActive(target.serial);
    gridRef.current?.querySelector<HTMLElement>(`[data-serial="${target.serial}"]`)?.focus();
  };

  // After PageUp or PageDown the new window arrives later; put the focus on its first cell when it does.
  useEffect(() => {
    if (refocus.current && firstSerial !== undefined) {
      refocus.current = false;
      gridRef.current?.querySelector<HTMLElement>(`[data-serial="${firstSerial}"]`)?.focus();
      setActive(firstSerial);
    }
  }, [firstSerial]);

  const page = (direction: -1 | 1): void => {
    refocus.current = true;
    onPage(direction);
  };

  const choosable = (cell: SerialCell): boolean => {
    if (disabled || cell.state !== 'free') return false;
    return selected.includes(cell.serial) || selected.length < max;
  };

  const onKeyDown = (event: KeyboardEvent, index: number): void => {
    const moves: Record<string, number> = { ArrowRight: index + 1, ArrowLeft: index - 1, ArrowDown: index + COLUMNS, ArrowUp: index - COLUMNS, Home: 0, End: cells.length - 1 };
    const target = moves[event.key];
    if (target !== undefined) {
      event.preventDefault();
      if (target >= 0 && target < cells.length) focusIndex(target);
      return;
    }
    if (event.key === 'PageDown' && hasNext) {
      event.preventDefault();
      page(1);
    } else if (event.key === 'PageUp' && hasPrev) {
      event.preventDefault();
      page(-1);
    } else if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      const cell = cells[index];
      if (cell && choosable(cell)) onToggle(cell.serial);
    }
  };

  const rows: SerialCell[][] = [];
  for (let i = 0; i < cells.length; i += COLUMNS) rows.push(cells.slice(i, i + COLUMNS));

  return (
    <Box>
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, flexWrap: 'wrap', mb: 1 }}>
        <Typography variant="body2" color="text.secondary" aria-live="polite">
          {rangeLabel}. Selected {selected.length} of {max}.
        </Typography>
        <Box sx={{ display: 'flex', gap: 1 }}>
          <Button variant="secondary" disabled={!hasPrev} onClick={() => page(-1)} aria-label="Previous serial window">Previous</Button>
          <Button variant="secondary" disabled={!hasNext} onClick={() => page(1)} aria-label="Next serial window">Next</Button>
        </Box>
      </Box>

      <Box sx={{ overflowX: 'auto', pb: 1 }}>
        <Box ref={gridRef} role="grid" aria-label="Serial numbers" aria-multiselectable="true" sx={{ display: 'inline-flex', flexDirection: 'column', gap: 0.5 }}>
          {rows.map((row, r) => (
            <Box key={row[0]?.serial ?? r} role="row" sx={{ display: 'flex', gap: 0.5 }}>
              {row.map((cell, c) => {
                const index = r * COLUMNS + c;
                const isSelected = selected.includes(cell.serial);
                const look = lookOf(cell, isSelected);
                const can = choosable(cell);
                return (
                  <Box
                    key={cell.serial}
                    component="button"
                    type="button"
                    role="gridcell"
                    data-serial={cell.serial}
                    aria-label={`Serial ${cell.serial}, ${LABELS[look]}`}
                    aria-selected={isSelected}
                    aria-disabled={!can && look !== 'mine' ? true : undefined}
                    tabIndex={index === activeIndex ? 0 : -1}
                    onFocus={() => setActive(cell.serial)}
                    onClick={() => can && onToggle(cell.serial)}
                    onKeyDown={(event: KeyboardEvent) => onKeyDown(event, index)}
                    sx={{
                      width: 44,
                      height: 44,
                      borderRadius: 1,
                      font: 'inherit',
                      fontSize: '0.8rem',
                      fontVariantNumeric: 'tabular-nums',
                      cursor: can ? 'pointer' : 'default',
                      p: 0,
                      ...LOOKS[look],
                      '&:focus-visible': { outline: '2px solid #e9ecf2', outlineOffset: 2 },
                    }}
                  >
                    {cell.serial}
                  </Box>
                );
              })}
            </Box>
          ))}
        </Box>
      </Box>

      <Box component="ul" aria-label="Legend" sx={{ display: 'flex', flexWrap: 'wrap', gap: 2, listStyle: 'none', p: 0, m: 0, mt: 1.5 }}>
        {LEGEND.map((entry) => (
          <Box component="li" key={entry.look} sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
            <Swatch look={entry.look} />
            <Typography variant="body2" color="text.secondary">{entry.text}</Typography>
          </Box>
        ))}
      </Box>
    </Box>
  );
}
