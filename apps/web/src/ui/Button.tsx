import MuiButton from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import type { ReactNode } from 'react';
import { Link as RouterLink } from 'react-router-dom';

export interface ButtonProps {
  children: ReactNode;
  variant?: 'primary' | 'secondary' | 'text';
  /** A request is pending: the button is disabled so a double click cannot submit twice. */
  busy?: boolean;
  disabled?: boolean;
  type?: 'button' | 'submit';
  onClick?: () => void;
  /** Renders a router link instead of a button. */
  to?: string;
  fullWidth?: boolean;
  'aria-label'?: string;
}

const VARIANTS = { primary: 'contained', secondary: 'outlined', text: 'text' } as const;

/** The app's button. Pages never touch the base library directly. */
export function Button({ children, variant = 'primary', busy = false, disabled = false, type = 'button', onClick, to, fullWidth, ...rest }: ButtonProps) {
  const common = {
    variant: VARIANTS[variant],
    color: variant === 'primary' ? ('primary' as const) : ('inherit' as const),
    disabled: disabled || busy,
    fullWidth,
    'aria-busy': busy || undefined,
    'aria-label': rest['aria-label'],
    startIcon: busy ? <CircularProgress size={16} color="inherit" /> : undefined,
  };
  if (to !== undefined) {
    return (
      <MuiButton {...common} component={RouterLink} to={to}>
        {children}
      </MuiButton>
    );
  }
  return (
    <MuiButton {...common} type={type} onClick={onClick}>
      {children}
    </MuiButton>
  );
}
