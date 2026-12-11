import { Module } from '@nestjs/common';
import { GameRoomsService } from './game-rooms.service.js';
import { GamesController } from './games.controller.js';
import { GamesService } from './games.service.js';

/**
 * Turn-based games (ADR 0032). It imports nobody's module: who is told about a game is the
 * business of the listeners (notifications, activities) and of the gateway, which import this
 * one for the rooms and the visibility check.
 */
@Module({
  controllers: [GamesController],
  providers: [GamesService, GameRoomsService],
  exports: [GamesService, GameRoomsService],
})
export class GamesModule {}
