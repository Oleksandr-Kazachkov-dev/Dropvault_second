import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';

// Invariant 5: business time comes from ClockService (apps/api/src/clock) and is passed in as a parameter.
const SQL_TIME_FUNCTIONS = String.raw`\bnow\s*\(\s*\)|\b(?:current_timestamp|current_date|localtimestamp|clock_timestamp|statement_timestamp|transaction_timestamp)\b`;
const CLOCK_MESSAGE = 'Read time only through ClockService (apps/api/src/clock) and pass it in. No SQL now(), no new Date() or Date.now() here.';

export default defineConfig(
  { ignores: ['**/dist/**', '**/node_modules/**', '**/coverage/**'] },
  js.configs.recommended,
  tseslint.configs.recommended,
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
