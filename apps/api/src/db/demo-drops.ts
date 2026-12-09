import { pathToFileURL } from 'node:url';
import type { Pool } from 'pg';
import { systemNow } from '../clock/system-time.js';
import { createPool, loadDbConfig } from './pool.js';
import { DEMO_DROP_A, DEMO_DROP_B } from './seed.js';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/**
 * Move the two demo drops so they open 5 and 20 minutes after `now` and stay open for a day.
 * Only the drop window changes; stock counters are never touched here.
 */
export async function retimeDemoDrops(pool: Pool, now: Date): Promise<number> {
  const plan: Array<[name: string, opensInMs: number]> = [
    [DEMO_DROP_A, 5 * MINUTE],
    [DEMO_DROP_B, 20 * MINUTE],
  ];
  let moved = 0;
  for (const [name, opensInMs] of plan) {
    const opensAt = new Date(now.getTime() + opensInMs);
    const endsAt = new Date(opensAt.getTime() + DAY);
    const result = await pool.query(
      'UPDATE offers SET opens_at = $2::timestamptz, ends_at = $3::timestamptz, updated_at = $4::timestamptz WHERE name = $1::text',
      [name, opensAt.toISOString(), endsAt.toISOString(), now.toISOString()],
    );
    moved += result.rowCount ?? 0;
  }
  return moved;
}

// Run directly: `docker compose exec api node dist/db/demo-drops.js`.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const pool = createPool(loadDbConfig(process.env));
  try {
    // SHORTCUT: uses system time, so it ignores the VERIFY_MODE clock offset. Switch to ClockService.now() once the clock module lands (Task 3).
    const moved = await retimeDemoDrops(pool, systemNow());
    console.log(`demo drops: re-timed ${moved} offers (open in 5 and 20 minutes)`);
  } finally {
    await pool.end();
  }
}
