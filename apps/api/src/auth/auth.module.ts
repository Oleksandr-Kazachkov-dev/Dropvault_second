import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { OptionalSessionGuard } from './optional-session.guard.js';
import { RolesGuard } from './roles.guard.js';
import { SessionGuard } from './session.guard.js';

@Module({
  controllers: [AuthController],
  providers: [AuthService, SessionGuard, OptionalSessionGuard, RolesGuard],
  exports: [AuthService, SessionGuard, OptionalSessionGuard, RolesGuard],
})
export class AuthModule {}
