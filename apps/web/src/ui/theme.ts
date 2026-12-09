import { createTheme } from '@mui/material/styles';

/** Drop state colors, shared by the badge and the card edge. One place, so a state never has two colors. */
export const dropStateColors = {
  upcoming: '#6ea8ff',
  live: '#4ade80',
  sold_out: '#ff8a65',
  ended: '#8b93a1',
} as const;

const TOUCH = 44;
const ACCENT = '#f2b94b';
const SURFACE = '#12161e';
const SURFACE_RAISED = '#181d27';
const LINE = '#262d3a';
/**
 * The boundary of a text field or filter trigger. WCAG 1.4.11 asks 3:1 against what surrounds it; the quiet
 * `LINE` above is only 1.2 to 1.4:1 on these surfaces. Computed: 3.5:1 on the raised dialog surface, 4.0:1 on the page.
 */
export const CONTROL_LINE = '#667285';

/** The DropVault look: dark vault surfaces and one gold accent. No default MUI blue anywhere. */
export const theme = createTheme({
  palette: {
    mode: 'dark',
    primary: { main: ACCENT, contrastText: '#17120a' },
    secondary: { main: '#9fb3c8' },
    error: { main: '#ff6b6b' },
    success: { main: dropStateColors.live },
    background: { default: '#0b0e14', paper: SURFACE },
    text: { primary: '#e9ecf2', secondary: '#9aa3b2' },
    divider: LINE,
  },
  shape: { borderRadius: 10 },
  typography: {
    fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
    h1: { fontSize: '1.9rem', fontWeight: 700, letterSpacing: '-0.02em' },
    h2: { fontSize: '1.35rem', fontWeight: 650, letterSpacing: '-0.01em' },
    h3: { fontSize: '1.05rem', fontWeight: 650 },
    button: { textTransform: 'none', fontWeight: 650 },
  },
  components: {
    MuiButton: {
      defaultProps: { disableElevation: true },
      styleOverrides: {
        // 44px is the smallest comfortable touch target.
        root: { borderRadius: 8, paddingInline: 16, minHeight: TOUCH, minWidth: TOUCH },
        outlined: { borderColor: LINE },
      },
    },
    MuiCard: {
      styleOverrides: {
        root: { backgroundImage: 'none', backgroundColor: SURFACE_RAISED, border: `1px solid ${LINE}`, borderRadius: 14 },
      },
    },
    MuiChip: {
      styleOverrides: { root: { fontWeight: 650, borderRadius: 6, letterSpacing: '0.02em' } },
    },
    MuiTextField: {
      defaultProps: { size: 'small', variant: 'outlined' },
    },
    MuiOutlinedInput: {
      styleOverrides: {
        root: { backgroundColor: '#0f131a', minHeight: TOUCH, '& fieldset': { borderColor: CONTROL_LINE } },
      },
    },
    MuiPaginationItem: {
      styleOverrides: { root: { minWidth: TOUCH, height: TOUCH, borderRadius: 8 } },
    },
    MuiDialog: {
      styleOverrides: { paper: { backgroundImage: 'none', backgroundColor: SURFACE_RAISED, border: `1px solid ${LINE}` } },
    },
    MuiPopover: {
      styleOverrides: { paper: { backgroundImage: 'none', backgroundColor: SURFACE_RAISED, border: `1px solid ${LINE}` } },
    },
    MuiAppBar: {
      styleOverrides: { root: { backgroundImage: 'none', backgroundColor: SURFACE, borderBottom: `1px solid ${LINE}`, boxShadow: 'none' } },
    },
  },
});
