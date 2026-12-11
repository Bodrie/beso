import {
  GAME_PACES,
  GAME_PACE_KEYS,
  clockAt,
  createGameSchema,
  gameSchema,
  outcomeFor,
  paceLabel,
  playMoveSchema,
} from './games.js';
import { notificationLink, notificationSchema, NOTIFICATION_PHRASES } from './notifications.js';
import { NOTIFICATION_KINDS, userSettingsSchema } from './users.js';

/** A member as a summary, by number. */
const user = (n: number) => ({
  id: `01a13ed6-d3ec-71cb-b39f-fbc256a293b${n}`,
  username: `user${n}`,
  name: `User ${n}`,
  avatarUrl: null,
  ring: null,
});

describe('games (ADR 0032)', () => {
  it('names every pace, and says each in words', () => {
    expect(Object.keys(GAME_PACES).toSorted()).toEqual([...GAME_PACE_KEYS].toSorted());
    expect(GAME_PACE_KEYS.map((key) => paceLabel(GAME_PACES[key]))).toEqual([
      '1 day a move',
      '3 days a move',
      '7 days a move',
      '5 min',
      '10 min + 5 s',
      '15 min + 10 s',
    ]);
  });

  it('reads an invitation with its defaults: chess, three days a move, followers, a coin for the seat', () => {
    const opponentId = '01A13ED6-D3EC-71CB-B39F-FBC256A293B1';
    expect(createGameSchema.parse({ opponentId })).toEqual({
      type: 'chess',
      opponentId: opponentId.toLowerCase(),
      pace: 'days-3',
      visibility: 'followers',
      plays: 'random',
    });
    expect(createGameSchema.safeParse({ opponentId, pace: 'bullet' }).success).toBe(false);
    expect(createGameSchema.safeParse({}).success).toBe(false);
  });

  it('takes a move as a few characters and a place in the record', () => {
    expect(playMoveSchema.parse({ ply: 0, move: ' e4 ' })).toEqual({ ply: 0, move: 'e4' });
    const empty = playMoveSchema.safeParse({ ply: 0, move: ' ' });
    expect(empty.error?.issues[0]?.message).toBe('Enter a move');
    expect(playMoveSchema.safeParse({ ply: -1, move: 'e4' }).success).toBe(false);
    expect(playMoveSchema.safeParse({ ply: 0, move: 'x'.repeat(13) }).success).toBe(false);
  });

  it('says how a result went for each seat', () => {
    expect(outcomeFor({ winner: 0, reason: 'checkmate' }, 0)).toBe('won');
    expect(outcomeFor({ winner: 0, reason: 'checkmate' }, 1)).toBe('lost');
    expect(outcomeFor({ winner: null, reason: 'stalemate' }, 1)).toBe('drawn');
  });

  it('counts a live clock down from what the server keeps, for the seat whose clock runs', () => {
    const since = '2026-12-11T10:00:00.000Z';
    const clocks = { remainingMs: [60_000, 90_000] as [number, number], runningSince: since };
    const now = Date.parse(since) + 20_000;
    expect(clockAt(clocks, 0, 0, now)).toBe(40_000);
    // The other seat's clock stands still, and so does everyone's before the first moves.
    expect(clockAt(clocks, 1, 0, now)).toBe(90_000);
    expect(clockAt({ ...clocks, runningSince: null }, 0, 0, now)).toBe(60_000);
    expect(clockAt(clocks, 0, null, now)).toBe(60_000);
    // Never below zero, however late the question.
    expect(clockAt(clocks, 0, 0, now + 3_600_000)).toBe(0);
  });

  it('reads a game as the API answers it', () => {
    const parsed = gameSchema.safeParse({
      id: '01a13ed6-d3ec-71cb-b39f-fbc256a293c0',
      type: 'chess',
      status: 'active',
      mode: 'live',
      baseSeconds: 300,
      incrementSeconds: 0,
      visibility: 'public',
      players: [
        { seat: 0, user: user(1) },
        { seat: 1, user: user(2) },
      ],
      createdById: user(1).id,
      mySeat: null,
      position: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
      moveCount: 1,
      turn: 1,
      deadlineAt: '2026-12-11T10:05:00.000Z',
      result: null,
      createdAt: '2026-12-11T10:00:00.000Z',
      startedAt: '2026-12-11T10:00:00.000Z',
      finishedAt: null,
      lastMoveAt: '2026-12-11T10:00:10.000Z',
      moves: [{ ply: 0, seat: 0, notation: 'e4', spentMs: 10_000, at: '2026-12-11T10:00:10.000Z' }],
      clocks: {
        remainingMs: [300_000, 300_000],
        runningSince: null,
        asOf: '2026-12-11T10:00:10.500Z',
      },
      drawOfferedBy: null,
      rematchOfId: null,
      rematchId: null,
      watchers: 2,
    });
    expect(parsed.success).toBe(true);
  });
});

describe('what games add to the shared shapes', () => {
  it('gives the game notifications a kind of their own, with its switch and its push preference', () => {
    expect(NOTIFICATION_KINDS).toContain('games');
    for (const type of ['GAME_INVITED', 'GAME_ACCEPTED', 'GAME_TURN', 'GAME_ENDED'] as const) {
      expect(NOTIFICATION_PHRASES[type].kind).toBe('games');
    }
    expect(userSettingsSchema.parse({})).toMatchObject({
      gameInvites: 'everyone',
      pushGames: true,
    });
    expect(userSettingsSchema.parse({ gameInvites: 'nobody' }).gameInvites).toBe('nobody');
  });

  it('leads a game notification to its game, and reads one cached before games existed', () => {
    const base = {
      id: '01a13ed6-d3ec-71cb-b39f-fbc256a293d0',
      type: 'GAME_TURN',
      actor: null,
      achievementKey: null,
      post: null,
      comment: null,
      readAt: null,
      createdAt: '2026-12-11T10:00:00.000Z',
    };
    const game = { id: '01a13ed6-d3ec-71cb-b39f-fbc256a293c0', type: 'chess', outcome: null };
    const withGame = notificationSchema.parse({ ...base, game });
    expect(notificationLink(withGame)).toBe(`/games/${game.id}`);
    expect(notificationSchema.parse({ ...base, type: 'POST_LIKED' }).game).toBeNull();
  });
});
