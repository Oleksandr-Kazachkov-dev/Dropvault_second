import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { Redis } from 'ioredis';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';

const VERSION_KEY = 'catalog:version';
const ROWS_TTL_SECONDS = 60;
/** A hung Redis must never stall the catalog: each call gives up after this long. */
const CALL_TIMEOUT_MS = 200;
const WARN_EVERY_MS = 30_000;

/** The only fields the catalog cache may hold. Counters, availability and state are never cached. */
export interface StaticOfferRow {
  id: string;
  name: string;
  gameId: string;
  gameSlug: string;
  gameName: string;
  category: string;
  priceCents: number;
  stockType: string;
  opensAt: string;
  endsAt: string;
}

/**
 * Redis cache of static catalog rows, keyed by the active filters and a version number.
 * Every method degrades to "not cached": a Redis that is down, slow or empty costs speed, not correctness.
 */
@Injectable()
export class CatalogCache implements OnModuleDestroy {
  private readonly logger = new Logger(CatalogCache.name);
  private readonly redis: Redis | undefined;
  private lastWarningAt = 0;

  constructor(@Inject(APP_CONFIG) config: Pick<AppConfig, 'redisUrl'>) {
    if (!config.redisUrl) return;
    this.redis = new Redis(config.redisUrl, {
      // Fail fast instead of queueing commands while the connection is down.
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      retryStrategy: (attempt) => Math.min(attempt * 200, 2000),
    });
    this.redis.on('error', (error: Error) => this.warn(`redis error: ${error.message}`));
  }

  /** The key for a normalized filter set under the current version. */
  async keyFor(filterHash: string): Promise<string> {
    const version = await this.guarded('version', (redis) => redis.get(VERSION_KEY), null);
    return `catalog:v${version ?? '0'}:${filterHash}`;
  }

  async getRows(key: string): Promise<StaticOfferRow[] | null> {
    const text = await this.guarded('get', (redis) => redis.get(key), null);
    if (text === null) return null;
    try {
      return JSON.parse(text) as StaticOfferRow[];
    } catch (error) {
      this.warn(`ignoring unreadable cache entry ${key}: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  }

  async setRows(key: string, rows: readonly StaticOfferRow[]): Promise<void> {
    await this.guarded('set', (redis) => redis.set(key, JSON.stringify(rows), 'EX', ROWS_TTL_SECONDS), null);
  }

  /** Make every cached row set stale at once. Call after anything changes a static offer field. */
  async bumpVersion(): Promise<void> {
    await this.guarded('bump', (redis) => redis.incr(VERSION_KEY), null);
  }

  /** Wait up to a second for Redis to accept commands. For short-lived scripts that bump the version right after starting. */
  async ready(): Promise<void> {
    const redis = this.redis;
    if (!redis || redis.status === 'ready') return;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      new Promise<void>((resolve) => redis.once('ready', resolve)),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 1000);
      }),
    ]);
    clearTimeout(timer);
  }

  onModuleDestroy(): void {
    this.redis?.disconnect();
  }

  private async guarded<T, F>(label: string, run: (redis: Redis) => Promise<T>, fallback: F): Promise<T | F> {
    const redis = this.redis;
    if (!redis) return fallback;
    let timer: NodeJS.Timeout | undefined;
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`timed out after ${CALL_TIMEOUT_MS} ms`)), CALL_TIMEOUT_MS);
      });
      return await Promise.race([run(redis), timeout]);
    } catch (error) {
      this.warn(`cache ${label} skipped, using PostgreSQL: ${error instanceof Error ? error.message : String(error)}`);
      return fallback;
    } finally {
      clearTimeout(timer);
    }
  }

  /** At most one warning per 30 s, so a Redis outage does not flood the log. */
  private warn(message: string): void {
    const now = performance.now();
    if (now - this.lastWarningAt < WARN_EVERY_MS && this.lastWarningAt !== 0) return;
    this.lastWarningAt = now;
    this.logger.warn(message);
  }
}
