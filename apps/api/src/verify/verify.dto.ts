import { IsInt, IsString, Matches, Max, Min } from 'class-validator';
import { MAX_OFFSET_MS } from '../clock/clock.service.js';

export class CreatePlayersDto {
  @IsInt()
  @Min(1)
  @Max(600)
  count!: number;

  /** Usernames become `<prefix>-1` to `<prefix>-<count>`; lower-case so they satisfy the users table check. */
  @IsString()
  @Matches(/^[a-z][a-z0-9-]{0,40}$/)
  prefix!: string;
}

export class SetClockDto {
  @IsInt()
  @Min(0)
  @Max(MAX_OFFSET_MS)
  offsetMs!: number;
}

export class AdvanceClockDto {
  @IsInt()
  @Min(0)
  @Max(MAX_OFFSET_MS)
  ms!: number;
}
