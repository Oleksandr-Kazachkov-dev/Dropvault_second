import Box from '@mui/material/Box';
import type { ReactNode } from 'react';

/** Content that opens and closes under a one-line summary. The native `details` element: keyboard and screen-reader support come with it. */
export function Disclosure({ summary, children }: { summary: string; children: ReactNode }) {
  return (
    <Box
      component="details"
      sx={{
        '& > summary': {
          cursor: 'pointer',
          minHeight: 44,
          display: 'flex',
          alignItems: 'center',
          color: 'primary.main',
          fontWeight: 600,
          '&:focus-visible': { outline: '2px solid #e9ecf2', outlineOffset: 2 },
        },
        '&[open] > summary': { mb: 1 },
      }}
    >
      <summary>{summary}</summary>
      {children}
    </Box>
  );
}
