import {
  type CreateGameInput,
  type Game,
  type GameList,
  gameListSchema,
  gameSchema,
} from '@beso/shared/games';
import { api } from './client';
import { type PageOptions, queryString } from './query';

/**
 * Games (ADR 0032). A module of its own that only the lazy games screens import, like the
 * schemas it reads with: nothing of it is on the first paint. Every change answers the game as
 * it is afterwards.
 */
export const fetchOpenGames = (signal?: AbortSignal): Promise<GameList> =>
  api.get('/games?status=open', gameListSchema, { signal });

export const fetchFinishedGames = ({ cursor, signal }: PageOptions): Promise<GameList> =>
  api.get(`/games${queryString({ status: 'finished', cursor })}`, gameListSchema, { signal });

export const fetchWatchableGames = (signal?: AbortSignal): Promise<GameList> =>
  api.get('/games/watch', gameListSchema, { signal });

export const fetchGame = (gameId: string, signal?: AbortSignal): Promise<Game> =>
  api.get(`/games/${gameId}`, gameSchema, { signal });

export const inviteToGame = (input: CreateGameInput): Promise<Game> =>
  api.post('/games', input, { schema: gameSchema });

export const acceptGame = (gameId: string): Promise<Game> =>
  api.post(`/games/${gameId}/accept`, undefined, { schema: gameSchema });

/** The invited member's no, or the inviter taking the invitation back. */
export const refuseGame = (gameId: string): Promise<Game> =>
  api.delete(`/games/${gameId}/invitation`, { schema: gameSchema });

export const playMove = (gameId: string, ply: number, move: string): Promise<Game> =>
  api.post(`/games/${gameId}/moves`, { ply, move }, { schema: gameSchema });

export const resignGame = (gameId: string): Promise<Game> =>
  api.post(`/games/${gameId}/resign`, undefined, { schema: gameSchema });

/** Offers a draw, or takes the one the other player offered. */
export const offerDraw = (gameId: string): Promise<Game> =>
  api.post(`/games/${gameId}/draw`, undefined, { schema: gameSchema });

/** Declines the other player's offer, or withdraws one's own. */
export const clearDraw = (gameId: string): Promise<Game> =>
  api.delete(`/games/${gameId}/draw`, { schema: gameSchema });

export const claimTimeout = (gameId: string): Promise<Game> =>
  api.post(`/games/${gameId}/claim-timeout`, undefined, { schema: gameSchema });

export const askRematch = (gameId: string): Promise<Game> =>
  api.post(`/games/${gameId}/rematch`, undefined, { schema: gameSchema });
