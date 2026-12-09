import { type CanActivate, type ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiError } from '../http/api-error.js';
import type { AuthenticatedRequest, Role } from './session-user.js';

const ROLES_KEY = 'roles';

/** The roles allowed on a controller or handler. Use after SessionGuard. */
export const Roles = (...roles: Role[]): ClassDecorator & MethodDecorator => SetMetadata(ROLES_KEY, roles);

/** Denies by default: a route guarded without a `@Roles(...)` list is closed to everyone. */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const allowed = this.reflector.getAllAndOverride<Role[] | undefined>(ROLES_KEY, [context.getHandler(), context.getClass()]);
    const user = context.switchToHttp().getRequest<AuthenticatedRequest>().user;
    if (!user || !allowed?.includes(user.role)) throw new ApiError(403, 'FORBIDDEN', 'You are not allowed to do this');
    return true;
  }
}
