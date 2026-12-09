import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { Roles, RolesGuard } from '../auth/roles.guard.js';
import { SessionGuard } from '../auth/session.guard.js';
import type { SessionUser } from '../auth/session-user.js';
import { CreateReservationDto, MyReservationsQuery } from './dto.js';
import { ReservationsService, type ReservationView } from './reservations.service.js';

/** The player is always the session user. Ownership is checked in the service, not trusted from the client. */
@Controller()
@UseGuards(SessionGuard)
export class ReservationsController {
  constructor(private readonly reservations: ReservationsService) {}

  @Post('offers/:offerId/reservations')
  @UseGuards(RolesGuard)
  @Roles('player')
  reserve(@CurrentUser() user: SessionUser, @Param('offerId', ParseUUIDPipe) offerId: string, @Body() body: CreateReservationDto): Promise<ReservationView> {
    return this.reservations.reserve(user, offerId, body);
  }

  @Get('reservations/:id')
  one(@CurrentUser() user: SessionUser, @Param('id', ParseUUIDPipe) id: string): Promise<ReservationView> {
    return this.reservations.get(user, id);
  }

  @Get('me/reservations')
  mine(@CurrentUser() user: SessionUser, @Query() query: MyReservationsQuery): Promise<ReservationView[]> {
    return this.reservations.listActive(user, query.offerId);
  }
}
