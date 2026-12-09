import type { Request } from 'express';

export type Role = 'player' | 'admin';

export interface SessionUser {
  id: string;
  username: string;
  role: Role;
}

/** A request after SessionGuard: the player or admin comes from the session, never from the request body. */
export interface AuthenticatedRequest extends Request {
  user?: SessionUser;
}
