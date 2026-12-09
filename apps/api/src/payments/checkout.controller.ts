import { Controller, Get, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { Roles, RolesGuard } from '../auth/roles.guard.js';
import { SessionGuard } from '../auth/session.guard.js';
import type { SessionUser } from '../auth/session-user.js';
import { type PaymentView, PaymentsService } from './payments.service.js';

/** The player is always the session user; the service checks that the reservation or payment is theirs. */
@Controller()
export class CheckoutController {
  constructor(private readonly payments: PaymentsService) {}

  @Post('reservations/:id/checkout')
  @UseGuards(SessionGuard, RolesGuard)
  @Roles('player')
  checkout(@CurrentUser() user: SessionUser, @Param('id', ParseUUIDPipe) id: string): Promise<{ paymentId: string; payUrl: string }> {
    return this.payments.checkout(user, id);
  }

  @Get('payments/:id')
  @UseGuards(SessionGuard)
  one(@CurrentUser() user: SessionUser, @Param('id', ParseUUIDPipe) id: string): Promise<PaymentView> {
    return this.payments.get(user, id);
  }
}
