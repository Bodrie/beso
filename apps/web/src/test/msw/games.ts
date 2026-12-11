import type { UserPrivate } from '@beso/shared';
import { chessRules } from '@beso/shared/chess';
import {
  GAME_PACES,
  type Game,
  type GamePace,
  type Seat,
  createGameSchema,
  otherSeat,
  playMoveSchema,
} from '@beso/shared/games';
import { HttpResponse, http } from 'msw/http';
import { summaryOf, testId } from '../fixtures';
import { API, apiError, unauthorized } from './auth';
import { mockDb } from './db';

type StoredGame = (typeof mockDb.games)[number];
let sequence = 0;

const param = (value: string | readonly string[] | undefined) =>
  (Array.isArray(value) ? value[0] : value) ?? '';
const notFound = () => apiError(404, 'NOT_FOUND', 'Game not found');
const conflict = (message: string) => apiError(409, 'CONFLICT', message);
const seatIn = (game: StoredGame, userId: string): Seat | null =>
  game.players[0].user.id === userId ? 0 : game.players[1].user.id === userId ? 1 : null;
const forViewer = (game: StoredGame, userId: string): Game => ({
  ...game,
  mySeat: seatIn(game, userId),
});

/**
 * A game in the fake API (ADR 0032), by default one being played by correspondence, white to
 * move. `moves` are played from the start with the real rules, so the position, whose turn it
 * is and a result on the board are what the record says.
 */
export function seedGame(
  white: UserPrivate,
  black: UserPrivate,
  overrides: Partial<StoredGame> & { played?: string[]; pace?: GamePace } = {},
): StoredGame {
  sequence += 1;
  const { played = [], pace = 'days-3', ...rest } = overrides;
  const started = Date.now() - 3_600_000;
  let position = chessRules.start();
  const moves: StoredGame['moves'] = [];
  let result: StoredGame['result'] = null;
  for (const move of played) {
    const seat = chessRules.turn(position);
    const step = chessRules.play(
      { position, moves: moves.map((item) => item.notation) },
      move,
      seat,
    );
    if (!step.ok) throw new Error(`seedGame: ${move}: ${step.error}`);
    position = step.position;
    result = step.end;
    moves.push({
      ply: moves.length,
      seat,
      notation: step.notation,
      spentMs: null,
      at: new Date(started + (moves.length + 1) * 60_000).toISOString(),
    });
  }
  const live = GAME_PACES[pace].mode === 'live';
  const game: StoredGame = {
    id: testId('game', sequence),
    type: 'chess',
    status: result ? 'finished' : 'active',
    mode: GAME_PACES[pace].mode,
    baseSeconds: GAME_PACES[pace].baseSeconds,
    incrementSeconds: GAME_PACES[pace].incrementSeconds,
    visibility: 'followers',
    players: [
      { seat: 0, user: summaryOf(white) },
      { seat: 1, user: summaryOf(black) },
    ],
    createdById: white.id,
    position,
    moveCount: moves.length,
    turn: result ? null : chessRules.turn(position),
    deadlineAt: result ? null : new Date(Date.now() + 2 * 86_400_000).toISOString(),
    result,
    createdAt: new Date(started - 60_000).toISOString(),
    startedAt: new Date(started).toISOString(),
    finishedAt: result ? new Date().toISOString() : null,
    lastMoveAt: new Date(started + moves.length * 60_000).toISOString(),
    moves,
    clocks: live
      ? {
          remainingMs: [GAME_PACES[pace].baseSeconds * 1000, GAME_PACES[pace].baseSeconds * 1000],
          runningSince: null,
          asOf: new Date().toISOString(),
        }
      : null,
    drawOfferedBy: null,
    rematchOfId: null,
    rematchId: null,
    watchers: 0,
    ...rest,
  };
  mockDb.games.push(game);
  return game;
}

/** The stored game for a request by one of its players; what the handler answers otherwise. */
function mine(gameId: string): { game: StoredGame; seat: Seat; userId: string } | Response {
  if (!mockDb.user) return unauthorized();
  const game = mockDb.games.find((item) => item.id === gameId);
  const seat = game ? seatIn(game, mockDb.user.id) : null;
  if (!game || seat === null) return notFound();
  return { game, seat, userId: mockDb.user.id };
}

