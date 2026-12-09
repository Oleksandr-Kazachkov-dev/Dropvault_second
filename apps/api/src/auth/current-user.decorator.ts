import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import { ApiError } from '../http/api-error.js';
import type { AuthenticatedRequest, SessionUser } from './session-user.js';

/** The signed-in user if there is one, for routes behind OptionalSessionGuard. */
export const OptionalUser = createParamDecorator((_data: unknown, context: ExecutionContext): SessionUser | undefined => {
  return context.switchToHttp().getRequest<AuthenticatedRequest>().user;
});

/** The signed-in user. Player identity always comes from here, never from a request body. */
export const CurrentUser = createParamDecorator((_data: unknown, context: ExecutionContext): SessionUser => {
  const user = context.switchToHttp().getRequest<AuthenticatedRequest>().user;
  if (!user) throw new ApiError(401, 'UNAUTHENTICATED', 'Sign in required');
  return user;
});
