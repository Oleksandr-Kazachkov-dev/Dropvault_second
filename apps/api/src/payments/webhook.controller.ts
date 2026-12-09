import { Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { WebhookEventDto } from './dto.js';
import { WebhookSignatureGuard } from './webhook-signature.js';
import { WebhookService } from './webhook.service.js';

/** Called by the payment provider, not by a browser: no session, only a signature. The signature guard runs before anything else. */
@Controller('webhooks')
export class WebhookController {
  constructor(private readonly webhooks: WebhookService) {}

  @Post('payment')
  @HttpCode(200)
  @UseGuards(WebhookSignatureGuard)
  async receive(@Body() event: WebhookEventDto): Promise<{ received: true }> {
    await this.webhooks.apply(event);
    return { received: true };
  }
}
