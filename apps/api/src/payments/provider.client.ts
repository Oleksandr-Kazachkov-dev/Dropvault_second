import { Inject, Injectable, Logger } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { ApiError } from '../http/api-error.js';

export interface ProviderPayment {
  paymentId: string;
  amountCents: number;
  currency: string;
  returnUrl: string;
}

const TIMEOUT_MS = 5000;

const unavailable = (): ApiError => new ApiError(502, 'PAYMENT_PROVIDER_UNAVAILABLE', 'The payment provider is not available right now. Please try again.');

/** The api's only call to the payment provider. Never made while a database transaction or lock is held. */
@Injectable()
export class ProviderClient {
  private readonly logger = new Logger(ProviderClient.name);

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  /** Register a payment and get the page to send the buyer to. Registering the same payment again returns the same page. */
  async register(payment: ProviderPayment): Promise<{ payUrl: string }> {
    const base = this.config.paymentProviderUrl;
    if (!base) {
      this.logger.error('PAYMENT_PROVIDER_URL is not set');
      throw unavailable();
    }
    let response: Response;
    try {
      response = await fetch(`${base}/payments`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payment),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      this.logger.warn(`Provider unreachable: ${error instanceof Error ? error.name : 'unknown error'}`);
      throw unavailable();
    }
    if (!response.ok) {
      await response.body?.cancel();
      this.logger.warn(`Provider answered ${response.status} to a payment registration`);
      throw unavailable();
    }
    const body = (await response.json().catch(() => null)) as { payUrl?: unknown } | null;
    if (typeof body?.payUrl !== 'string' || !/^https?:\/\//i.test(body.payUrl)) {
      this.logger.warn('Provider answered without a usable payUrl');
      throw unavailable();
    }
    return { payUrl: body.payUrl };
  }
}
