import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { Roles, RolesGuard } from '../auth/roles.guard.js';
import { SessionGuard } from '../auth/session.guard.js';
import { type DropView, AdminService, type PaymentView, type StockView } from './admin.service.js';
import { CreateDropDto, ListDropsQuery, ListPaymentsQuery } from './dto.js';

/** The back office. The role is checked on the server for every route; the UI hides nothing that this does not also refuse. */
@Controller('admin')
@UseGuards(SessionGuard, RolesGuard)
@Roles('admin')
export class AdminController {
  constructor(private readonly admin: AdminService) {}

  @Post('drops')
  createDrop(@Body() dto: CreateDropDto): Promise<DropView> {
    return this.admin.createDrop(dto);
  }

  @Get('drops')
  drops(@Query() query: ListDropsQuery): Promise<DropView[]> {
    return this.admin.drops({ state: query.state });
  }

  @Get('drops/:id/stock')
  stock(@Param('id', ParseUUIDPipe) id: string): Promise<StockView> {
    return this.admin.stock(id);
  }

  @Get('payments')
  payments(@Query() query: ListPaymentsQuery): Promise<PaymentView[]> {
    return this.admin.payments({ offerId: query.offerId, status: query.status });
  }
}
