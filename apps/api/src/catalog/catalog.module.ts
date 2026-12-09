import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { CatalogCache } from './catalog-cache.js';
import { CatalogController, GamesController } from './catalog.controller.js';
import { CatalogService } from './catalog.service.js';

@Module({
  imports: [AuthModule],
  controllers: [CatalogController, GamesController],
  providers: [CatalogService, CatalogCache],
  exports: [CatalogCache],
})
export class CatalogModule {}
