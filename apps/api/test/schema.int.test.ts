import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrateDown, migrateUp } from '../src/db/migrate.js';
import { seedIfEmpty } from '../src/db/seed.js';
import { createTestPool, resetDatabase } from './support/test-db.js';

const NOW = new Date('2026-12-10T12:00:00.000Z');
const SEED = { now: NOW, playerPassword: 'player-test-pass', adminPassword: 'admin-test-pass' };

async function count(pool: Pool, sql: string, params: unknown[] = []): Promise<number> {
  const result = await pool.query<{ n: string }>(sql, params);
  return Number(result.rows[0]?.n);
}

describe('schema, migrations and seed', () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = await createTestPool();
    await resetDatabase(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  it('applies migrations once, reverts them with the down migration and applies them again', async () => {
    expect(await migrateUp(pool, NOW)).toEqual(['001_schema']);
    expect(await migrateUp(pool, NOW)).toEqual([]);
    expect(await count(pool, `SELECT count(*) AS n FROM information_schema.tables WHERE table_schema = 'public'`)).toBeGreaterThanOrEqual(12);

    expect(await migrateDown(pool)).toBe('001_schema');
    expect(await count(pool, `SELECT count(*) AS n FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'offers'`)).toBe(0);

    expect(await migrateUp(pool, NOW)).toEqual(['001_schema']);
  });

  it('seeds 3 games and 150 offers with every drop state once, and skips on the second call', async () => {
    expect(await seedIfEmpty(pool, SEED)).toEqual({ seeded: true });
    expect(await seedIfEmpty(pool, SEED)).toEqual({ seeded: false });

    expect(await count(pool, 'SELECT count(*) AS n FROM games')).toBe(3);
    expect(await count(pool, 'SELECT count(*) AS n FROM offers')).toBe(150);
    expect(await count(pool, `SELECT count(*) AS n FROM users WHERE role = 'player'`)).toBe(6);
    expect(await count(pool, `SELECT count(*) AS n FROM users WHERE role = 'admin'`)).toBe(1);

    const states = {
      upcoming: 'opens_at > $1::timestamptz',
      ended: 'ends_at <= $1::timestamptz',
      sold_out: 'opens_at <= $1::timestamptz AND ends_at > $1::timestamptz AND stock - sold - reserved = 0',
      live: 'opens_at <= $1::timestamptz AND ends_at > $1::timestamptz AND stock - sold - reserved > 0',
    };
    for (const [state, predicate] of Object.entries(states)) {
      const n = await count(pool, `SELECT count(*) AS n FROM offers WHERE ${predicate}`, [NOW]);
      expect(n, `offers in state ${state}`).toBeGreaterThan(0);
    }

    expect(await count(pool, `SELECT count(DISTINCT stock_type) AS n FROM offers`)).toBe(2);
    expect(await count(pool, `SELECT count(DISTINCT category) AS n FROM offers`)).toBe(4);

    const demo = await pool.query<{ name: string; opens_at: Date }>(
      `SELECT name, opens_at FROM offers WHERE name LIKE 'Demo drop%' ORDER BY opens_at`,
    );
    expect(demo.rows.map((row) => row.opens_at.toISOString())).toEqual([
      new Date(NOW.getTime() + 5 * 60_000).toISOString(),
      new Date(NOW.getTime() + 20 * 60_000).toISOString(),
    ]);
  });

  it('keeps seeded stock, units and sales consistent with each other', async () => {
    const wrongUnitCounts = await pool.query(
      `SELECT o.id FROM offers o LEFT JOIN units u ON u.offer_id = o.id
       GROUP BY o.id HAVING count(u.id) <> CASE WHEN o.stock_type = 'numbered' THEN o.stock ELSE 0 END`,
    );
    expect(wrongUnitCounts.rowCount).toBe(0);

    const wrongSales = await pool.query(
      `SELECT o.id FROM offers o LEFT JOIN orders r ON r.offer_id = o.id
       GROUP BY o.id HAVING o.sold <> coalesce(sum(r.quantity), 0)`,
    );
    expect(wrongSales.rowCount).toBe(0);

    // The seed buys through the inventory module (hold, then sell), so a finished seed holds nothing.
    expect(await count(pool, 'SELECT count(*) AS n FROM offers WHERE reserved <> 0')).toBe(0);
    expect(await count(pool, `SELECT count(*) AS n FROM units WHERE status = 'reserved'`)).toBe(0);

    const unbackedOrders = await pool.query(
      `SELECT r.id FROM orders r
       LEFT JOIN payments p ON p.id = r.payment_id AND p.status = 'succeeded'
       LEFT JOIN receipts c ON c.order_id = r.id
       LEFT JOIN webhook_events w ON w.payment_id = p.id AND w.outcome = 'applied'
       WHERE p.id IS NULL OR c.id IS NULL OR w.event_id IS NULL`,
    );
    expect(unbackedOrders.rowCount).toBe(0);

    const hashes = await pool.query<{ password_hash: string }>('SELECT password_hash FROM users');
    expect(hashes.rows.every((row) => row.password_hash.startsWith('scrypt$'))).toBe(true);
  });

  it('rejects inconsistent stock, units, reservations and orders at the database', async () => {
    const pooled = await pool.query<{ id: string }>(`SELECT id FROM offers WHERE stock_type = 'pooled' AND sold = 0 LIMIT 1`);
    const numbered = await pool.query<{ id: string }>(`SELECT id FROM offers WHERE stock_type = 'numbered' AND sold = 0 LIMIT 1`);
    const players = await pool.query<{ id: string }>(`SELECT id FROM users WHERE role = 'player' ORDER BY username LIMIT 2`);
    const pooledId = pooled.rows[0]?.id;
    const numberedId = numbered.rows[0]?.id;
    const playerId = players.rows[0]?.id;
    expect(pooledId && numberedId && playerId).toBeTruthy();

    const rejected = async (sql: string, params: unknown[], code: string): Promise<void> => {
      await expect(pool.query(sql, params)).rejects.toMatchObject({ code });
    };

    // sold + reserved can never exceed stock; counters never go negative; a drop ends after it opens.
    await rejected('UPDATE offers SET reserved = stock + 1 WHERE id = $1::uuid', [pooledId], '23514');
    await rejected('UPDATE offers SET sold = -1 WHERE id = $1::uuid', [pooledId], '23514');
    await rejected('UPDATE offers SET ends_at = opens_at WHERE id = $1::uuid', [pooledId], '23514');

    // A free unit has no holder and a held unit always has one; a serial exists once per offer.
    const reservation = await pool.query<{ id: string }>(
      `INSERT INTO reservations (offer_id, buyer_id, recipient_id, quantity, expires_at, created_at, updated_at)
       VALUES ($1::uuid, $2::uuid, $2::uuid, 1, $3::timestamptz + interval '7 minutes', $3::timestamptz, $3::timestamptz) RETURNING id`,
      [numberedId, playerId, NOW],
    );
    await rejected('UPDATE units SET reservation_id = $1::uuid WHERE offer_id = $2::uuid AND serial = 1', [reservation.rows[0]?.id, numberedId], '23514');
    await rejected(`UPDATE units SET status = 'reserved' WHERE offer_id = $1::uuid AND serial = 1`, [numberedId], '23514');
    await rejected('INSERT INTO units (offer_id, serial, updated_at) VALUES ($1::uuid, 1, $2::timestamptz)', [numberedId, NOW], '23505');

    // A reservation holds 1 to 10 units, and one payment can have only one order.
    await rejected(
      `INSERT INTO reservations (offer_id, buyer_id, recipient_id, quantity, expires_at, created_at, updated_at)
       VALUES ($1::uuid, $2::uuid, $2::uuid, 11, $3::timestamptz + interval '7 minutes', $3::timestamptz, $3::timestamptz)`,
      [pooledId, playerId, NOW],
      '23514',
    );
    await rejected(
      `INSERT INTO orders (payment_id, reservation_id, offer_id, buyer_id, recipient_id, quantity, created_at, updated_at)
       SELECT payment_id, reservation_id, offer_id, buyer_id, recipient_id, quantity, created_at, updated_at FROM orders LIMIT 1`,
      [],
      '23505',
    );
  });

  it('keeps wall-clock time out of SQL so business time always comes from the injected clock', () => {
    const dir = path.join(import.meta.dirname, '../src/db/migrations');
    const forbidden = /\bnow\s*\(\s*\)|current_timestamp|current_date|localtimestamp/i;
    for (const file of readdirSync(dir).filter((name) => name.endsWith('.sql'))) {
      const code = readFileSync(path.join(dir, file), 'utf8')
        .split('\n')
        .filter((line) => !line.trimStart().startsWith('--'))
        .join('\n');
      expect(code, file).not.toMatch(forbidden);
    }
  });
});
