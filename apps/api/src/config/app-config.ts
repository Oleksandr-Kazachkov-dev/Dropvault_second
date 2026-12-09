import { readFileSync } from 'node:fs';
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
  /** Shared secret that signs payment webhooks. Without it every webhook is refused. Never logged or returned. */
  webhookSecret: string | undefined;
  /** Where the api reaches the payment provider, server to server. Without it checkout answers 502. */
  paymentProviderUrl: string | undefined;
  /** The public address of the web app, used to build the return link after payment. */
  webPublicUrl: string | undefined;
  /** How long a gift claim link stays valid after the purchase is confirmed. */
  giftClaimTtlMs: number;
  /** The mail server for gift links (Mailpit locally). Without it no mail is sent; the gift still shows in My purchases. */
  smtpHost: string | undefined;
  smtpPort: number;
}

/** The trimmed contents of the file named by `name`, or undefined when the variable is unset. A named but unreadable or empty file stops startup. */
function readSecretFile(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const path = env[name];
  if (!path) return undefined;
  const value = readFileSync(path, 'utf8').trim();
  if (!value) throw new Error(`${name} points at an empty file`);
  return value;
}

const withoutTrailingSlash = (value: string | undefined): string | undefined => (value ? value.replace(/\/+$/, '') : undefined);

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
    webhookSecret: readSecretFile(env, 'WEBHOOK_SECRET_FILE'),
    paymentProviderUrl: withoutTrailingSlash(env.PAYMENT_PROVIDER_URL),
    webPublicUrl: withoutTrailingSlash(env.WEB_PUBLIC_URL),
    giftClaimTtlMs: readInteger(env, 'GIFT_CLAIM_TTL_HOURS', 72, 1) * 60 * 60 * 1000,
    smtpHost: env.SMTP_HOST || undefined,
    smtpPort: readInteger(env, 'SMTP_PORT', 1025, 1),
  };
}

@Global()
@Module({
  providers: [{ provide: APP_CONFIG, useFactory: (): AppConfig => loadAppConfig(process.env) }],
  exports: [APP_CONFIG],
})
export class ConfigModule {}