const finish = (game: StoredGame, result: NonNullable<StoredGame['result']>): void => {
  Object.assign(game, {
    status: 'finished',
    result,
    turn: null,
    deadlineAt: null,
    drawOfferedBy: null,
    finishedAt: new Date().toISOString(),
  });
};

/**
 * A move in a stored game by the player whose turn it is (or by `seat`), judged by the real
 * rules: what the other player "does" in a test, and what the move route does. Answers why not
 * when the move cannot be played.
 */
export function playInGame(game: StoredGame, move: string, seat?: Seat): string | null {
  const mover = seat ?? game.turn ?? 0;
  const step = chessRules.play(
    { position: game.position, moves: game.moves.map((item) => item.notation) },
    move,
    mover,
  );
  if (!step.ok) return step.error;
  game.moves = [
    ...game.moves,
    {
      ply: game.moveCount,
      seat: mover,
      notation: step.notation,
      spentMs: null,
      at: new Date().toISOString(),
    },
  ];
  game.position = step.position;
  game.moveCount += 1;
  game.lastMoveAt = new Date().toISOString();
  if (game.drawOfferedBy !== mover) game.drawOfferedBy = null;
  if (step.end) finish(game, step.end);
  else game.turn = otherSeat(mover);
  return null;
}

/** Games as the fake API serves them: the rules of the real one, in memory. */
export const gameHandlers = [
  http.get(`${API}/games`, ({ request }) => {
    if (!mockDb.user) return unauthorized();
    const viewerId = mockDb.user.id;
    const finished = new URL(request.url).searchParams.get('status') === 'finished';
    const items = mockDb.games
      .filter((game) => seatIn(game, viewerId) !== null)
      .filter((game) =>
        finished
          ? game.status === 'finished'
          : game.status === 'invited' || game.status === 'active',
      )
      .map((game) => forViewer(game, viewerId));
    return HttpResponse.json({ items, nextCursor: null });
  }),

  http.get(`${API}/games/watch`, () => {
    if (!mockDb.user) return unauthorized();
    const viewerId = mockDb.user.id;
    const items = mockDb.games
      .filter(
        (game) =>
          game.status === 'active' &&
          game.visibility !== 'players' &&
          seatIn(game, viewerId) === null,
      )
      .map((game) => forViewer(game, viewerId));
    return HttpResponse.json({ items, nextCursor: null });
  }),

  http.get(`${API}/games/:id`, ({ params }) => {
    if (!mockDb.user) return unauthorized();
    const viewerId = mockDb.user.id;
    const game = mockDb.games.find((item) => item.id === param(params.id));
    if (!game) return notFound();
    if (seatIn(game, viewerId) === null && game.visibility === 'players') return notFound();
    return HttpResponse.json(forViewer(game, viewerId));
  }),

  http.post(`${API}/games`, async ({ request }) => {
    if (!mockDb.user) return unauthorized();
    const me = mockDb.user;
    const parsed = createGameSchema.safeParse(await request.json());
    const opponent = parsed.success
      ? mockDb.users.find((user) => user.id === parsed.data.opponentId)
      : undefined;
    if (!parsed.success || !opponent) return notFound();
    if (opponent.settings.gameInvites === 'nobody') {
      return apiError(403, 'FORBIDDEN', `${opponent.name} is not taking invitations to games`);
    }
    const first = parsed.data.plays !== 'second';
    const game = seedGame(first ? me : opponent, first ? opponent : me, {
      pace: parsed.data.pace,
      status: 'invited',
      visibility: parsed.data.visibility,
      createdById: me.id,
      turn: null,
      deadlineAt: null,
      startedAt: null,
    });
    return HttpResponse.json(forViewer(game, me.id), { status: 201 });
  }),

  http.post(`${API}/games/:id/accept`, ({ params }) => {
    const found = mine(param(params.id));
    if (found instanceof Response) return found;
    const { game, userId } = found;
    if (game.status !== 'invited') return conflict('This invitation is no longer open');
    Object.assign(game, {
      status: 'active',
      turn: 0,
      startedAt: new Date().toISOString(),
      deadlineAt: new Date(Date.now() + game.baseSeconds * 1000).toISOString(),
    });
    return HttpResponse.json(forViewer(game, userId));
  }),

  http.delete(`${API}/games/:id/invitation`, ({ params }) => {
    const found = mine(param(params.id));
    if (found instanceof Response) return found;
    const { game, userId } = found;
    if (game.status !== 'invited') return conflict('This invitation is no longer open');
    game.status = game.createdById === userId ? 'cancelled' : 'declined';
    return HttpResponse.json(forViewer(game, userId));
  }),

  http.post(`${API}/games/:id/moves`, async ({ params, request }) => {
    const found = mine(param(params.id));
    if (found instanceof Response) return found;
    const { game, seat, userId } = found;
    const parsed = playMoveSchema.safeParse(await request.json());
    if (!parsed.success) return apiError(400, 'VALIDATION_ERROR', 'Validation failed');
    if (game.status !== 'active') return conflict('This game is not being played');
    if (parsed.data.ply !== game.moveCount) {
      return conflict('The game has moved on: look at the board again');
    }
    const refused = playInGame(game, parsed.data.move, seat);
    if (refused) return apiError(400, 'VALIDATION_ERROR', 'Validation failed', { move: refused });
    return HttpResponse.json(forViewer(game, userId), { status: 201 });
  }),

  http.post(`${API}/games/:id/resign`, ({ params }) => {
    const found = mine(param(params.id));
    if (found instanceof Response) return found;
    const { game, seat, userId } = found;
    if (game.status !== 'active') return conflict('This game is not being played');
    if (game.moveCount < 2) Object.assign(game, { status: 'cancelled', turn: null });
    else finish(game, { winner: otherSeat(seat), reason: 'resignation' });
    return HttpResponse.json(forViewer(game, userId));
  }),

  http.post(`${API}/games/:id/draw`, ({ params }) => {
    const found = mine(param(params.id));
    if (found instanceof Response) return found;
    const { game, seat, userId } = found;
    if (game.status !== 'active') return conflict('This game is not being played');
    if (game.drawOfferedBy === otherSeat(seat)) finish(game, { winner: null, reason: 'agreement' });
    else game.drawOfferedBy = seat;
    return HttpResponse.json(forViewer(game, userId));
  }),

  http.delete(`${API}/games/:id/draw`, ({ params }) => {
    const found = mine(param(params.id));
    if (found instanceof Response) return found;
    found.game.drawOfferedBy = null;
    return HttpResponse.json(forViewer(found.game, found.userId));
  }),

  http.post(`${API}/games/:id/claim-timeout`, ({ params }) => {
    const found = mine(param(params.id));
    if (found instanceof Response) return found;
    const { game, userId } = found;
    if (game.status !== 'active') return HttpResponse.json(forViewer(game, userId));
    if (game.deadlineAt === null || Date.parse(game.deadlineAt) > Date.now()) {
      return conflict('There is still time on the clock');
    }
    finish(game, chessRules.outOfTime(game.position, game.turn ?? 0));
    return HttpResponse.json(forViewer(game, userId));
  }),

  http.post(`${API}/games/:id/rematch`, ({ params }) => {
    const found = mine(param(params.id));
    if (found instanceof Response) return found;
    const { game, userId } = found;
    if (game.status !== 'finished') return conflict('A rematch follows a finished game');
    const [white, black] = game.players.map((player) =>
      mockDb.users.find((user) => user.id === player.user.id),
    );
    if (!white || !black) return notFound();
    const rematch = seedGame(black, white, {
      status: 'invited',
      createdById: userId,
      turn: null,
      deadlineAt: null,
      startedAt: null,
      rematchOfId: game.id,
    });
    game.rematchId = rematch.id;
    return HttpResponse.json(forViewer(rematch, userId), { status: 201 });
  }),
];
