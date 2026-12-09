import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { ApiError } from '../http/api-error.js';
import { AuthService } from './auth.service.js';
import type { AuthenticatedRequest } from './session-user.js';
import { readCookie, SESSION_COOKIE } from './token.js';

/** Requires a valid session cookie and puts the user on the request. 401 otherwise. */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(private readonly auth: AuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = readCookie(request.headers.cookie, SESSION_COOKIE);
    const user = token ? await this.auth.authenticate(token) : null;
    if (!user) throw new ApiError(401, 'UNAUTHENTICATED', 'Sign in required');
    request.user = user;
    return true;
  }
}
