import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { ExpirySweeper } from './expiry.sweeper.js';
import { ReservationsController } from './reservations.controller.js';
import { ReservationsService } from './reservations.service.js';

@Module({
  imports: [AuthModule, InventoryModule],
  controllers: [ReservationsController],
  providers: [ReservationsService, ExpirySweeper],
  exports: [ReservationsService, ExpirySweeper],
})
export class ReservationsModule {}
