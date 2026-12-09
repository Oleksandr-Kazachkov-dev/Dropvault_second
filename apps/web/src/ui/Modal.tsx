import Box from '@mui/material/Box';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import type { ReactNode } from 'react';
import { Button } from './Button';

/** A dialog with a title and a Close button. Escape and a click outside close it; focus returns to where it came from. */
export function Modal({ open, title, onClose, children, width = 'xs' }: { open: boolean; title: string; onClose: () => void; children: ReactNode; width?: 'xs' | 'sm' }) {
  return (
    <Dialog open={open} onClose={onClose} aria-labelledby="modal-title" fullWidth maxWidth={width}>
      <DialogTitle id="modal-title">{title}</DialogTitle>
      {/* MUI drops the content's top padding after a title, which clips a first field's floating label. */}
      <DialogContent>
        <Box sx={{ pt: 1 }}>{children}</Box>
      </DialogContent>
      <DialogActions>
        <Button variant="text" onClick={onClose}>Close</Button>
      </DialogActions>
    </Dialog>
  );
}
