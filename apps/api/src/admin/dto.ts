import { Transform } from 'class-transformer';
import { IsIn, IsInt, IsISO8601, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { CATEGORIES, INSTANT_WITH_ZONE } from '../catalog/dto.js';
import { DROP_STATES, type DropState } from '../catalog/drop-state.js';
import type { PaymentStatus } from '../payments/payment-state.js';

export const MAX_PRICE_CENTS = 1_000_000;
export const MAX_POOLED_QUANTITY = 100_000;
export const MAX_NUMBERED_QUANTITY = 10_000;
export const MAX_PER_PLAYER_LIMIT = 100;
export const STOCK_TYPES = ['pooled', 'numbered'] as const;
const PAYMENT_STATUSES: readonly PaymentStatus[] = ['pending', 'succeeded', 'failed', 'refund_required'];

const trimmed = ({ value }: { value: unknown }): unknown => (typeof value === 'string' ? value.trim() : value);

/** A new drop. The stock counters are never taken from the client: `quantity` becomes `stock`, the rest start at zero. */
export class CreateDropDto {
  @IsUUID('all')
  gameId!: string;

  @Transform(trimmed)
  @IsString()
  @MinLength(3)
  @MaxLength(80)
  name!: string;

  @IsIn(CATEGORIES)
  category!: (typeof CATEGORIES)[number];

  /** Cents, as everywhere in the api. */
  @IsInt()
  @Min(1)
  @Max(MAX_PRICE_CENTS)
  priceCents!: number;

  @IsIn(STOCK_TYPES)
  stockType!: (typeof STOCK_TYPES)[number];

  /** At most 100,000 for pooled stock; the lower limit for numbered stock depends on `stockType` and is checked by the service. */
  @IsInt()
  @Min(1)
  @Max(MAX_POOLED_QUANTITY)
  quantity!: number;

  @IsISO8601({ strict: true })
  @Matches(INSTANT_WITH_ZONE, { message: 'opensAt must include a time zone, for example Z' })
  opensAt!: string;

  @IsISO8601({ strict: true })
  @Matches(INSTANT_WITH_ZONE, { message: 'endsAt must include a time zone, for example Z' })
  endsAt!: string;

  @IsInt()
  @Min(1)
  @Max(MAX_PER_PLAYER_LIMIT)
  perPlayerLimit!: number;
}

export class ListDropsQuery {
  @IsOptional()
  @IsIn(DROP_STATES)
  state?: DropState;
}

export class ListPaymentsQuery {
  @IsOptional()
  @IsUUID('all')
  offerId?: string;

  @IsOptional()
  @IsIn(PAYMENT_STATUSES)
  status?: PaymentStatus;
}
