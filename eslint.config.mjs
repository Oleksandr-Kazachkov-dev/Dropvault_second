import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';

// Invariant 5: business time comes from ClockService (apps/api/src/clock) and is passed in as a parameter.
const SQL_TIME_FUNCTIONS = String.raw`\bnow\s*\(\s*\)|\b(?:current_timestamp|current_date|localtimestamp|clock_timestamp|statement_timestamp|transaction_timestamp)\b`;
const CLOCK_MESSAGE = 'Read time only through ClockService (apps/api/src/clock) and pass it in. No SQL now(), no new Date() or Date.now() here.';

// The web app has its own component layer (apps/web/src/ui). The base library is used there and nowhere else,
// and only its MIT packages: the Pro date pickers are a paid licence and are banned everywhere.
const PRO_PICKERS = { group: ['@mui/x-date-pickers-pro', '@mui/x-date-pickers-pro/*'], message: 'Only the MIT @mui/x-date-pickers is allowed.' };
const BASE_LIBRARY = { group: ['@mui/*', '@emotion/*'], message: 'Import UI from src/ui. The base library is used only inside apps/web/src/ui.' };

export default defineConfig(
  { ignores: ['**/dist/**', '**/node_modules/**', '**/coverage/**'] },
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    files: ['apps/web/**/*.{ts,tsx}'],
    ignores: ['apps/web/src/ui/**'],
    rules: { 'no-restricted-imports': ['error', { patterns: [BASE_LIBRARY, PRO_PICKERS] }] },
  },
  {
    files: ['apps/web/src/ui/**/*.{ts,tsx}'],
    rules: { 'no-restricted-imports': ['error', { patterns: [PRO_PICKERS] }] },
  },
  {
    files: ['apps/api/src/**/*.ts'],
    ignores: ['apps/api/src/clock/**'],
    rules: {
      'no-restricted-syntax': [
        'error',
        { selector: "NewExpression[callee.name='Date'][arguments.length=0]", message: CLOCK_MESSAGE },
        { selector: "CallExpression[callee.object.name='Date'][callee.property.name='now']", message: CLOCK_MESSAGE },
        { selector: `Literal[value=/${SQL_TIME_FUNCTIONS}/i]`, message: CLOCK_MESSAGE },
        { selector: `TemplateElement[value.raw=/${SQL_TIME_FUNCTIONS}/i]`, message: CLOCK_MESSAGE },
      ],
    },
  },
);
