import { IsString, Matches } from 'class-validator';

/** A claim token is 32 random bytes in base64url, which is exactly 43 characters. */
export class ClaimGiftDto {
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{43}$/, { message: 'token is not a valid claim token' })
  token!: string;
}
