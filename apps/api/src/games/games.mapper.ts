import {
  type Game,
  type GameEnd,
  type GameSummary,
  type Seat,
  gameEndReasonSchema,
} from '@beso/shared/games';
import type { Prisma } from '../generated/prisma/client.js';
import { toUserSummary, userSummarySelect } from '../users/users.mapper.js';

export const gameSummarySelect = {
  id: true,
  type: true,
  status: true,
  mode: true,
  baseSeconds: true,
  incrementSeconds: true,
  visibility: true,
  createdById: true,
  firstPlayer: { select: userSummarySelect },
  secondPlayer: { select: userSummarySelect },
  position: true,
  moveCount: true,
  turnSeat: true,
  deadlineAt: true,
  firstClockMs: true,
  secondClockMs: true,
  drawOfferedBySeat: true,
  winnerId: true,
  endReason: true,
  rematchOfId: true,
  createdAt: true,
  startedAt: true,
  finishedAt: true,
  lastMoveAt: true,
} satisfies Prisma.GameSelect;

export const gameSelect = {
  ...gameSummarySelect,
  rematch: { select: { id: true } },
  moves: {
    orderBy: { ply: 'asc' },
    select: { ply: true, seat: true, notation: true, spentMs: true, createdAt: true },
  },
} satisfies Prisma.GameSelect;

export type GameSummaryRow = Prisma.GameGetPayload<{ select: typeof gameSummarySelect }>;
export type GameRow = Prisma.GameGetPayload<{ select: typeof gameSelect }>;

/** The columns hold 0 or 1; anything else would be a row nobody wrote. */
export const seatOf = (value: number | null): Seat | null =>
  value === 0 || value === 1 ? value : null;

const iso = (date: Date | null): string | null => (date === null ? null : date.toISOString());

function resultOf(row: GameSummaryRow): GameEnd | null {
  if (row.status !== 'finished') return null;
  const reason = gameEndReasonSchema.safeParse(row.endReason);
  return {
    winner: row.winnerId === null ? null : row.winnerId === row.firstPlayer.id ? 0 : 1,
    // A finished game always has one; a row that lost it reads as the plainest draw.
    reason: reason.success ? reason.data : 'agreement',
  };
}

/** `viewerId` is whom the game is read for: their seat, if they are playing. */
export function toGameSummary(
  row: GameSummaryRow,
  assetsBase: string,
  viewerId: string,
): GameSummary {
  return {
    id: row.id,
    type: row.type,
    status: row.status,
    mode: row.mode,
    baseSeconds: row.baseSeconds,
    incrementSeconds: row.incrementSeconds,
    visibility: row.visibility,
    players: [
      { seat: 0, user: toUserSummary(row.firstPlayer, assetsBase) },
      { seat: 1, user: toUserSummary(row.secondPlayer, assetsBase) },
    ],
    createdById: row.createdById,
    mySeat: viewerId === row.firstPlayer.id ? 0 : viewerId === row.secondPlayer.id ? 1 : null,
    position: row.position,
    moveCount: row.moveCount,
    turn: row.status === 'active' ? seatOf(row.turnSeat) : null,
    deadlineAt: row.status === 'active' ? iso(row.deadlineAt) : null,
    result: resultOf(row),
    createdAt: row.createdAt.toISOString(),
    startedAt: iso(row.startedAt),
    finishedAt: iso(row.finishedAt),
    lastMoveAt: iso(row.lastMoveAt),
  };
}

/**
 * The game with its record. A live game's clocks are what each seat had at the last move; the
 * one of the player to move runs since then, once both have made their first move.
 */
export function toGame(row: GameRow, assetsBase: string, viewerId: string, watchers: number): Game {
  const running = row.status === 'active' && row.moveCount >= 2;
  return {
    ...toGameSummary(row, assetsBase, viewerId),
    moves: row.moves.map((move) => ({
      ply: move.ply,
      seat: move.seat === 1 ? 1 : 0,
      notation: move.notation,
      spentMs: move.spentMs,
      at: move.createdAt.toISOString(),
    })),
    clocks:
      row.mode === 'live' && row.firstClockMs !== null && row.secondClockMs !== null
        ? {
            remainingMs: [row.firstClockMs, row.secondClockMs],
            runningSince: running ? iso(row.lastMoveAt) : null,
            asOf: new Date().toISOString(),
          }
        : null,
    drawOfferedBy: row.status === 'active' ? seatOf(row.drawOfferedBySeat) : null,
    rematchOfId: row.rematchOfId,
    rematchId: row.rematch?.id ?? null,
    watchers,
  };
}
