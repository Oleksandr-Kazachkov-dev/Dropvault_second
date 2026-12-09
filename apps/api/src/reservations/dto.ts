import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsInt, IsOptional, IsString, IsUUID, Length, Max, Min, ValidateIf } from 'class-validator';
import { MAX_INT4 } from '../catalog/dto.js';

/** The most units one reservation can hold (decision 3). The reservations table enforces the same range. */
export const MAX_QUANTITY = 10;

/**
 * "Absent" means the key is missing. `@IsOptional()` would also skip validation for JSON `null`, and the service
 * (which tests `=== undefined`) would then fail on it with a 500; with this, `null` is validated and refused as a 400.
 */
const absentOrValid = (): PropertyDecorator => ValidateIf((_body: unknown, value: unknown) => value !== undefined);

export class CreateReservationDto {
  /** Pooled stock needs it. Numbered stock may give it to take the lowest free serials. */
  @absentOrValid()
  @IsInt()
  @Min(1)
  @Max(MAX_QUANTITY)
  quantity?: number;

  /** Numbered stock only: the exact serials wanted. */
  @absentOrValid()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_QUANTITY)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(MAX_INT4, { each: true })
  serials?: number[];

  /** Gift: the username of another player who will own the units. */
  @absentOrValid()
  @IsString()
  @Length(1, 64)
  recipient?: string;
}

export class MyReservationsQuery {
  @IsOptional()
  @IsUUID('all')
  offerId?: string;
}
