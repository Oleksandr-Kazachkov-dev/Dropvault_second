import Autocomplete from '@mui/material/Autocomplete';
import MenuItem from '@mui/material/MenuItem';
import MuiPagination from '@mui/material/Pagination';
import TextField from '@mui/material/TextField';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import type { ChangeEvent } from 'react';

export interface Option<T extends string> {
  value: T;
  label: string;
}

export interface TextInputProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: 'text' | 'password' | 'number' | 'search';
  error?: string;
  helperText?: string;
  autoComplete?: string;
  autoFocus?: boolean;
  required?: boolean;
  fullWidth?: boolean;
  /** For number fields: the smallest value the field accepts. */
  min?: number;
  /** Used by tests and the browser checks to find the field. */
  name?: string;
}

/** A labeled single-line field. Every field has a visible label. */
export function TextInput({ label, value, onChange, type = 'text', error, helperText, autoComplete, autoFocus, required, fullWidth = true, min, name }: TextInputProps) {
  return (
    <TextField
      label={label}
      value={value}
      type={type}
      name={name}
      onChange={(event: ChangeEvent<HTMLInputElement>) => onChange(event.target.value)}
      error={error !== undefined}
      helperText={error ?? helperText}
      autoComplete={autoComplete}
      autoFocus={autoFocus}
      required={required}
      fullWidth={fullWidth}
      slotProps={{ htmlInput: { min } }}
    />
  );
}

/** Exactly one of a few options, all visible. Always has a value; clicking the selected one keeps it. */
export function Segmented<T extends string>({ label, value, options, onChange, disabled = false }: {
  label: string;
  value: T;
  options: Array<Option<T>>;
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  return (
    <ToggleButtonGroup exclusive aria-label={label} value={value} disabled={disabled} onChange={(_event, next: T | null) => next !== null && onChange(next)}>
      {options.map((option) => (
        <ToggleButton key={option.value} value={option.value} sx={{ minHeight: 44, px: 2, textTransform: 'none' }}>
          {option.label}
        </ToggleButton>
      ))}
    </ToggleButtonGroup>
  );
}

/** A single choice from a short list. `emptyLabel` is the "no filter" entry. */
export function SelectInput<T extends string>({ label, value, options, onChange, emptyLabel, error }: {
  label: string;
  value: T | '';
  options: Array<Option<T>>;
  onChange: (value: T | '') => void;
  emptyLabel: string;
  error?: string;
}) {
  return (
    <TextField select label={label} value={value} onChange={(event) => onChange(event.target.value as T | '')} error={error !== undefined} helperText={error} fullWidth>
      <MenuItem value="">{emptyLabel}</MenuItem>
      {options.map((option) => (
        <MenuItem key={option.value} value={option.value}>
          {option.label}
        </MenuItem>
      ))}
    </TextField>
  );
}

/** Several choices from a list, searchable. Values are option ids. */
export function MultiSelect({ label, value, options, onChange }: {
  label: string;
  value: string[];
  options: Array<Option<string>>;
  onChange: (value: string[]) => void;
}) {
  const selected = options.filter((option) => value.includes(option.value));
  return (
    <Autocomplete
      multiple
      size="small"
      options={options}
      value={selected}
      getOptionLabel={(option) => option.label}
      isOptionEqualToValue={(option, chosen) => option.value === chosen.value}
      onChange={(_event, next) => onChange(next.map((option) => option.value))}
      renderInput={(params) => <TextField {...params} label={label} />}
      fullWidth
      disableCloseOnSelect
    />
  );
}

/** Page picker. Pages count from 1, as the API does. */
export function Pagination({ page, pageCount, onChange }: { page: number; pageCount: number; onChange: (page: number) => void }) {
  if (pageCount <= 1) return null;
  return <MuiPagination count={pageCount} page={page} onChange={(_event, next) => onChange(next)} color="primary" shape="rounded" />;
}
