import { Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { Roles, RolesGuard } from '../auth/roles.guard.js';
import { SessionGuard } from '../auth/session.guard.js';
import type { SessionUser } from '../auth/session-user.js';
import type { PurchaseView } from '../purchases/purchases.service.js';
import { ClaimGiftDto } from './dto.js';
import { GiftsService } from './gifts.service.js';

/** The claim works only for the signed-in recipient; the service never takes a recipient from the request. */
@Controller('gifts')
@UseGuards(SessionGuard, RolesGuard)
@Roles('player')
export class GiftsController {
  constructor(private readonly gifts: GiftsService) {}

  @Post('claim')
  @HttpCode(200)
  claim(@CurrentUser() user: SessionUser, @Body() body: ClaimGiftDto): Promise<{ claimedAt: string; purchase: PurchaseView }> {
    return this.gifts.claim(user, body.token);
  }
}
