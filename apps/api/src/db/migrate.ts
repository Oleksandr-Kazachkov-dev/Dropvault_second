import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Pool, PoolClient } from 'pg';
import { systemNow } from '../clock/system-time.js';
import { createPool, loadDbConfig } from './pool.js';

const MIGRATIONS_DIR = path.join(import.meta.dirname, 'migrations');
/** Held for the whole run so two api instances starting together cannot migrate at the same time. */
const MIGRATION_LOCK_KEY = 727_001;

interface Migration {
  name: string;
  upSql: string;
  downSql: string;
}

/** Load every NNN_name.sql together with its NNN_name.down.sql; a migration without a rollback is an error. */
async function loadMigrations(): Promise<Migration[]> {
  const files = (await readdir(MIGRATIONS_DIR)).filter((file) => file.endsWith('.sql') && !file.endsWith('.down.sql')).sort();
  return Promise.all(
    files.map(async (file) => {
      const name = file.slice(0, -'.sql'.length);
      return {
        name,
        upSql: await readFile(path.join(MIGRATIONS_DIR, file), 'utf8'),
        downSql: await readFile(path.join(MIGRATIONS_DIR, `${name}.down.sql`), 'utf8'),
      };
    }),
  );
}

async function inLockedTransaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [MIGRATION_LOCK_KEY]);
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL)');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/** Apply every pending migration in name order in one transaction; returns the names applied. */
export async function migrateUp(pool: Pool, now: Date): Promise<string[]> {
  const migrations = await loadMigrations();
  return inLockedTransaction(pool, async (client) => {
    const done = await client.query<{ name: string }>('SELECT name FROM schema_migrations');
    const applied = new Set(done.rows.map((row) => row.name));
    const newlyApplied: string[] = [];
    for (const migration of migrations) {
      if (applied.has(migration.name)) continue;
      await client.query(migration.upSql);
      await client.query('INSERT INTO schema_migrations (name, applied_at) VALUES ($1::text, $2::timestamptz)', [migration.name, now]);
      newlyApplied.push(migration.name);
    }
    return newlyApplied;
  });
}

/** Revert the most recently applied migration with its .down.sql; returns its name, or null if none is applied. */
export async function migrateDown(pool: Pool): Promise<string | null> {
  const migrations = await loadMigrations();
  return inLockedTransaction(pool, async (client) => {
    const last = await client.query<{ name: string }>('SELECT name FROM schema_migrations ORDER BY name DESC LIMIT 1');
    const name = last.rows[0]?.name;
    if (!name) return null;
    const migration = migrations.find((candidate) => candidate.name === name);
    if (!migration) throw new Error(`Applied migration ${name} has no file on disk`);
    await client.query(migration.downSql);
    await client.query('DELETE FROM schema_migrations WHERE name = $1::text', [name]);
    return name;
  });
}

async function main(command: string): Promise<void> {
  const pool = createPool(loadDbConfig(process.env));
  try {
    if (command === 'down') {
      const name = await migrateDown(pool);
      console.log(name ? `migrations: reverted ${name}` : 'migrations: nothing to revert');
    } else {
      const applied = await migrateUp(pool, systemNow());
      console.log(applied.length > 0 ? `migrations: applied ${applied.join(', ')}` : 'migrations: up to date');
    }
  } finally {
    await pool.end();
  }
}

// Run directly: `node dist/db/migrate.js [up|down]`.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv[2] ?? 'up');
}
