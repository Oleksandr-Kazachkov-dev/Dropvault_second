import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('../src', import.meta.url));

/** The ways a source file can change a stock counter or a unit row. Invariant 3 allows them only under src/inventory. */
const STOCK_WRITES: ReadonlyArray<readonly [label: string, pattern: RegExp]> = [
  ['a write to units', /\b(?:UPDATE|INSERT\s+INTO|DELETE\s+FROM)\s+units\b/i],
  ['an UPDATE of offers that sets sold or reserved', /\bUPDATE\s+offers\b[\s\S]{0,600}?\b(?:sold|reserved)\s*=/i],
  ['an INSERT into offers that names sold or reserved', /\bINSERT\s+INTO\s+offers\s*\([^)]*\b(?:sold|reserved)\b/i],
  ['a column list entry for sold or reserved', /['"`](?:sold|reserved)['"`]\s*,\s*['"`]int['"`]/],
];

describe('stock writes stay in the inventory module (invariant 3)', () => {
  it('finds no write to sold, reserved or units in apps/api/src outside inventory', () => {
    const offenders: string[] = [];
    for (const relative of readdirSync(SRC, { recursive: true, encoding: 'utf8' })) {
      if (!relative.endsWith('.ts') || relative.split(path.sep)[0] === 'inventory') continue;
      const text = readFileSync(path.join(SRC, relative), 'utf8');
      for (const [label, pattern] of STOCK_WRITES) {
        if (pattern.test(text)) offenders.push(`${relative}: ${label}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
