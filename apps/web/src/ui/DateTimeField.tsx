import { AdapterDayjs } from '@mui/x-date-pickers/AdapterDayjs';
import { DateTimePicker } from '@mui/x-date-pickers/DateTimePicker';
import { LocalizationProvider } from '@mui/x-date-pickers/LocalizationProvider';
import dayjs, { type Dayjs } from 'dayjs';
import { useState } from 'react';

/**
 * One date and time in a single field, in the browser's time zone. It reports an ISO instant (UTC, with a zone) when
 * the field holds a complete valid value and an empty string otherwise. The picker keeps a half-typed value itself,
 * so the field is initialised from `initialIso` once and is not driven from outside afterwards.
 */
export function DateTimeField({ label, onChange, initialIso, error, helperText }: {
  label: string;
  onChange: (iso: string) => void;
  initialIso?: string;
  error?: string;
  helperText?: string;
}) {
  const [value, setValue] = useState<Dayjs | null>(initialIso ? dayjs(initialIso) : null);
  return (
    <LocalizationProvider dateAdapter={AdapterDayjs}>
      <DateTimePicker
        label={label}
        value={value}
        ampm={false}
        onChange={(next: Dayjs | null) => {
          setValue(next);
          onChange(next !== null && next.isValid() ? next.toISOString() : '');
        }}
        slotProps={{ textField: { fullWidth: true, error: error !== undefined, helperText: error ?? helperText } }}
      />
    </LocalizationProvider>
  );
}
