import { IsIn, IsInt, IsISO8601, IsString, IsUUID, Length, Matches, Max, Min } from 'class-validator';
import type { WebhookEventType } from './payment-state.js';

/** The webhook body, checked only after its signature has been verified. Unknown properties are rejected. */
export class WebhookEventDto {
  @IsString()
  @Length(1, 128)
  eventId!: string;

  @IsUUID('all')
  paymentId!: string;

  @IsIn(['payment.succeeded', 'payment.failed'])
  type!: WebhookEventType;

  @IsInt()
  @Min(1)
  @Max(100_000_000)
  amountCents!: number;

  /** Any ISO 4217-shaped code is accepted here; a code that differs from the payment's is recorded as a mismatch, not rejected. */
  @Matches(/^[A-Z]{3}$/)
  currency!: string;

  @IsISO8601({ strict: true })
  occurredAt!: string;
}
