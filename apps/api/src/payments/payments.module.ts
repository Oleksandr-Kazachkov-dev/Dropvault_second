import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { CheckoutController } from './checkout.controller.js';
import { PaymentsService } from './payments.service.js';
import { ProviderClient } from './provider.client.js';
import { WebhookController } from './webhook.controller.js';
import { WebhookSignatureGuard } from './webhook-signature.js';
import { WebhookService } from './webhook.service.js';

@Module({
  imports: [AuthModule, InventoryModule],
  controllers: [CheckoutController, WebhookController],
  providers: [PaymentsService, WebhookService, ProviderClient, WebhookSignatureGuard],
})
export class PaymentsModule {}
