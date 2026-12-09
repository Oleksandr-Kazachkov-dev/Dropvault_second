import type { Pool, PoolClient } from 'pg';

/**
 * Run `work` in one transaction: commit when it returns, roll back when it throws.
 * Do not call the pool from inside `work`; it would need a second connection while this one is held.
 */
export async function withTransaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // The connection itself is broken; drop it from the pool and let the original error through.
      discard = true;
    }
    throw error;
  } finally {
    client.release(discard);
  }
}
