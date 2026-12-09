import { Controller, Get, Param, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { Roles, RolesGuard } from '../auth/roles.guard.js';
import { SessionGuard } from '../auth/session.guard.js';
import type { SessionUser } from '../auth/session-user.js';
import { type PurchaseView, PurchasesService, type ReceiptView } from './purchases.service.js';

/** The player is always the session user. The service filters by that id, so no other player's data is reachable. */
@Controller()
@UseGuards(SessionGuard)
export class PurchasesController {
  constructor(private readonly purchases: PurchasesService) {}

  @Get('me/purchases')
  @UseGuards(RolesGuard)
  @Roles('player')
  mine(@CurrentUser() user: SessionUser): Promise<PurchaseView[]> {
    return this.purchases.list(user.id);
  }

  @Get('receipts/:id')
  receipt(@CurrentUser() user: SessionUser, @Param('id') id: string): Promise<ReceiptView> {
    return this.purchases.receipt(user.id, id);
  }
}
