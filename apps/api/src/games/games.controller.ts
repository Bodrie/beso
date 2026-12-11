import { Body, Controller, Delete, Get, Param, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Paginated } from '@beso/shared';
import type { Game, GameSummary } from '@beso/shared/games';
import { ZodResponse } from 'nestjs-zod';
import type { AuthUser } from '../auth/auth.types.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { IdParamDto } from '../common/params.dto.js';
import { CreateGameDto, GameDto, GameListDto, GamesQueryDto, PlayMoveDto } from './games.dto.js';
import { GamesService } from './games.service.js';

/** A player at the board moves often; anything faster than this is not a person. */
const MOVES_PER_MINUTE = { default: { limit: 120, ttl: 60_000 } };

@ApiTags('games')
@Controller('games')
export class GamesController {
  constructor(private readonly games: GamesService) {}

  /** An invitation to a game; the other member answers it. */
  @Post()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ZodResponse({ status: 201, type: GameDto })
  invite(@CurrentUser() user: AuthUser, @Body() body: CreateGameDto): Promise<Game> {
    return this.games.invite(user.id, body);
  }

  /** The caller's games: what is open, or what is finished. */
  @Get()
  @ZodResponse({ status: 200, type: GameListDto })
  mine(
    @CurrentUser() user: AuthUser,
    @Query() query: GamesQueryDto,
  ): Promise<Paginated<GameSummary>> {
    return this.games.listMine(user.id, query);
  }

  /** Games being played that the caller may watch. Declared before `:id`. */
  @Get('watch')
  @ZodResponse({ status: 200, type: GameListDto })
  watch(@CurrentUser() user: AuthUser): Promise<Paginated<GameSummary>> {
    return this.games.watchable(user.id);
  }

  @Get(':id')
  @ZodResponse({ status: 200, type: GameDto })
  get(@CurrentUser() user: AuthUser, @Param() params: IdParamDto): Promise<Game> {
    return this.games.get(user.id, params.id);
  }

  @Post(':id/accept')
  @ZodResponse({ status: 200, type: GameDto })
  accept(@CurrentUser() user: AuthUser, @Param() params: IdParamDto): Promise<Game> {
    return this.games.accept(user.id, params.id);
  }

  /** The invited member's no, or the inviter taking the invitation back. */
  @Delete(':id/invitation')
  @ZodResponse({ status: 200, type: GameDto })
  refuse(@CurrentUser() user: AuthUser, @Param() params: IdParamDto): Promise<Game> {
    return this.games.refuse(user.id, params.id);
  }

  @Post(':id/moves')
  @Throttle(MOVES_PER_MINUTE)
  @ZodResponse({ status: 201, type: GameDto })
  move(
    @CurrentUser() user: AuthUser,
    @Param() params: IdParamDto,
    @Body() body: PlayMoveDto,
  ): Promise<Game> {
    return this.games.move(user.id, params.id, body);
  }

  @Post(':id/resign')
  @ZodResponse({ status: 200, type: GameDto })
  resign(@CurrentUser() user: AuthUser, @Param() params: IdParamDto): Promise<Game> {
    return this.games.resign(user.id, params.id);
  }

  /** Offers a draw, or takes the one the other player offered. */
  @Post(':id/draw')
  @ZodResponse({ status: 200, type: GameDto })
  offerDraw(@CurrentUser() user: AuthUser, @Param() params: IdParamDto): Promise<Game> {
    return this.games.offerDraw(user.id, params.id);
  }

  /** Declines the other player's offer, or withdraws one's own. */
  @Delete(':id/draw')
  @ZodResponse({ status: 200, type: GameDto })
  clearDraw(@CurrentUser() user: AuthUser, @Param() params: IdParamDto): Promise<Game> {
    return this.games.clearDraw(user.id, params.id);
  }

  /** The clock of the player to move has run out, says the caller; the stored times decide. */
  @Post(':id/claim-timeout')
  @Throttle(MOVES_PER_MINUTE)
  @ZodResponse({ status: 200, type: GameDto })
  claimTimeout(@CurrentUser() user: AuthUser, @Param() params: IdParamDto): Promise<Game> {
    return this.games.claimTimeout(user.id, params.id);
  }

  /** The same again with the seats swapped: an invitation, or the yes to the other's. */
  @Post(':id/rematch')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ZodResponse({ status: 201, type: GameDto })
  rematch(@CurrentUser() user: AuthUser, @Param() params: IdParamDto): Promise<Game> {
    return this.games.rematch(user.id, params.id);
  }
}
