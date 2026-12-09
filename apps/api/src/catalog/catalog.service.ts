import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Pool } from 'pg';
import type { SessionUser } from '../auth/session-user.js';
import { ClockService } from '../clock/clock.service.js';
import { PG_POOL } from '../db/database.module.js';
import { ApiError } from '../http/api-error.js';
import { CatalogCache, type StaticOfferRow } from './catalog-cache.js';
import { type ListOffersQuery, MAX_SERIAL_WINDOW, type UnitsQuery } from './dto.js';
import { dropState, type DropState } from './drop-state.js';

const DEFAULT_PAGE_SIZE = 24;
const STATE_RANK: Record<DropState, number> = { live: 0, upcoming: 1, sold_out: 2, ended: 3 };

export interface OfferView {
  id: string;
  name: string;
  game: { id: string; slug: string; name: string };
  category: string;
  priceCents: number;
  currency: 'USD';
  stockType: string;
  stock: number;
  available: number;
  reserved: number;
  sold: number;
  perPlayerLimit: number;
  opensAt: string;
  endsAt: string;
  state: DropState;
}

export interface GameView {
  id: string;
  slug: string;
  name: string;
}

export interface OfferPage {
  items: OfferView[];
  page: number;
  pageSize: number;
  total: number;
  serverNow: string;
}

export interface UnitView {
  serial: number;
  state: 'free' | 'reserved' | 'sold';
  mine: boolean;
}

/** The filters that decide which static rows match. State and paging are applied after the counters are known. */
interface StaticFilters {
  games: string[] | undefined;
  category: string | undefined;
  priceMin: number | undefined;
  priceMax: number | undefined;
  opensFrom: string | undefined;
  opensTo: string | undefined;
  q: string | undefined;
}

interface Counters {
  stock: number;
  reserved: number;
  sold: number;
  perPlayerLimit: number;
}

interface StaticRowRecord {
  id: string;
  name: string;
  game_id: string;
  game_slug: string;
  game_name: string;
  category: string;
  price_cents: number;
  stock_type: string;
  opens_at: Date;
  ends_at: Date;
}

function badRequest(message: string): ApiError {
  return new ApiError(400, 'VALIDATION_ERROR', message);
}

function normalize(query: ListOffersQuery): StaticFilters {
  if (query.priceMin !== undefined && query.priceMax !== undefined && query.priceMin > query.priceMax) throw badRequest('priceMin must not be greater than priceMax');
  const opensFrom = query.opensFrom === undefined ? undefined : new Date(query.opensFrom).toISOString();
  const opensTo = query.opensTo === undefined ? undefined : new Date(query.opensTo).toISOString();
  if (opensFrom !== undefined && opensTo !== undefined && opensFrom > opensTo) throw badRequest('opensFrom must not be after opensTo');
  const q = query.q?.trim();
  return {
    games: query.games && query.games.length > 0 ? [...new Set(query.games.map((id) => id.toLowerCase()))].sort() : undefined,
    category: query.category,
    priceMin: query.priceMin,
    priceMax: query.priceMax,
    opensFrom,
    opensTo,
    q: q ? q.toLowerCase() : undefined,
  };
}

function toStaticRow(record: StaticRowRecord): StaticOfferRow {
  return {
    id: record.id,
    name: record.name,
    gameId: record.game_id,
    gameSlug: record.game_slug,
    gameName: record.game_name,
    category: record.category,
    priceCents: record.price_cents,
    stockType: record.stock_type,
    opensAt: record.opens_at.toISOString(),
    endsAt: record.ends_at.toISOString(),
  };
}

function toView(row: StaticOfferRow, counters: Counters, now: Date): OfferView {
  return {
    id: row.id,
    name: row.name,
    game: { id: row.gameId, slug: row.gameSlug, name: row.gameName },
    category: row.category,
    priceCents: row.priceCents,
    currency: 'USD',
    stockType: row.stockType,
    stock: counters.stock,
    available: Math.max(0, counters.stock - counters.sold - counters.reserved),
    reserved: counters.reserved,
    sold: counters.sold,
    perPlayerLimit: counters.perPlayerLimit,
    opensAt: row.opensAt,
    endsAt: row.endsAt,
    state: dropState(now, new Date(row.opensAt), new Date(row.endsAt), counters.stock, counters.reserved, counters.sold),
  };
}

