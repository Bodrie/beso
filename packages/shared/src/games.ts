import * as z from 'zod/mini';
import { uuidSchema } from './common.js';
import { apiErrorSchema } from './errors.js';
import { cursorQuerySchema, paginatedSchema } from './pagination.js';
import { userSummarySchema } from './users.js';

/**
 * Turn-based games between two members (ADR 0032): what a game is, whatever is played. An entry
 * of its own (`@beso/shared/games`), so the web loads it with the games screens and not with
 * the first paint; the rules of each game are an entry apiece (`@beso/shared/chess`), since a
 * list of games needs none of them.
 */
export const GAME_TYPES = ['chess'] as const;
export const gameTypeSchema = z.enum(GAME_TYPES);
export type GameType = z.infer<typeof gameTypeSchema>;

/** How a game is called in a sentence ("a game of chess"). */
export const GAME_NAMES: Record<GameType, string> = { chess: 'chess' };

/**
 * `invited`: one member asked, the other has not answered. `active`: being played. `finished`:
 * it has a result. `declined`: the invitation was refused. `cancelled`: it never counted, the
 * invitation was taken back or ran out, or the game was given up before both had moved.
 */
export const GAME_STATUSES = ['invited', 'active', 'finished', 'declined', 'cancelled'] as const;
export const gameStatusSchema = z.enum(GAME_STATUSES);
export type GameStatus = z.infer<typeof gameStatusSchema>;

/** `correspondence`: days for every move. `live`: a clock for each player, both at the board. */
export const GAME_MODES = ['correspondence', 'live'] as const;
export const gameModeSchema = z.enum(GAME_MODES);
export type GameMode = z.infer<typeof gameModeSchema>;

/** Who may watch: anyone, the people who follow one of the players, or the two of them alone. */
export const GAME_VISIBILITIES = ['public', 'followers', 'players'] as const;
export const gameVisibilitySchema = z.enum(GAME_VISIBILITIES);
export type GameVisibility = z.infer<typeof gameVisibilitySchema>;

/** The seat that moves first is 0 (white, in chess). */
export const seatSchema = z.union([z.literal(0), z.literal(1)]);
export type Seat = z.infer<typeof seatSchema>;
export const otherSeat = (seat: Seat): Seat => (seat === 0 ? 1 : 0);

const DAY = 24 * 60 * 60;

/**
 * The paces a game can be played at. Correspondence: `baseSeconds` for every single move.
 * Live: `baseSeconds` on each player's clock for the whole game, `incrementSeconds` added after
 * each of their moves. A game keeps the numbers, so a pace can be added or dropped here without
 * touching the games that are being played.
 */
export const GAME_PACES = {
  'days-1': { mode: 'correspondence', baseSeconds: DAY, incrementSeconds: 0 },
  'days-3': { mode: 'correspondence', baseSeconds: 3 * DAY, incrementSeconds: 0 },
  'days-7': { mode: 'correspondence', baseSeconds: 7 * DAY, incrementSeconds: 0 },
  'live-5-0': { mode: 'live', baseSeconds: 5 * 60, incrementSeconds: 0 },
  'live-10-5': { mode: 'live', baseSeconds: 10 * 60, incrementSeconds: 5 },
  'live-15-10': { mode: 'live', baseSeconds: 15 * 60, incrementSeconds: 10 },
} as const satisfies Record<
  string,
  { mode: GameMode; baseSeconds: number; incrementSeconds: number }
>;
export type GamePace = keyof typeof GAME_PACES;
export const GAME_PACE_KEYS = [
  'days-1',
  'days-3',
  'days-7',
  'live-5-0',
  'live-10-5',
  'live-15-10',
] as const satisfies readonly GamePace[];
export const DEFAULT_GAME_PACE: GamePace = 'days-3';

/** "3 days a move", "10 min + 5 s": a pace in words, from the numbers a game keeps. */
export function paceLabel(pace: {
  mode: GameMode;
  baseSeconds: number;
  incrementSeconds: number;
}): string {
  if (pace.mode === 'correspondence') {
    const days = Math.round(pace.baseSeconds / DAY);
    return days === 1 ? '1 day a move' : `${days} days a move`;
  }
  const minutes = Math.round(pace.baseSeconds / 60);
  return pace.incrementSeconds > 0
    ? `${minutes} min + ${pace.incrementSeconds} s`
    : `${minutes} min`;
}

/**
 * A live game is given up as never played when a player lets this long pass before their first
 * move: a clock only starts once its owner has moved, so somebody has to be there.
 */
