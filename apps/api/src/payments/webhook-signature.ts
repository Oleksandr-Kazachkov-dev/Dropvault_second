import { createHmac, timingSafeEqual } from 'node:crypto';
import { type CanActivate, type ExecutionContext, Inject, Injectable, type RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import { ClockService } from '../clock/clock.service.js';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { ApiError } from '../http/api-error.js';

export const SIGNATURE_TOLERANCE_SECONDS = 300;
const HEADER_PATTERN = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/;

/**
 * Check `DropVault-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`.
 * The payment mock signs exactly this (apps/payment-mock/src/signing.ts); keep the two in step.
 * The comparison is constant-time and the timestamp must be within 300 seconds of now, in either direction.
 */
export function isValidSignature(secret: string, header: string | undefined, rawBody: Buffer, nowSeconds: number): boolean {
  const parts = header ? HEADER_PATTERN.exec(header) : null;
  if (!parts) return false;
  const [, timestamp, signature] = parts as unknown as [string, string, string];
  if (Math.abs(nowSeconds - Number(timestamp)) > SIGNATURE_TOLERANCE_SECONDS) return false;
  const expected = createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest();
  const given = Buffer.from(signature, 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Runs before body validation and before any database access, so an unsigned request costs nothing and writes nothing. */
@Injectable()
export class WebhookSignatureGuard implements CanActivate {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly clock: ClockService,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<RawBodyRequest<Request>>();
    const header = request.headers['dropvault-signature'];
    const secret = this.config.webhookSecret;
    // No secret configured means no webhook can be trusted: refuse all of them rather than accept any.
    const valid = secret !== undefined && request.rawBody !== undefined && typeof header === 'string' && isValidSignature(secret, header, request.rawBody, Math.floor(this.clock.systemNow().getTime() / 1000));
    if (!valid) throw new ApiError(401, 'INVALID_SIGNATURE', 'Invalid webhook signature');
    return true;
  }
}
