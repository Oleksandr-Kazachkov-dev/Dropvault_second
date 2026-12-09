import { type CanActivate, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';

/** Hides the test hooks entirely (404, not 403) unless VERIFY_MODE is on. Runs before any auth check. */
@Injectable()
export class VerifyModeGuard implements CanActivate {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  canActivate(): boolean {
    if (!this.config.verifyMode) throw new NotFoundException();
    return true;
  }
}
