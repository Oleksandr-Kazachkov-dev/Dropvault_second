import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableContainer from '@mui/material/TableContainer';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import { alpha } from '@mui/material/styles';
import type { ReactNode } from 'react';

export interface Column<T> {
  header: string;
  cell: (row: T) => ReactNode;
}

/**
 * A plain table: a caption for assistive technology, scrolls sideways on a narrow screen instead of squeezing.
 * `rowTone` tints a whole row (a background, never a stripe); the row's own text must still say why, as colour alone is not enough.
 */
export function DataTable<T>({ caption, columns, rows, rowKey, rowTone }: {
  caption: string;
  columns: Array<Column<T>>;
  rows: T[];
  rowKey: (row: T) => string;
  rowTone?: (row: T) => 'warning' | undefined;
}) {
  return (
    <TableContainer sx={{ border: '1px solid', borderColor: 'divider', borderRadius: 3 }}>
      <Table aria-label={caption}>
        <TableHead>
          <TableRow>
            {columns.map((column) => (
              <TableCell key={column.header} scope="col" sx={{ color: 'text.secondary', whiteSpace: 'nowrap' }}>
                {column.header}
              </TableCell>
            ))}
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={rowKey(row)} sx={rowTone?.(row) === 'warning' ? { bgcolor: (theme) => alpha(theme.palette.warning.main, 0.14) } : undefined}>
              {columns.map((column) => (
                <TableCell key={column.header} sx={{ verticalAlign: 'top' }}>
                  {column.cell(row)}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  );
}
