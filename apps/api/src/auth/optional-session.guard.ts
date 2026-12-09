import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { AuthService } from './auth.service.js';
import type { AuthenticatedRequest } from './session-user.js';
import { readCookie, SESSION_COOKIE } from './token.js';

/** For public routes that show a little more to a signed-in user. Never rejects: no or a bad session means anonymous. */
@Injectable()
export class OptionalSessionGuard implements CanActivate {
  constructor(private readonly auth: AuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = readCookie(request.headers.cookie, SESSION_COOKIE);
    const user = token ? await this.auth.authenticate(token) : null;
    if (user) request.user = user;
    return true;
  }
}
