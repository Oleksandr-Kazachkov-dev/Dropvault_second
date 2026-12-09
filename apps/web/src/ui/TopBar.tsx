import AppBar from '@mui/material/AppBar';
import Box from '@mui/material/Box';
import MuiButton from '@mui/material/Button';
import Toolbar from '@mui/material/Toolbar';
import Typography from '@mui/material/Typography';
import type { ReactNode } from 'react';
import { NavLink } from 'react-router-dom';

/** A navigation link that marks the current page for assistive technology. */
export function NavItem({ to, children, end = false }: { to: string; children: ReactNode; end?: boolean }) {
  return (
    <MuiButton
      component={NavLink}
      to={to}
      end={end}
      color="inherit"
      sx={{ '&.active': { color: 'primary.main', boxShadow: (theme) => `inset 0 -2px 0 ${theme.palette.primary.main}` }, borderRadius: 0 }}
    >
      {children}
    </MuiButton>
  );
}

/** The top bar: brand on the left, navigation next to it, account actions on the right. */
export function TopBar({ brand, nav, actions }: { brand: string; nav: ReactNode; actions: ReactNode }) {
  return (
    <>
      <Box
        component="a"
        href="#main"
        sx={{
          position: 'absolute',
          left: 8,
          top: -48,
          zIndex: 2000,
          bgcolor: 'primary.main',
          color: 'primary.contrastText',
          px: 2,
          py: 1.375,
          borderRadius: 1,
          '&:focus': { top: 8 },
        }}
      >
        Skip to content
      </Box>
      <AppBar position="static" component="header">
        <Toolbar sx={{ gap: 3, flexWrap: 'wrap' }}>
          <Typography variant="h3" component="span" sx={{ color: 'primary.main', letterSpacing: '0.04em' }}>
            {brand}
          </Typography>
          <Box component="nav" aria-label="Main" sx={{ display: 'flex', gap: 0.5, flexGrow: 1 }}>
            {nav}
          </Box>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>{actions}</Box>
        </Toolbar>
      </AppBar>
    </>
  );
}

/** The page's main landmark, the target of the skip link. */
export function Main({ children }: { children: ReactNode }) {
  return (
    <Box component="main" id="main" tabIndex={-1} sx={{ outline: 'none' }}>
      {children}
    </Box>
  );
}
