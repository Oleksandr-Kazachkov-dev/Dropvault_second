import { IsString, Length } from 'class-validator';

export class LoginDto {
  @IsString()
  @Length(1, 64)
  username!: string;

  /** Capped so a huge password cannot be used to burn CPU in scrypt. */
  @IsString()
  @Length(1, 200)
  password!: string;
}
