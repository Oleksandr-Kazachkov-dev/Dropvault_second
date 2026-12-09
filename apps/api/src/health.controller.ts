import { Controller, Get } from '@nestjs/common';
import { RawResponse } from './http/response-envelope.interceptor.js';

/** Liveness probe for Docker. Raw body, not wrapped in `{ data }`. */
@RawResponse()
@Controller('health')
export class HealthController {
  @Get()
  check(): { status: 'ok' } {
    return { status: 'ok' };
  }
}
