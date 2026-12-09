import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsInt, IsISO8601, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';
import { DROP_STATES, type DropState } from './drop-state.js';

export const CATEGORIES = ['currency_pack', 'skin', 'bundle', 'battle_pass'] as const;
export const MAX_PAGE_SIZE = 100;
export const MAX_SERIAL_WINDOW = 500;

/** Accepts `?games=a&games=b` and `?games=a,b`. */
function toList({ value }: { value: unknown }): unknown {
  const parts = Array.isArray(value) ? value : typeof value === 'string' ? [value] : null;
  return parts ? parts.flatMap((part) => String(part).split(',')).filter((part) => part !== '') : value;
}

/** An ISO-8601 instant with an explicit zone, so the same text means the same moment on every server. */
export const INSTANT_WITH_ZONE = /(Z|[+-]\d{2}:\d{2})$/;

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
  priceMin?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  priceMax?: number;

  @IsOptional()
  @IsIn(DROP_STATES)
  state?: DropState;

  @IsOptional()
  @IsISO8601({ strict: true })
  @Matches(INSTANT_WITH_ZONE, { message: 'opensFrom must include a time zone, for example Z' })
  opensFrom?: string;

  @IsOptional()
  @IsISO8601({ strict: true })
  @Matches(INSTANT_WITH_ZONE, { message: 'opensTo must include a time zone, for example Z' })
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
  from?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  to?: number;
}
