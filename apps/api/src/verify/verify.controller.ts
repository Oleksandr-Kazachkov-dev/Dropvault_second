import { Body, Controller, Get, HttpCode, Post, Put, UseGuards } from '@nestjs/common';
import { Roles, RolesGuard } from '../auth/roles.guard.js';
import { SessionGuard } from '../auth/session.guard.js';
import { AdvanceClockDto, CreatePlayersDto, SetClockDto } from './verify.dto.js';
import { VerifyModeGuard } from './verify-mode.guard.js';
import { type ClockState, type TestPlayer, VerifyService } from './verify.service.js';

@Controller('admin/test')
@UseGuards(VerifyModeGuard, SessionGuard, RolesGuard)
@Roles('admin')
export class VerifyController {
  constructor(private readonly verify: VerifyService) {}

  @Post('players')
  createPlayers(@Body() dto: CreatePlayersDto): Promise<TestPlayer[]> {
    return this.verify.createPlayers(dto.prefix, dto.count);
  }

  @Get('clock')
  getClock(): Promise<ClockState> {
    return this.verify.clockState();
  }

  @Put('clock')
  setClock(@Body() dto: SetClockDto): Promise<ClockState> {
    return this.verify.setClockOffset(dto.offsetMs);
  }

  @Post('clock/advance')
  @HttpCode(200)
  advanceClock(@Body() dto: AdvanceClockDto): Promise<ClockState> {
    return this.verify.advanceClock(dto.ms);
  }
}
