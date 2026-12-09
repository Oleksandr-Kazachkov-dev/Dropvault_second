import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsInt, IsISO8601, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';
import { DROP_STATES, type DropState } from './drop-state.js';

export const CATEGORIES = ['currency_pack', 'skin', 'bundle', 'battle_pass'] as const;
export const MAX_PAGE_SIZE = 100;
export const MAX_SERIAL_WINDOW = 500;
/** Largest value a 32-bit column holds; the SQL casts to `int`, so a bigger client number would be a 500 instead of a 400. */
export const MAX_INT4 = 2_147_483_647;

/** Accepts `?games=a&games=b` and `?games=a,b`. */
function toList({ value }: { value: unknown }): unknown {
  const parts = Array.isArray(value) ? value : typeof value === 'string' ? [value] : null;
  return parts ? parts.flatMap((part) => String(part).split(',')).filter((part) => part !== '') : value;
}

/**
 * An instant in the extended ISO-8601 form with an explicit zone, so the same text means the same moment on every
 * server and `new Date` reads it exactly as PostgreSQL does. A strict ISO-8601 check alone also accepts ordinal and
 * week dates, a leap second and year 0000, which `new Date` or the column then refuse; years run from 1000.
 */
export const INSTANT_WITH_ZONE = /^[1-9]\d{3}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d+)?)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/;
export const INSTANT_MESSAGE = 'must be a date and time with a time zone, for example 2026-12-10T10:00:00Z';

export class ListOffersQuery {
  @IsOptional()
  @Transform(toList)
  @IsArray()
  @ArrayMaxSize(10)
  @IsUUID('all', { each: true })
  games?: string[];

  @IsOptional()
  @IsIn(CATEGORIES)
  category?: (typeof CATEGORIES)[number];

  /** Prices are in cents. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_INT4)
  priceMin?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_INT4)
  priceMax?: number;

  @IsOptional()
  @IsIn(DROP_STATES)
  state?: DropState;

  @IsOptional()
  @IsISO8601({ strict: true })
  @Matches(INSTANT_WITH_ZONE, { message: `opensFrom ${INSTANT_MESSAGE}` })
  opensFrom?: string;

  @IsOptional()
  @IsISO8601({ strict: true })
  @Matches(INSTANT_WITH_ZONE, { message: `opensTo ${INSTANT_MESSAGE}` })
  opensTo?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_SIZE)
  pageSize?: number;
}

export class UnitsQuery {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_INT4)
  from?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_INT4)
  to?: number;
}
