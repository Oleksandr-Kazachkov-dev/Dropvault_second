import { Global, Module } from '@nestjs/common';

/** Injection token for the settings read once from the environment. */
export const APP_CONFIG = Symbol('APP_CONFIG');

export interface AppConfig {
  /** Enables the admin-only test hooks and the shared clock offset. Off unless VERIFY_MODE is exactly "true". */
  verifyMode: boolean;
  sessionTtlMs: number;
  /** Set the Secure flag on the session cookie. Needs TLS in front of the api, so it is off for local http. */
  cookieSecure: boolean;
  /** Redis for the catalog cache. Without it the cache is off and every read goes to PostgreSQL. */
  redisUrl: string | undefined;
  /** How long a reservation holds stock. Fixed when the hold is made and never extended or renewed. */
  reservationTtlMs: number;
  /** How often each api instance releases due holds. 0 turns the background sweep off (lazy expiry still runs). */
  sweepIntervalMs: number;
}

/** A whole number at or above `min`, or `fallback` when the variable is unset. A bad value stops startup instead of being guessed. */
function readInteger(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min) throw new Error(`${name} must be a whole number of at least ${min}`);
  return value;
}

/** Read settings from the environment. Anything not explicitly enabled stays off. */
export function loadAppConfig(env: NodeJS.ProcessEnv): AppConfig {
  return {
    verifyMode: env.VERIFY_MODE === 'true',
    sessionTtlMs: 12 * 60 * 60 * 1000,
    cookieSecure: env.COOKIE_SECURE === 'true',
    redisUrl: env.REDIS_URL || undefined,
    reservationTtlMs: readInteger(env, 'RESERVATION_TTL_SECONDS', 420, 1) * 1000,
    sweepIntervalMs: readInteger(env, 'SWEEP_INTERVAL_MS', 5000, 0),
  };
}

@Global()
@Module({
  providers: [{ provide: APP_CONFIG, useFactory: (): AppConfig => loadAppConfig(process.env) }],
  exports: [APP_CONFIG],
})
export class ConfigModule {}
