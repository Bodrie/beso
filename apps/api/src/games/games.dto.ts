import {
  createGameSchema,
  gameListSchema,
  gameSchema,
  gamesQuerySchema,
  playMoveSchema,
} from '@beso/shared/games';
import { createZodDto } from 'nestjs-zod';

export class CreateGameDto extends createZodDto(createGameSchema) {}
export class PlayMoveDto extends createZodDto(playMoveSchema) {}
export class GamesQueryDto extends createZodDto(gamesQuerySchema) {}
export class GameDto extends createZodDto(gameSchema) {}
export class GameListDto extends createZodDto(gameListSchema) {}
