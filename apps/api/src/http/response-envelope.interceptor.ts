import { type CallHandler, type ExecutionContext, Injectable, type NestInterceptor, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { map, type Observable } from 'rxjs';

const RAW_RESPONSE_KEY = 'rawResponse';

/** Mark a controller or handler whose body must not be wrapped in `{ data }` (for example `/health`). */
export const RawResponse = (): ClassDecorator & MethodDecorator => SetMetadata(RAW_RESPONSE_KEY, true);

/** Wraps every successful body as `{ data: <body> }`. */
@Injectable()
export class ResponseEnvelopeInterceptor implements NestInterceptor {
  constructor(private readonly reflector: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const raw = this.reflector.getAllAndOverride<boolean | undefined>(RAW_RESPONSE_KEY, [context.getHandler(), context.getClass()]);
    return raw ? next.handle() : next.handle().pipe(map((data: unknown) => ({ data })));
  }
}