/** Live drops first, then upcoming (soonest first), sold out, ended (latest first). */
function byRelevance(a: OfferView, b: OfferView): number {
  const rank = STATE_RANK[a.state] - STATE_RANK[b.state];
  if (rank !== 0) return rank;
  const opens = Date.parse(a.opensAt) - Date.parse(b.opensAt);
  if (opens !== 0) return a.state === 'upcoming' ? opens : -opens;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

@Injectable()
export class CatalogService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly clock: ClockService,
    private readonly cache: CatalogCache,
  ) {}

  async list(query: ListOffersQuery): Promise<OfferPage> {
    const filters = normalize(query);
    const now = await this.clock.now();
    const rows = await this.staticRows(filters);
    const counters = await this.counters(rows.map((row) => row.id));

    const views = rows
      .flatMap((row) => {
        const live = counters.get(row.id);
        return live ? [toView(row, live, now)] : [];
      })
      .filter((view) => query.state === undefined || view.state === query.state)
      .sort(byRelevance);

    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? DEFAULT_PAGE_SIZE;
    return { items: views.slice((page - 1) * pageSize, page * pageSize), page, pageSize, total: views.length, serverNow: now.toISOString() };
  }

  /** Every game, for the catalog's game filter and the back office's create-drop form. */
  async games(): Promise<GameView[]> {
    const result = await this.pool.query<GameView>('SELECT id, slug, name FROM games ORDER BY name, id');
    return result.rows;
  }

  async get(id: string): Promise<OfferView & { serverNow: string }> {
    const now = await this.clock.now();
    const result = await this.pool.query<StaticRowRecord & { stock: number; reserved: number; sold: number; per_player_limit: number }>(
      `SELECT o.id, o.name, o.game_id, g.slug AS game_slug, g.name AS game_name, o.category, o.price_cents, o.stock_type, o.opens_at, o.ends_at,
              o.stock, o.reserved, o.sold, o.per_player_limit
       FROM offers o JOIN games g ON g.id = o.game_id WHERE o.id = $1::uuid`,
      [id],
    );
    const record = result.rows[0];
    if (!record) throw new ApiError(404, 'OFFER_NOT_FOUND', 'Offer not found');
    const counters = { stock: record.stock, reserved: record.reserved, sold: record.sold, perPlayerLimit: record.per_player_limit };
    return { ...toView(toStaticRow(record), counters, now), serverNow: now.toISOString() };
  }

  /** The serials from `from` to `to` of a numbered offer. `mine` marks serials the signed-in user currently holds (a live reservation), not ones already sold. */
  async units(id: string, query: UnitsQuery, user: SessionUser | undefined): Promise<{ units: UnitView[]; from: number; to: number; serverNow: string }> {
    const now = await this.clock.now();
    const offer = await this.pool.query<{ stock_type: string; stock: number }>('SELECT stock_type, stock FROM offers WHERE id = $1::uuid', [id]);
    const row = offer.rows[0];
    if (!row) throw new ApiError(404, 'OFFER_NOT_FOUND', 'Offer not found');
    if (row.stock_type !== 'numbered') throw badRequest('This offer has pooled stock and no serial numbers');

    const from = query.from ?? 1;
    const to = query.to ?? Math.min(row.stock, from + MAX_SERIAL_WINDOW - 1);
    if (to < from) throw badRequest('to must not be less than from');
    if (to - from + 1 > MAX_SERIAL_WINDOW) throw badRequest(`Ask for at most ${MAX_SERIAL_WINDOW} serials at a time`);

    const units = await this.pool.query<{ serial: number; status: UnitView['state']; mine: boolean }>(
      `SELECT u.serial, u.status, COALESCE(u.status = 'reserved' AND r.buyer_id = $4::uuid, false) AS mine
       FROM units u LEFT JOIN reservations r ON r.id = u.reservation_id
       WHERE u.offer_id = $1::uuid AND u.serial BETWEEN $2::int AND $3::int ORDER BY u.serial`,
      [id, from, to, user?.id ?? null],
    );
    return { units: units.rows.map((unit) => ({ serial: unit.serial, state: unit.status, mine: unit.mine })), from, to, serverNow: now.toISOString() };
  }

  /** Static rows for the filters: from the cache when present, otherwise from PostgreSQL and then cached. */
  private async staticRows(filters: StaticFilters): Promise<StaticOfferRow[]> {
    const key = await this.cache.keyFor(createHash('sha1').update(JSON.stringify(filters)).digest('hex'));
    const cached = await this.cache.getRows(key);
    if (cached) return cached;
    const rows = await this.queryStaticRows(filters);
    await this.cache.setRows(key, rows);
    return rows;
  }

  private async queryStaticRows(filters: StaticFilters): Promise<StaticOfferRow[]> {
    const search = filters.q === undefined ? null : `%${filters.q.replace(/[\\%_]/g, '\\$&')}%`;
    const result = await this.pool.query<StaticRowRecord>(
      `SELECT o.id, o.name, o.game_id, g.slug AS game_slug, g.name AS game_name, o.category, o.price_cents, o.stock_type, o.opens_at, o.ends_at
       FROM offers o JOIN games g ON g.id = o.game_id
       WHERE ($1::uuid[] IS NULL OR o.game_id = ANY($1::uuid[]))
         AND ($2::text IS NULL OR o.category = $2::text)
         AND ($3::int IS NULL OR o.price_cents >= $3::int)
         AND ($4::int IS NULL OR o.price_cents <= $4::int)
         AND ($5::timestamptz IS NULL OR o.opens_at >= $5::timestamptz)
         AND ($6::timestamptz IS NULL OR o.opens_at <= $6::timestamptz)
         AND ($7::text IS NULL OR o.name ILIKE $7::text ESCAPE '\\' OR g.name ILIKE $7::text ESCAPE '\\')
       ORDER BY o.id`,
      [filters.games ?? null, filters.category ?? null, filters.priceMin ?? null, filters.priceMax ?? null, filters.opensFrom ?? null, filters.opensTo ?? null, search],
    );
    return result.rows.map(toStaticRow);
  }

  /** Live counters for the matching offers, always read from PostgreSQL, never cached. */
  private async counters(ids: readonly string[]): Promise<Map<string, Counters>> {
    if (ids.length === 0) return new Map();
    const result = await this.pool.query<{ id: string; stock: number; reserved: number; sold: number; per_player_limit: number }>(
      'SELECT id, stock, reserved, sold, per_player_limit FROM offers WHERE id = ANY($1::uuid[])',
      [ids],
    );
    return new Map(result.rows.map((row) => [row.id, { stock: row.stock, reserved: row.reserved, sold: row.sold, perPlayerLimit: row.per_player_limit }]));
  }
}
