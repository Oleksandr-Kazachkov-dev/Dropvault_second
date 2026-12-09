import { readFileSync } from 'node:fs';
import { Pool } from 'pg';

export interface DbConfig {
  host: string;
  port: number;
  user: string;
  database: string;
  password: string;
  max: number;
}

/** Read connection settings; the password comes from DB_PASSWORD_FILE (a mounted secret) or DB_PASSWORD. */
export function loadDbConfig(env: NodeJS.ProcessEnv): DbConfig {
  const passwordFile = env.DB_PASSWORD_FILE;
  const password = passwordFile ? readFileSync(passwordFile, 'utf8').trim() : (env.DB_PASSWORD ?? '');
  return {
    host: env.DB_HOST ?? '127.0.0.1',
    port: Number(env.DB_PORT ?? 5432),
    user: env.DB_USER ?? 'dropvault',
    database: env.DB_NAME ?? 'dropvault',
    password,
    max: Number(env.DB_POOL_MAX ?? 20),
  };
}

/** Create the shared connection pool. A caller that cannot get a connection fails after 10 s instead of hanging. */
export function createPool(config: DbConfig): Pool {
  const pool = new Pool({ ...config, connectionTimeoutMillis: 10_000 });
  pool.on('error', (error) => {
    console.error('postgres pool error:', error.message);
  });
  return pool;
}
