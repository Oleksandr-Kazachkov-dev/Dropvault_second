import { randomBytes, randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import type { Pool, PoolClient } from 'pg';
import { hashPassword } from '../auth/password.js';
import { systemNow } from '../clock/system-time.js';
import { InventoryService } from '../inventory/inventory.service.js';
import { createPool, loadDbConfig } from './pool.js';

export interface SeedOptions {
  /** Business time at seeding; every offer window and purchase time is derived from it. */
  now: Date;
  playerPassword: string;
  adminPassword: string;
}

/** Held while seeding so two api instances starting together cannot both insert the catalog. */
const SEED_LOCK_KEY = 727_002;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Hold length recorded on seeded, already confirmed reservations. History only; live holds use RESERVATION_TTL_SECONDS. */
const SEEDED_HOLD_MS = 7 * MINUTE;
const PLAYER_NAMES = ['alice', 'bob', 'carol', 'dave', 'erin', 'frank'] as const;

const GAMES = [
  { slug: 'ember-legends', name: 'Ember Legends', adjectives: ['Cinder', 'Ashen', 'Molten', 'Scorched', 'Phoenix', 'Smoldering', 'Blazing', 'Obsidian'] },
  { slug: 'starfall-online', name: 'Starfall Online', adjectives: ['Nebula', 'Comet', 'Zenith', 'Eclipse', 'Aurora', 'Pulsar', 'Quasar', 'Meteor'] },
  { slug: 'rift-racers', name: 'Rift Racers', adjectives: ['Turbo', 'Drift', 'Apex', 'Nitro', 'Slipstream', 'Redline', 'Velocity', 'Chicane'] },
] as const;

type Category = 'currency_pack' | 'skin' | 'bundle' | 'battle_pass';
type StockType = 'pooled' | 'numbered';
type DropKind = 'live' | 'upcoming' | 'ended' | 'sold_out' | 'scarce';

const CATEGORIES: readonly Category[] = ['currency_pack', 'skin', 'bundle', 'battle_pass'];
const CATEGORY_LABEL: Record<Category, string> = { currency_pack: 'Gem Pack', skin: 'Skin', bundle: 'Bundle', battle_pass: 'Battle Pass' };
const PRICE_BASE_CENTS: Record<Category, number> = { currency_pack: 499, skin: 1499, bundle: 2999, battle_pass: 999 };
const KINDS: readonly DropKind[] = ['live', 'upcoming', 'live', 'ended', 'live', 'sold_out', 'live', 'scarce'];
const LIMITS = [1, 2, 2, 3, 5] as const;
const POOLED_STOCKS = [50, 100, 250, 500, 1000, 2500, 5000] as const;
const NUMBERED_STOCKS = [10, 25, 50, 100, 200, 300] as const;
const LIVE_SOLD_SHARE = [0, 0.05, 0.3, 0.6] as const;
const ENDED_SOLD_SHARE = [0.4, 0.9, 1, 0.2] as const;
const GENERATED_OFFERS = 148;
/** Numbered sold serials are spread with this stride so the serial picker shows scattered sales. It must be coprime with every seeded numbered stock (6, 12, 18, 30, 10, 25, 50, 100, 200, 300). */
const SERIAL_STRIDE = 7;

interface PlannedOffer {
  id: string;
  gameIndex: number;
  name: string;
  category: Category;
  priceCents: number;
  stockType: StockType;
  stock: number;
  limit: number;
  opensAt: Date;
  endsAt: Date;
  /** Units bought by each successive buyer. Every entry is at most the per-player limit and there are at most 6 of them. */
  sales: number[];
}

function pick<T>(items: readonly T[], index: number): T {
  const item = items[index % items.length];
  if (item === undefined) throw new Error('pick from an empty list');
  return item;
}

function shift(now: Date, ms: number): Date {
  return new Date(now.getTime() + ms);
}

/** Split `units` over buyers, each taking at most `limit`. The caller keeps units <= 6 * limit. */
function allocate(units: number, limit: number): number[] {
  const sales: number[] = [];
  let left = units;
  while (left > 0) {
    const quantity = Math.min(limit, left);
    sales.push(quantity);
    left -= quantity;
  }
  return sales;
}

function planOffer(n: number, now: Date): PlannedOffer {
  const gameIndex = n % GAMES.length;
  const game = pick(GAMES, gameIndex);
  const category = pick(CATEGORIES, Math.floor(n / GAMES.length));
  const kind = pick(KINDS, n);
  const stockType: StockType = category === 'skin' || (category === 'bundle' && n % 2 === 0) ? 'numbered' : 'pooled';
  const limit = pick(LIMITS, n);
  // Sold-out and scarce drops hold exactly one full round of buyers (6 players x limit) so the per-player limit stays true.
  const full = kind === 'sold_out' || kind === 'scarce';
  const stock = full ? 6 * limit : stockType === 'pooled' ? pick(POOLED_STOCKS, n * 5) : pick(NUMBERED_STOCKS, n * 3);

  let opensAt: Date;
  let endsAt: Date;
  let sold = 0;
  if (kind === 'upcoming') {
    opensAt = shift(now, (30 + (n % 24) * 60) * MINUTE);
    endsAt = shift(opensAt, (2 + (n % 5)) * DAY);
  } else if (kind === 'ended') {
    opensAt = shift(now, -(9 + (n % 10)) * DAY);
    endsAt = shift(now, -(1 + (n % 7)) * DAY);
    sold = Math.floor(stock * pick(ENDED_SOLD_SHARE, n));
  } else {
    opensAt = shift(now, -(2 + (n % 30)) * HOUR);
    endsAt = shift(now, (3 + (n % 20) * 5) * HOUR);
    if (kind === 'sold_out') sold = stock;
    else if (kind === 'scarce') sold = stock - 2;
    else sold = Math.min(Math.floor(stock * pick(LIVE_SOLD_SHARE, n)), stock - 1);
  }
  sold = Math.min(sold, 6 * limit);

  return {
    id: randomUUID(),
    gameIndex,
    name: `${pick(game.adjectives, n)} ${CATEGORY_LABEL[category]} Vol. ${Math.floor(n / 24) + 1}`,
    category,
    priceCents: PRICE_BASE_CENTS[category] + (n % 6) * 250,
    stockType,
    stock,
    limit,
    opensAt,
    endsAt,
    sales: allocate(sold, limit),
  };
}

/** The two demo drops are re-timed by demo-drops.ts to open 5 and 20 minutes after it runs. */
export const DEMO_DROP_A = 'Demo drop A (pooled)';
export const DEMO_DROP_B = 'Demo drop B (numbered)';

function planDemoDrops(now: Date): PlannedOffer[] {
  return [
    { id: randomUUID(), gameIndex: 0, name: DEMO_DROP_A, category: 'bundle', priceCents: 1999, stockType: 'pooled', stock: 50, limit: 2, opensAt: shift(now, 5 * MINUTE), endsAt: shift(now, 5 * MINUTE + DAY), sales: [] },
    { id: randomUUID(), gameIndex: 1, name: DEMO_DROP_B, category: 'skin', priceCents: 2999, stockType: 'numbered', stock: 30, limit: 2, opensAt: shift(now, 20 * MINUTE), endsAt: shift(now, 20 * MINUTE + DAY), sales: [] },
  ];
}

type Column = readonly [name: string, pgType: string];

/** One INSERT per table from parallel arrays. Table and column names are constants in this file, never user input. */
async function insertRows(client: PoolClient, table: string, columns: readonly Column[], rows: ReadonlyArray<readonly unknown[]>): Promise<void> {
  if (rows.length === 0) return;
  const names = columns.map(([name]) => name).join(', ');
  const arrays = columns.map(([, pgType], index) => `$${index + 1}::${pgType}[]`).join(', ');
  await client.query(
    `INSERT INTO ${table} (${names}) SELECT * FROM unnest(${arrays})`,
    columns.map((_, index) => rows.map((row) => row[index])),
  );
}

/** One purchase that already happened, replayed through the inventory module once its rows exist. */
interface SeededSale {
  offerId: string;
  reservationId: string;
  quantity: number;
  /** The serials this purchase took, or null for a pooled offer. */
  serials: number[] | null;
  heldAt: Date;
  confirmedAt: Date;
}

interface SeedData {
  users: unknown[][];
  games: unknown[][];
  offers: unknown[][];
  reservations: unknown[][];
  payments: unknown[][];
  webhookEvents: unknown[][];
  orders: unknown[][];
  receipts: unknown[][];
  sales: SeededSale[];
}

/**
 * Turn the planned offers into rows for every table, including the purchases that explain each sold counter.
 * The offers start with `sold = 0` and no serials: the counters and serials are written only by `replaySales`,
 * through InventoryService (CLAUDE.md invariant 3), so nothing in the history is a state a request could not reach.
 */
function buildRows(offers: readonly PlannedOffer[], gameIds: readonly string[], playerIds: readonly string[], now: Date): Omit<SeedData, 'users' | 'games'> {
  const data: Omit<SeedData, 'users' | 'games'> = { offers: [], reservations: [], payments: [], webhookEvents: [], orders: [], receipts: [], sales: [] };
  const stamp = (date: Date): string => date.toISOString();

  offers.forEach((offer, offerIndex) => {
    data.offers.push([offer.id, pick(gameIds, offer.gameIndex), offer.name, offer.category, offer.priceCents, offer.stockType, offer.stock, offer.limit, stamp(offer.opensAt), stamp(offer.endsAt), stamp(now), stamp(now)]);

    const windowEnd = Math.min(offer.endsAt.getTime(), now.getTime());
    const span = windowEnd - offer.opensAt.getTime();
    let serialCursor = 0;

    offer.sales.forEach((quantity, saleIndex) => {
      const buyerId = pick(playerIds, offerIndex + saleIndex);
      const reservationId = randomUUID();
      const paymentId = randomUUID();
      const orderId = randomUUID();
      const heldAt = shift(offer.opensAt, Math.floor((span * (saleIndex + 1)) / (offer.sales.length + 2)));
      const confirmedAt = shift(heldAt, 30_000);
      const eventId = `evt_seed_${paymentId}`;

      data.reservations.push([reservationId, offer.id, buyerId, buyerId, quantity, 'confirmed', stamp(shift(heldAt, SEEDED_HOLD_MS)), stamp(heldAt), stamp(confirmedAt)]);
      data.payments.push([paymentId, reservationId, buyerId, offer.priceCents * quantity, 'USD', 'succeeded', stamp(shift(heldAt, 10_000)), stamp(confirmedAt)]);
      data.webhookEvents.push([eventId, paymentId, 'payment.succeeded', JSON.stringify({ id: eventId, type: 'payment.succeeded', payment_id: paymentId, amount_cents: offer.priceCents * quantity, currency: 'USD' }), 1, 'applied', stamp(confirmedAt), stamp(confirmedAt)]);
      data.orders.push([orderId, paymentId, reservationId, offer.id, buyerId, buyerId, quantity, stamp(confirmedAt), stamp(confirmedAt)]);
      data.receipts.push([randomBytes(16).toString('base64url'), orderId, stamp(confirmedAt)]);

      const serials: number[] | null = offer.stockType === 'numbered' ? [] : null;
      for (let taken = 0; taken < quantity; taken += 1) {
        serials?.push(((serialCursor * SERIAL_STRIDE + offerIndex) % offer.stock) + 1);
        serialCursor += 1;
      }
      data.sales.push({ offerId: offer.id, reservationId, quantity, serials, heldAt, confirmedAt });
    });
  });
  return data;
}

/**
 * Create the serials of every numbered offer, then buy each seeded sale the way a request does: hold it at the time it
 * was held and sell it at the time it was confirmed. The reservation rows already exist, as the serials' foreign key needs.
 * Runs once on an empty database inside the seed transaction, so it takes no locks another request waits on.
 */
async function replaySales(client: PoolClient, offers: readonly PlannedOffer[], sales: readonly SeededSale[], now: Date): Promise<void> {
  const inventory = new InventoryService();
  for (const offer of offers) {
    await inventory.createStock(client, { offerId: offer.id, stockType: offer.stockType, quantity: offer.stock }, now);
  }
  for (const { offerId, reservationId, quantity, serials, heldAt, confirmedAt } of sales) {
    if (serials) await inventory.holdSerials(client, { offerId, reservationId, serials }, heldAt);
    else await inventory.holdPooled(client, { offerId, reservationId, quantity }, heldAt);
    await inventory.sell(client, { id: reservationId, offerId, quantity }, confirmedAt);
  }
}

async function insertSeed(client: PoolClient, options: SeedOptions, hashes: { player: string[]; admin: string }): Promise<void> {
  const { now } = options;
  const stamp = now.toISOString();
  const playerIds = PLAYER_NAMES.map(() => randomUUID());
  const gameIds = GAMES.map(() => randomUUID());
  const offers = [...Array.from({ length: GENERATED_OFFERS }, (_, n) => planOffer(n, now)), ...planDemoDrops(now)];
  const rows = buildRows(offers, gameIds, playerIds, now);

  const users = [
    ...PLAYER_NAMES.map((name, index) => [pick(playerIds, index), name, pick(hashes.player, index), 'player', stamp, stamp]),
    [randomUUID(), 'admin', hashes.admin, 'admin', stamp, stamp],
  ];
  await insertRows(client, 'users', [['id', 'uuid'], ['username', 'text'], ['password_hash', 'text'], ['role', 'text'], ['created_at', 'timestamptz'], ['updated_at', 'timestamptz']], users);
  await insertRows(client, 'games', [['id', 'uuid'], ['slug', 'text'], ['name', 'text'], ['created_at', 'timestamptz'], ['updated_at', 'timestamptz']], GAMES.map((game, index) => [pick(gameIds, index), game.slug, game.name, stamp, stamp]));
  await insertRows(client, 'offers', [['id', 'uuid'], ['game_id', 'uuid'], ['name', 'text'], ['category', 'text'], ['price_cents', 'int'], ['stock_type', 'text'], ['stock', 'int'], ['per_player_limit', 'int'], ['opens_at', 'timestamptz'], ['ends_at', 'timestamptz'], ['created_at', 'timestamptz'], ['updated_at', 'timestamptz']], rows.offers);
  await insertRows(client, 'reservations', [['id', 'uuid'], ['offer_id', 'uuid'], ['buyer_id', 'uuid'], ['recipient_id', 'uuid'], ['quantity', 'int'], ['status', 'text'], ['expires_at', 'timestamptz'], ['created_at', 'timestamptz'], ['updated_at', 'timestamptz']], rows.reservations);
  await insertRows(client, 'payments', [['id', 'uuid'], ['reservation_id', 'uuid'], ['buyer_id', 'uuid'], ['amount_cents', 'int'], ['currency', 'text'], ['status', 'text'], ['created_at', 'timestamptz'], ['updated_at', 'timestamptz']], rows.payments);
  await insertRows(client, 'webhook_events', [['event_id', 'text'], ['payment_id', 'uuid'], ['type', 'text'], ['payload', 'jsonb'], ['delivery_count', 'int'], ['outcome', 'text'], ['first_received_at', 'timestamptz'], ['last_received_at', 'timestamptz']], rows.webhookEvents);
  await insertRows(client, 'orders', [['id', 'uuid'], ['payment_id', 'uuid'], ['reservation_id', 'uuid'], ['offer_id', 'uuid'], ['buyer_id', 'uuid'], ['recipient_id', 'uuid'], ['quantity', 'int'], ['created_at', 'timestamptz'], ['updated_at', 'timestamptz']], rows.orders);
  await insertRows(client, 'receipts', [['id', 'text'], ['order_id', 'uuid'], ['created_at', 'timestamptz']], rows.receipts);
  await replaySales(client, offers, rows.sales, now);
}

/** Insert the demo catalog, players and admin once. Returns `{ seeded: false }` when games already exist. */
export async function seedIfEmpty(pool: Pool, options: SeedOptions): Promise<{ seeded: boolean }> {
  const hashes = {
    player: await Promise.all(PLAYER_NAMES.map(() => hashPassword(options.playerPassword))),
    admin: await hashPassword(options.adminPassword),
  };
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [SEED_LOCK_KEY]);
    const existing = await client.query('SELECT 1 FROM games LIMIT 1');
    if (existing.rowCount !== 0) {
      await client.query('ROLLBACK');
      return { seeded: false };
    }
    await insertSeed(client, options, hashes);
    await client.query('COMMIT');
    return { seeded: true };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} must be set to seed the demo logins`);
  return value;
}

// Run directly: `node dist/db/seed.js`.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const pool = createPool(loadDbConfig(process.env));
  try {
    const result = await seedIfEmpty(pool, { now: systemNow(), playerPassword: requiredEnv('SEED_PLAYER_PASSWORD'), adminPassword: requiredEnv('SEED_ADMIN_PASSWORD') });
    console.log(result.seeded ? 'seed: inserted demo catalog, players and admin' : 'seed: skipped, data already present');
  } finally {
    await pool.end();
  }
}
