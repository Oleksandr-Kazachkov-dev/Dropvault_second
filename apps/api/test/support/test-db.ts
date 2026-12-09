import { Pool } from 'pg';
import { loadDbConfig } from '../../src/db/pool.js';

const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

/** Connect to the shared test database (created on first use) and return a pool for it. */
export async function createTestPool(): Promise<Pool> {
  const config = loadDbConfig(process.env);
  const adminName = process.env.DB_ADMIN_NAME ?? 'dropvault';
  if (!IDENTIFIER.test(config.database)) {
    throw new Error(`Unsafe test database name: ${config.database}`);
  }

  const admin = new Pool({ ...config, database: adminName, max: 1 });
  try {
    const existing = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1::text', [config.database]);
    if (existing.rowCount === 0) {
      await admin.query(`CREATE DATABASE "${config.database}"`);
    }
  } finally {
    await admin.end();
  }
  return new Pool({ ...config, max: 10 });
}

/** Drop everything in the test database so a test file starts from an empty schema. */
export async function resetDatabase(pool: Pool): Promise<void> {
  await pool.query('DROP SCHEMA public CASCADE');
  await pool.query('CREATE SCHEMA public');
}
