import { Inject, Injectable } from '@nestjs/common';
import type { Pool } from 'pg';
import { ClockService } from '../clock/clock.service.js';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { PG_POOL } from '../db/database.module.js';
import { ApiError } from '../http/api-error.js';
import { hashPassword, verifyPassword } from './password.js';
import type { Role, SessionUser } from './session-user.js';
import { hashToken, newToken } from './token.js';

interface UserRow {
  id: string;
  username: string;
  role: Role;
  password_hash: string;
}

@Injectable()
export class AuthService {
  /** Checked for unknown usernames so a missing user costs the same time as a wrong password. */
  private dummyHash: Promise<string> | undefined;

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly clock: ClockService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** Check the password and open a session. Wrong user and wrong password give the same error. */
  async login(username: string, password: string): Promise<{ token: string; user: SessionUser }> {
    const found = await this.pool.query<UserRow>('SELECT id, username, role, password_hash FROM users WHERE username = $1::text', [username.trim().toLowerCase()]);
    const row = found.rows[0];
    this.dummyHash ??= hashPassword('dropvault-no-such-user');
    // An unknown user and an account with no usable password (verify-mode players carry a marker, not a hash) both
    // verify against the dummy hash, so every attempt costs one scrypt and the answer time does not say which names exist.
    const usable = row !== undefined && row.password_hash.startsWith('scrypt$');
    const passwordOk = await verifyPassword(password, usable ? row.password_hash : await this.dummyHash);
    if (!row || !usable || !passwordOk) throw new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid username or password');

    const token = newToken();
    const now = this.clock.systemNow();
    await this.pool.query(
      'INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES ($1::text, $2::uuid, $3::timestamptz, $4::timestamptz)',
      [hashToken(token), row.id, new Date(now.getTime() + this.config.sessionTtlMs).toISOString(), now.toISOString()],
    );
    return { token, user: { id: row.id, username: row.username, role: row.role } };
  }

  /** The user behind a session token, or null when the token is unknown or expired (judged by unshifted system time). */
  async authenticate(token: string): Promise<SessionUser | null> {
    const result = await this.pool.query<SessionUser>(
      `SELECT u.id, u.username, u.role FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1::text AND s.expires_at > $2::timestamptz`,
      [hashToken(token), this.clock.systemNow().toISOString()],
    );
    return result.rows[0] ?? null;
  }

  async logout(token: string): Promise<void> {
    await this.pool.query('DELETE FROM sessions WHERE token_hash = $1::text', [hashToken(token)]);
  }
}
