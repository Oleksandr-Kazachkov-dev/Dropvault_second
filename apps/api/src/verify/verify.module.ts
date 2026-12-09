import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { VerifyController } from './verify.controller.js';
import { VerifyService } from './verify.service.js';

@Module({
  imports: [AuthModule],
  controllers: [VerifyController],
  providers: [VerifyService],
})
export class VerifyModule {}
