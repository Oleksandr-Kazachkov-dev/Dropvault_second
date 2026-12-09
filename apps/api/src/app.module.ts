import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import { AdminModule } from './admin/admin.module.js';
import { AuthModule } from './auth/auth.module.js';
import { CatalogModule } from './catalog/catalog.module.js';
import { ClockModule } from './clock/clock.module.js';
import { GiftsModule } from './gifts/gifts.module.js';
import { PaymentsModule } from './payments/payments.module.js';
import { PurchasesModule } from './purchases/purchases.module.js';
import { ReservationsModule } from './reservations/reservations.module.js';
import { ConfigModule } from './config/app-config.js';
import { DatabaseModule } from './db/database.module.js';
import { HealthController } from './health.controller.js';
import { ApiExceptionFilter } from './http/api-exception.filter.js';
import { JsonOnlyGuard } from './http/json-only.guard.js';
import { ResponseEnvelopeInterceptor } from './http/response-envelope.interceptor.js';
import { createValidationPipe } from './http/validation.pipe.js';
import { VerifyModule } from './verify/verify.module.js';

@Module({
  imports: [ConfigModule, DatabaseModule, ClockModule, AuthModule, CatalogModule, ReservationsModule, PaymentsModule, PurchasesModule, GiftsModule, AdminModule, VerifyModule],
  controllers: [HealthController],
  providers: [
    { provide: APP_GUARD, useClass: JsonOnlyGuard },
    { provide: APP_FILTER, useClass: ApiExceptionFilter },
    { provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor },
    { provide: APP_PIPE, useFactory: createValidationPipe },
  ],
})
export class AppModule {}
