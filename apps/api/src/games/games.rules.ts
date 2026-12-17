import { chessRules } from '@beso/shared/chess';
import type { GameRules, GameType } from '@beso/shared/games';

/** The referee of each game the engine knows (ADR 0032): a new game is one more line. */
export const RULES: Record<GameType, GameRules> = { chess: chessRules };
