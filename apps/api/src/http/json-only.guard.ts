import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { ApiError } from './api-error.js';

const STATE_CHANGING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const JSON_CONTENT_TYPE = /^application\/json\s*(;|$)/i;

/**
 * CSRF defence next to SameSite=Lax cookies: a state-changing request must declare
 * `Content-Type: application/json`. A plain HTML form cannot send that type, and a cross-origin
 * script that sets it triggers a CORS preflight, which this api does not allow.
 */
@Injectable()
export class JsonOnlyGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    if (STATE_CHANGING.has(request.method) && !JSON_CONTENT_TYPE.test(request.headers['content-type'] ?? '')) {
      throw new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Content-Type must be application/json');
    }
    return true;
  }
}