export const LIVE_FIRST_MOVE_SECONDS = 5 * 60;
/** An invitation nobody answered is taken back after this long. */
export const GAME_INVITE_LIFETIME_SECONDS: Record<GameMode, number> = {
  correspondence: 7 * DAY,
  live: 15 * 60,
};
/** Invitations a member can have waiting for an answer at once. */
export const GAME_OPEN_INVITES_MAX = 20;
/** Games a member can have under way at once. */
export const GAME_ACTIVE_MAX = 50;

/**
 * Why a game ended. With a winner: `checkmate`, `resignation`, `timeout`. Without one:
 * `stalemate`, `agreement` (a draw both accepted), `repetition` (the same position three
 * times), `material` (neither side can mate any more), `fifty-moves`, and `timeout` again when
 * the side with time left could never have won.
 */
export const GAME_END_REASONS = [
  'checkmate',
  'resignation',
  'timeout',
  'stalemate',
  'agreement',
  'repetition',
  'material',
  'fifty-moves',
] as const;
export const gameEndReasonSchema = z.enum(GAME_END_REASONS);
export type GameEndReason = z.infer<typeof gameEndReasonSchema>;

export const gameEndSchema = z.object({
  winner: z.nullable(seatSchema),
  reason: gameEndReasonSchema,
});
export type GameEnd = z.infer<typeof gameEndSchema>;

/**
 * What a game is to the referee: a position in the game's own notation and the moves that led
 * to it. The moves matter to the rules (a position repeated three times is a draw in chess), so
 * a move is always judged on the whole record, never on the position alone.
 */
export type GameRecord = { position: string; moves: readonly string[] };

export type PlayResult =
  | {
      ok: true;
      position: string;
      /** The move as the record keeps it (SAN in chess), whatever notation it came in. */
      notation: string;
      end: GameEnd | null;
    }
  | { ok: false; error: string };

/**
 * The rules of one game as pure functions over plain data, so the browser can show what is
 * legal and the server referees with the same code. A new game is one of these.
 */
export type GameRules = {
  /** The position a game starts from. */
  start(): string;
  /** Whose move it is. */
  turn(position: string): Seat;
  /** The record after `move` by `seat`, or why it cannot be played. */
  play(record: GameRecord, move: string, seat: Seat): PlayResult;
  /** What `seat` running out of time means: a loss, or a draw where the other could never win. */
  outOfTime(position: string, seat: Seat): GameEnd;
};

export const gamePlayerSchema = z.object({ seat: seatSchema, user: userSummarySchema });
export type GamePlayer = z.infer<typeof gamePlayerSchema>;

/** A move as the record keeps it; `spentMs` is the time it took, in a live game. */
export const gameMoveSchema = z.object({
  ply: z.int().check(z.nonnegative()),
  seat: seatSchema,
  notation: z.string(),
  spentMs: z.nullable(z.int().check(z.nonnegative())),
  at: z.iso.datetime(),
});
export type GameMove = z.infer<typeof gameMoveSchema>;

/**
 * A game as a list shows it. `players` is in seat order. `mySeat` is the viewer's, null for
 * someone watching. `turn` is set while the game is played. `deadlineAt` is when the player to
 * move runs out of time (or, before a live player's first move, when the game is given up).
 */
export const gameSummarySchema = z.object({
  id: z.uuid(),
  type: gameTypeSchema,
  status: gameStatusSchema,
  mode: gameModeSchema,
  baseSeconds: z.int(),
  incrementSeconds: z.int(),
  visibility: gameVisibilitySchema,
  players: z.tuple([gamePlayerSchema, gamePlayerSchema]),
  /** Who asked for the game: the other one answers the invitation. */
  createdById: z.uuid(),
  mySeat: z.nullable(seatSchema),
  position: z.string(),
  moveCount: z.int().check(z.nonnegative()),
  turn: z.nullable(seatSchema),
  deadlineAt: z.nullable(z.iso.datetime()),
  result: z.nullable(gameEndSchema),
  createdAt: z.iso.datetime(),
  startedAt: z.nullable(z.iso.datetime()),
  finishedAt: z.nullable(z.iso.datetime()),
  /** The last move, or the start: what the lists are ordered by. */
  lastMoveAt: z.nullable(z.iso.datetime()),
});
export type GameSummary = z.infer<typeof gameSummarySchema>;

/**
 * The clocks of a live game: what each seat had left when the last move was made, and since
 * when the clock of the player to move has been running (null before that player's first move,
 * and once the game is over). The browser counts down from these; the server keeps no timer.
 */
