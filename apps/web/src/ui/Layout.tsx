import Box from '@mui/material/Box';
import Card from '@mui/material/Card';
import Container from '@mui/material/Container';
import MuiStack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import type { ReactNode } from 'react';

/** A centered page column. */
export function Page({ children, width = 'lg' }: { children: ReactNode; width?: 'sm' | 'md' | 'lg' }) {
  return (
    <Container maxWidth={width} sx={{ py: 4 }}>
      {children}
    </Container>
  );
}

export function Stack({ children, direction = 'column', gap = 2, wrap = false, align, justify }: {
  children: ReactNode;
  direction?: 'row' | 'column';
  gap?: number;
  wrap?: boolean;
  align?: 'center' | 'flex-start' | 'flex-end' | 'stretch';
  justify?: 'space-between' | 'flex-start' | 'flex-end' | 'center';
}) {
  return (
    <MuiStack direction={direction} spacing={0} useFlexGap sx={{ gap, flexWrap: wrap ? 'wrap' : 'nowrap', alignItems: align, justifyContent: justify }}>
      {children}
    </MuiStack>
  );
}

/** A responsive grid of equal cards. */
export function CardGrid({ children }: { children: ReactNode }) {
  return <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: 'repeat(auto-fill, minmax(290px, 1fr))' }}>{children}</Box>;
}

/** A responsive grid for form fields: as many columns as fit. */
export function FieldGrid({ children }: { children: ReactNode }) {
  return <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', alignItems: 'start' }}>{children}</Box>;
}

/** A raised surface for a card or a form. */
export function Panel({ children, padding = 2.5 }: { children: ReactNode; padding?: number }) {
  return <Card sx={{ p: padding, height: '100%' }}>{children}</Card>;
}

export function Heading({ children, level = 1 }: { children: ReactNode; level?: 1 | 2 | 3 }) {
  return (
    <Typography variant={`h${level}`} component={`h${level}`}>
      {children}
    </Typography>
  );
}

export function Text({ children, muted = false, small = false, mono = false }: { children: ReactNode; muted?: boolean; small?: boolean; mono?: boolean }) {
  return (
    <Typography
      component="span"
      variant={small ? 'body2' : 'body1'}
      color={muted ? 'text.secondary' : 'text.primary'}
      sx={mono ? { fontVariantNumeric: 'tabular-nums' } : undefined}
    >
      {children}
    </Typography>
  );
}
