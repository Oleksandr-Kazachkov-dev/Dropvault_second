import Alert from '@mui/material/Alert';
import CircularProgress from '@mui/material/CircularProgress';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import type { ReactNode } from 'react';
import { Button } from './Button';

/** Shown while data is on its way. Announced to screen readers. */
export function LoadingView({ label = 'Loading' }: { label?: string }) {
  return (
    <Box role="status" aria-live="polite" sx={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 1.5, py: 8, color: 'text.secondary' }}>
      <CircularProgress size={22} color="inherit" />
      <Typography>{label}...</Typography>
    </Box>
  );
}

/** Shown when a request worked but there is nothing to list. */
export function EmptyView({ title, hint, action }: { title: string; hint?: string; action?: ReactNode }) {
  return (
    <Box sx={{ textAlign: 'center', py: 8, px: 2, border: '1px dashed', borderColor: 'divider', borderRadius: 3 }}>
      <Typography variant="h3" component="p" gutterBottom>
        {title}
      </Typography>
      {hint ? (
        <Typography color="text.secondary" sx={{ mb: action ? 2 : 0 }}>
          {hint}
        </Typography>
      ) : null}
      {action}
    </Box>
  );
}

/** Shown when a request failed. The message is already safe to display. */
export function ErrorView({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <Alert
      severity="error"
      variant="outlined"
      action={onRetry ? <Button variant="text" onClick={onRetry}>Try again</Button> : undefined}
    >
      {message}
    </Alert>
  );
}

/** An inline message inside a form or a panel. */
export function Notice({ tone, children }: { tone: 'error' | 'info' | 'success' | 'warning'; children: ReactNode }) {
  return (
    <Alert severity={tone} variant="outlined" role={tone === 'error' ? 'alert' : 'status'}>
      {children}
    </Alert>
  );
}