export const gameClocksSchema = z.object({
  remainingMs: z.tuple([z.int(), z.int()]),
  runningSince: z.nullable(z.iso.datetime()),
  /**
   * The server's own time when this was read. A browser's clock may be seconds or minutes off,
   * and a countdown must not be: it counts from the difference to this.
   */
  asOf: z.iso.datetime(),
});
export type GameClocks = z.infer<typeof gameClocksSchema>;

/** A game with its record, as its page shows it. */
export const gameSchema = z.extend(gameSummarySchema, {
  moves: z.array(gameMoveSchema),
  clocks: z.nullable(gameClocksSchema),
  /** The seat that offered a draw the other has not answered. */
  drawOfferedBy: z.nullable(seatSchema),
  /** The game this one is the rematch of, and the rematch that followed it. */
  rematchOfId: z.nullable(z.uuid()),
  rematchId: z.nullable(z.uuid()),
  /** How many members who are not playing have the game open right now. */
  watchers: z.int().check(z.nonnegative()),
});
export type Game = z.infer<typeof gameSchema>;

export const gameListSchema = paginatedSchema(gameSummarySchema);
export type GameList = z.infer<typeof gameListSchema>;

/**
 * `POST /games`: an invitation. `plays` is the seat the inviter takes ("first" is white in
 * chess); left out, a coin decides.
 */
export const createGameSchema = z.object({
  type: z._default(gameTypeSchema, 'chess'),
  opponentId: uuidSchema,
  pace: z._default(z.enum(GAME_PACE_KEYS), DEFAULT_GAME_PACE),
  visibility: z._default(gameVisibilitySchema, 'followers'),
  plays: z._default(z.enum(['first', 'second', 'random']), 'random'),
});
export type CreateGameInput = z.input<typeof createGameSchema>;
export type CreateGameData = z.output<typeof createGameSchema>;

/**
 * `POST /games/:id/moves`. `ply` is the number of moves already made, as the sender saw it: a
 * move sent twice, or by both tabs at once, finds the count moved on and is a 409. `move` is in
 * the game's notation; chess takes SAN ("Nf3", "exd5", "O-O") and squares ("g1f3", "e7e8q").
 */
export const playMoveSchema = z.object({
  ply: z.int().check(z.nonnegative()),
  move: z.string().check(z.trim(), z.minLength(2, 'Enter a move'), z.maxLength(12)),
});
export type PlayMoveInput = z.infer<typeof playMoveSchema>;

/**
 * `GET /games`: the viewer's games. `open` is everything that waits for someone (invitations
 * both ways and games being played), in one answer; `finished` is paged, the newest first.
 */
export const gamesQuerySchema = z.object({
  ...cursorQuerySchema.shape,
  status: z._default(z.enum(['open', 'finished']), 'open'),
});
export type GamesQuery = z.output<typeof gamesQuerySchema>;

/** The socket's side of games; the names live here so the first paint carries none of it. */
export const GAME_SOCKET_EVENTS = {
  /** client → server with ack: GameRef → GameWatchAck. The socket is told about this game. */
  watch: 'game:watch',
  /** client → server, no ack: GameRef. */
  unwatch: 'game:unwatch',
  /** server → client (the players, and whoever watches): GameRef; read the game again. */
  update: 'game:update',
  /** server → client (whoever has the game open): GameWatchers. */
  watchers: 'game:watchers',
} as const;

export const gameRefSchema = z.object({ gameId: uuidSchema });
export type GameRef = z.infer<typeof gameRefSchema>;

export const gameWatchersSchema = z.object({
  gameId: z.uuid(),
  count: z.int().check(z.nonnegative()),
});
export type GameWatchers = z.infer<typeof gameWatchersSchema>;

export const gameWatchAckSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), watchers: z.int().check(z.nonnegative()) }),
  z.object({ ok: z.literal(false), error: apiErrorSchema }),
]);
export type GameWatchAck = z.infer<typeof gameWatchAckSchema>;

/** How a finished game went for one seat. */
export type GameOutcome = 'won' | 'lost' | 'drawn';
export function outcomeFor(result: GameEnd, seat: Seat): GameOutcome {
  if (result.winner === null) return 'drawn';
  return result.winner === seat ? 'won' : 'lost';
}

/**
 * The time left on a live clock at `now` (the server's time, see `asOf`): what the seat had at
 * the last move, less what has run since if it is that seat's clock that is running. Never
 * below zero.
 */
export function clockAt(
  clocks: Pick<GameClocks, 'remainingMs' | 'runningSince'>,
  seat: Seat,
  turn: Seat | null,
  now: number,
): number {
  const left = clocks.remainingMs[seat];
  if (turn !== seat || clocks.runningSince === null) return Math.max(0, left);
  return Math.max(0, left - (now - Date.parse(clocks.runningSince)));
}
