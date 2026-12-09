import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { PurchasesModule } from '../purchases/purchases.module.js';
import { GiftsController } from './gifts.controller.js';
import { GiftsService } from './gifts.service.js';
import { Mailer } from './mailer.js';

@Module({
  imports: [AuthModule, PurchasesModule],
  controllers: [GiftsController],
  providers: [GiftsService, Mailer],
  exports: [GiftsService],
})
export class GiftsModule {}
