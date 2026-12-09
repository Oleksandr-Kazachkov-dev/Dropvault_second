import { Controller, Get, Param, ParseUUIDPipe, Query, UseGuards } from '@nestjs/common';
import { OptionalSessionGuard } from '../auth/optional-session.guard.js';
import { OptionalUser } from '../auth/current-user.decorator.js';
import type { SessionUser } from '../auth/session-user.js';
import { CatalogService, type GameView, type OfferPage, type OfferView, type UnitView } from './catalog.service.js';
import { ListOffersQuery, UnitsQuery } from './dto.js';

/** The list of games behind the catalog's game filter. Public, like the offers. */
@Controller('games')
export class GamesController {
  constructor(private readonly catalog: CatalogService) {}

  @Get()
  list(): Promise<GameView[]> {
    return this.catalog.games();
  }
}

/** Public reads. A session is optional and only changes the `mine` flag on serials. */
@Controller('offers')
export class CatalogController {
  constructor(private readonly catalog: CatalogService) {}

  @Get()
  list(@Query() query: ListOffersQuery): Promise<OfferPage> {
    return this.catalog.list(query);
  }

  @Get(':id')
  one(@Param('id', ParseUUIDPipe) id: string): Promise<OfferView & { serverNow: string }> {
    return this.catalog.get(id);
  }

  @Get(':id/units')
  @UseGuards(OptionalSessionGuard)
  units(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: UnitsQuery,
    @OptionalUser() user: SessionUser | undefined,
  ): Promise<{ units: UnitView[]; from: number; to: number; serverNow: string }> {
    return this.catalog.units(id, query, user);
  }
}
