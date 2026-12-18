import {
  type Notification,
  accountExportSchema,
  activityListSchema,
  apiErrorSchema,
  notificationListSchema,
} from '@beso/shared';
import {
  type CreateGameInput,
  GAME_OPEN_INVITES_MAX,
  GAME_SOCKET_EVENTS,
  type Game,
  type GameSummary,
  createGameSchema,
  gameListSchema,
  gameSchema,
  gameWatchAckSchema,
  gameWatchersSchema,
} from '@beso/shared/games';
import type { Socket } from 'socket.io-client';
import request from 'supertest';
import { conflict } from '../src/common/errors.js';
import { GamesService } from '../src/games/games.service.js';
import { JobsService } from '../src/jobs/jobs.service.js';
import { type TestApp, createTestApp } from './setup/app.js';
import {
  type CreatedUser,
  type TestAgent,
  createUser,
  holdEveryBadge,
  login,
} from './setup/factories.js';
import { collectUntil, connect, connected, sessionFor, waitFor } from './setup/sockets.js';

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const MISSING = '01a13ed6-d3ec-71cb-b39f-fbc256a29300';
/** White mates on the fourth move. */
const SCHOLARS_MATE = ['e4', 'e5', 'Bc4', 'Nc6', 'Qh5', 'Nf6', 'Qxf7#'];

async function agentFor(t: TestApp, user: CreatedUser): Promise<TestAgent> {
  const agent = request.agent(t.server);
  await login(agent, user.email);
  return agent;
}

const game = (body: unknown): Game => gameSchema.parse(body);
const errorOf = (body: unknown) => apiErrorSchema.parse(body);

describe('games (ADR 0032)', () => {
  let t: TestApp;
  let games: GamesService;
  let alice: CreatedUser;
  let bob: CreatedUser;
  let carol: CreatedUser;
  let aliceAgent: TestAgent;
  let bobAgent: TestAgent;
  let carolAgent: TestAgent;

  beforeAll(async () => {
    t = await createTestApp();
    games = t.app.get(GamesService);
    alice = await createUser(t.prisma, { username: 'alice' });
    bob = await createUser(t.prisma, { username: 'bob' });
    carol = await createUser(t.prisma, { username: 'carol' });
    await holdEveryBadge(t.prisma, alice, bob, carol);
    aliceAgent = await agentFor(t, alice);
    bobAgent = await agentFor(t, bob);
    carolAgent = await agentFor(t, carol);
  });

  // The same three members every time, with nothing between them.
  beforeEach(async () => {
    await t.prisma.$transaction([
      t.prisma.game.deleteMany(),
      t.prisma.notification.deleteMany(),
      t.prisma.activity.deleteMany(),
      t.prisma.block.deleteMany(),
      t.prisma.follow.deleteMany(),
      t.prisma.user.updateMany({ data: { settings: {} } }),
    ]);
  });

  afterAll(async () => {
    await t.app.close();
  });

  /**
   * An invitation made by the service: the route takes twenty a minute from one address, which
   * every agent here shares, so only the tests about inviting go through it.
   */
  const inviteAs = (
    inviter: CreatedUser,
    opponent: CreatedUser,
    body: Partial<CreateGameInput> = {},
  ): Promise<Game> =>
    games.invite(inviter.id, createGameSchema.parse({ opponentId: opponent.id, ...body }));
  /** Alice invites bob and takes the first seat (white), unless the test says otherwise. */
  const invite = (body: Partial<CreateGameInput> = {}): Promise<Game> =>
    inviteAs(alice, bob, { plays: 'first', ...body });
  /** A game under way: alice white, bob black. */
  const started = async (body: Partial<CreateGameInput> = {}): Promise<Game> => {
    const invitation = await invite(body);
    return games.accept(bob.id, invitation.id);
  };
  /** The moves in turn, white first; answers the game after the last. */
  const play = async (id: string, moves: string[], from = 0): Promise<Game> => {
    let last: unknown;
    for (const [index, move] of moves.entries()) {
      const ply = from + index;
      const agent = ply % 2 === 0 ? aliceAgent : bobAgent;
      // oxlint-disable-next-line no-await-in-loop -- a game is played in order
      last = (await agent.post(`/api/v1/games/${id}/moves`).send({ ply, move }).expect(201)).body;
    }
    return game(last);
  };
  const read = async (agent: TestAgent, id: string): Promise<Game> =>
    game((await agent.get(`/api/v1/games/${id}`).expect(200)).body);
  const mine = async (agent: TestAgent, status = 'open'): Promise<GameSummary[]> =>
    gameListSchema.parse((await agent.get(`/api/v1/games?status=${status}`).expect(200)).body)
      .items;
  const notificationsOf = async (agent: TestAgent): Promise<Notification[]> =>
    notificationListSchema.parse((await agent.get('/api/v1/notifications').expect(200)).body).items;
  /** What a member was told about games, newest first (a follow in a test tells them too). */
  const gameNews = async (agent: TestAgent): Promise<Notification[]> =>
    (await notificationsOf(agent)).filter((item) => item.game !== null);
  const told = async (agent: TestAgent) =>
    (await gameNews(agent)).map((item) => [item.type, item.actor?.username ?? null]);

  it('takes an invitation, lets the invited member answer it and the inviter take it back', async () => {
    const invitation = game(
      (
        await aliceAgent
          .post('/api/v1/games')
          .send({ opponentId: bob.id, plays: 'first' })
          .expect(201)
      ).body,
    );
    expect(invitation).toMatchObject({
      type: 'chess',
      status: 'invited',
      mode: 'correspondence',
      baseSeconds: 3 * 24 * 3600,
      visibility: 'followers',
      createdById: alice.id,
      mySeat: 0,
      turn: null,
      moveCount: 0,
      moves: [],
      clocks: null,
    });
    expect(invitation.players.map((player) => player.user.username)).toEqual(['alice', 'bob']);
    // The invited member is told, and both find it among their open games.
    expect(await told(bobAgent)).toEqual([['GAME_INVITED', 'alice']]);
    expect((await gameNews(bobAgent))[0]?.game).toEqual({
      id: invitation.id,
      type: 'chess',
      outcome: null,
    });
    expect((await mine(aliceAgent)).map((item) => item.id)).toEqual([invitation.id]);
    expect((await mine(bobAgent))[0]).toMatchObject({ id: invitation.id, mySeat: 1 });

    // Not the inviter's to accept, nobody else's at all, and one waiting between two is enough.
    await aliceAgent.post(`/api/v1/games/${invitation.id}/accept`).expect(403);
    await carolAgent.post(`/api/v1/games/${invitation.id}/accept`).expect(404);
    await carolAgent.get(`/api/v1/games/${invitation.id}`).expect(404);
    await aliceAgent.post('/api/v1/games').send({ opponentId: bob.id }).expect(409);
    await bobAgent.post('/api/v1/games').send({ opponentId: alice.id }).expect(409);

    // Declined: over for both, and the invitation is no longer news.
    const declined = game(
      (await bobAgent.delete(`/api/v1/games/${invitation.id}/invitation`).expect(200)).body,
    );
    expect(declined.status).toBe('declined');
    expect(await told(bobAgent)).toEqual([]);
    expect(await mine(aliceAgent)).toEqual([]);
    await bobAgent.post(`/api/v1/games/${invitation.id}/accept`).expect(409);

    // Taken back by who asked.
    const second = await invite();
    const cancelled = game(
      (await aliceAgent.delete(`/api/v1/games/${second.id}/invitation`).expect(200)).body,
    );
    expect(cancelled.status).toBe('cancelled');
    expect(await told(bobAgent)).toEqual([]);

    // Accepted: the game is on, white to move, and who asked hears the yes.
    const third = await invite({ pace: 'days-1', visibility: 'public' });
    const accepted = game(
      (await bobAgent.post(`/api/v1/games/${third.id}/accept`).expect(200)).body,
    );
    expect(accepted).toMatchObject({
      status: 'active',
      turn: 0,
      mySeat: 1,
      baseSeconds: 24 * 3600,
    });
    expect(Date.parse(accepted.deadlineAt ?? '') - Date.now()).toBeGreaterThan(DAY - MINUTE);
    expect(await told(aliceAgent)).toEqual([['GAME_ACCEPTED', 'bob']]);
    expect(await told(bobAgent)).toEqual([]);
  });

  it('refuses an invitation to oneself, to nobody, across a block and against the invited member’s wish', async () => {
    const refused = async (agent: TestAgent, opponentId: string, status: number) =>
      errorOf((await agent.post('/api/v1/games').send({ opponentId }).expect(status)).body);
    expect((await refused(aliceAgent, alice.id, 400)).fields).toEqual({
      opponentId: 'Invite someone else',
    });
    await refused(aliceAgent, MISSING, 404);
    await aliceAgent.post('/api/v1/games').send({ opponentId: bob.id, pace: 'blitz' }).expect(400);

    await bobAgent.put(`/api/v1/users/${alice.id}/block`).expect(204);
    expect((await refused(aliceAgent, bob.id, 403)).code).toBe('BLOCKED');
    await bobAgent.delete(`/api/v1/users/${alice.id}/block`).expect(204);

    // "Nobody", and "the people I follow": carol follows alice, not bob.
    await bobAgent.patch('/api/v1/users/me/settings').send({ gameInvites: 'nobody' }).expect(200);
    expect((await refused(aliceAgent, bob.id, 403)).message).toBe(
      `${bob.name} is not taking invitations to games`,
    );
    await carolAgent
      .patch('/api/v1/users/me/settings')
      .send({ gameInvites: 'following' })
      .expect(200);
    await refused(bobAgent, carol.id, 403);
    await carolAgent.put(`/api/v1/users/${alice.id}/follow`).expect(200);
    await aliceAgent.post('/api/v1/games').send({ opponentId: carol.id }).expect(201);
  });

  it('referees a game to mate: turns, the record, what is refused, and who is told what', async () => {
    await carolAgent.put(`/api/v1/users/${alice.id}/follow`).expect(200);
    const { id } = await started();

    // Out of turn, a move nobody may make, and one that is not a move at all.
    await bobAgent.post(`/api/v1/games/${id}/moves`).send({ ply: 0, move: 'e5' }).expect(409);
    const illegal = errorOf(
      (await aliceAgent.post(`/api/v1/games/${id}/moves`).send({ ply: 0, move: 'e5' }).expect(400))
        .body,
    );
    expect(illegal.fields).toEqual({ move: 'e5 cannot be played here' });
    await aliceAgent.post(`/api/v1/games/${id}/moves`).send({ ply: 0, move: 'x' }).expect(400);
    await carolAgent.post(`/api/v1/games/${id}/moves`).send({ ply: 0, move: 'e4' }).expect(404);
    // Nor may a player pass, which chess.js reads "--" as (audit 2026-12-18); the game stays
    // at ply 0, as the first move below shows.
    const pass = errorOf(
      (await aliceAgent.post(`/api/v1/games/${id}/moves`).send({ ply: 0, move: '--' }).expect(400))
        .body,
    );
    expect(pass.fields).toEqual({ move: '-- cannot be played here' });
    await aliceAgent.post(`/api/v1/games/${id}/moves`).send({ ply: 0, move: '--+' }).expect(400);

    const first = await play(id, ['e2e4']);
    expect(first).toMatchObject({ moveCount: 1, turn: 1 });
    expect(first.moves).toMatchObject([{ ply: 0, seat: 0, notation: 'e4', spentMs: null }]);
    // The same move sent twice finds the game moved on.
    const again = errorOf(
      (await aliceAgent.post(`/api/v1/games/${id}/moves`).send({ ply: 0, move: 'e4' }).expect(409))
        .body,
    );
    expect(again.message).toBe('The game has moved on: look at the board again');

    // "Your move" is one row per game, new again with each move.
    expect(await told(bobAgent)).toEqual([['GAME_TURN', 'alice']]);
    await play(id, SCHOLARS_MATE.slice(1, 5), 1);
    expect(await told(bobAgent)).toEqual([['GAME_TURN', 'alice']]);
    // Alice has her turn and, still, bob's yes to the invitation.
    expect(await told(aliceAgent)).toEqual([
      ['GAME_TURN', 'bob'],
      ['GAME_ACCEPTED', 'bob'],
    ]);

    const over = await play(id, SCHOLARS_MATE.slice(5), 5);
    expect(over).toMatchObject({
      status: 'finished',
      turn: null,
      deadlineAt: null,
      moveCount: 7,
      result: { winner: 0, reason: 'checkmate' },
    });
    expect(over.moves.map((move) => move.notation)).toEqual(SCHOLARS_MATE);
    await bobAgent.post(`/api/v1/games/${id}/moves`).send({ ply: 7, move: 'Kxf7' }).expect(409);

    // Nobody waits for a move any more; the loser hears of the end, the winner did it herself.
    expect(await told(bobAgent)).toEqual([['GAME_ENDED', 'alice']]);
    expect((await gameNews(bobAgent))[0]?.game?.outcome).toBe('lost');
    expect(await told(aliceAgent)).toEqual([]);
    expect(await mine(aliceAgent)).toEqual([]);
    expect(
      (await mine(bobAgent, 'finished')).map((item) => [item.id, item.result?.winner]),
    ).toEqual([[id, 0]]);

    // Carol follows the winner: it is in her activity, with the game to open.
    const activity = activityListSchema.parse(
      (await carolAgent.get('/api/v1/activities').expect(200)).body,
    ).items;
    expect(
      activity.map((item) => [item.type, item.actor.username, item.targetUser?.username]),
    ).toContainEqual(['GAME_WON', 'alice', 'bob']);
    expect(activity.find((item) => item.type === 'GAME_WON')?.game).toEqual({ id, type: 'chess' });
  });

  it('shows a game to its players, to followers or to everyone, as it was set up', async () => {
    const followers = await started();
    // Carol follows neither player: it is not there for her, nor among the games to watch.
    const watchList = async (agent: TestAgent) =>
      gameListSchema
        .parse((await agent.get('/api/v1/games/watch').expect(200)).body)
        .items.map((item) => item.id);
    await carolAgent.get(`/api/v1/games/${followers.id}`).expect(404);
    expect(await watchList(carolAgent)).toEqual([]);
    await carolAgent.put(`/api/v1/users/${bob.id}/follow`).expect(200);
    const watched = await read(carolAgent, followers.id);
    expect(watched).toMatchObject({ mySeat: null, status: 'active' });
    expect(await watchList(carolAgent)).toEqual([followers.id]);
    // Watching is not playing, and one's own games are not "to watch".
    await carolAgent.post(`/api/v1/games/${followers.id}/resign`).expect(404);
    expect(await watchList(aliceAgent)).toEqual([]);
    // She is counted among those who watched it, once.
    await read(carolAgent, followers.id);
    expect(await t.prisma.gameWatcher.count({ where: { userId: carol.id } })).toBe(1);
    expect(await t.prisma.gameWatcher.count({ where: { userId: alice.id } })).toBe(0);

    // A block with either player closes it again.
    await aliceAgent.put(`/api/v1/users/${carol.id}/block`).expect(204);
    await carolAgent.get(`/api/v1/games/${followers.id}`).expect(404);
    expect(await watchList(carolAgent)).toEqual([]);
    await aliceAgent.delete(`/api/v1/users/${carol.id}/block`).expect(204);
    await t.prisma.game.deleteMany();
    await t.prisma.follow.deleteMany();

    // Public: anyone. Players only: nobody else, and no line in anybody's activity.
    const open = await started({ visibility: 'public' });
    await read(carolAgent, open.id);
    expect(await watchList(carolAgent)).toEqual([open.id]);
    await aliceAgent.post(`/api/v1/games/${open.id}/resign`).expect(200);
    const closed = await started({ visibility: 'players' });
    await carolAgent.put(`/api/v1/users/${alice.id}/follow`).expect(200);
    await carolAgent.get(`/api/v1/games/${closed.id}`).expect(404);
    await play(closed.id, SCHOLARS_MATE);
    const activity = activityListSchema.parse(
      (await carolAgent.get('/api/v1/activities').expect(200)).body,
    ).items;
    expect(activity.filter((item) => item.type === 'GAME_WON')).toEqual([]);
  });

  it('ends a game by resignation or by a draw both take, and forgets one that had not begun', async () => {
    // Given up before both have moved: it never counted, and nobody is told anything.
    const early = await started();
    await play(early.id, ['e4']);
    const dropped = game(
      (await bobAgent.post(`/api/v1/games/${early.id}/resign`).expect(200)).body,
    );
    expect(dropped).toMatchObject({ status: 'cancelled', result: null });
    expect(await told(aliceAgent)).toEqual([]);
    expect(await mine(aliceAgent, 'finished')).toEqual([]);

    // Resigned later: the other player wins and hears of it.
    const { id } = await started();
    await play(id, ['e4', 'e5']);
    await aliceAgent.post(`/api/v1/games/${id}/draw`).expect(200);
    const resigned = game((await bobAgent.post(`/api/v1/games/${id}/resign`).expect(200)).body);
    expect(resigned).toMatchObject({
      status: 'finished',
      drawOfferedBy: null,
      result: { winner: 0, reason: 'resignation' },
    });
    expect(await told(aliceAgent)).toEqual([['GAME_ENDED', 'bob']]);
    expect((await gameNews(aliceAgent))[0]?.game?.outcome).toBe('won');
    await bobAgent.post(`/api/v1/games/${id}/resign`).expect(409);

    // A draw: offered (not before a move was made), declined, offered again, declined by moving
    // on, and at last taken.
    const drawn = await started();
    await aliceAgent.post(`/api/v1/games/${drawn.id}/draw`).expect(400);
    await play(drawn.id, ['e4', 'e5']);
    const offered = game(
      (await aliceAgent.post(`/api/v1/games/${drawn.id}/draw`).expect(200)).body,
    );
    expect(offered.drawOfferedBy).toBe(0);
    expect((await read(bobAgent, drawn.id)).drawOfferedBy).toBe(0);
    const refused = game(
      (await bobAgent.delete(`/api/v1/games/${drawn.id}/draw`).expect(200)).body,
    );
    expect(refused).toMatchObject({ drawOfferedBy: null, status: 'active' });
    // An offer stands through its maker's own move and falls with the other's.
    await aliceAgent.post(`/api/v1/games/${drawn.id}/draw`).expect(200);
    expect((await play(drawn.id, ['Nf3'], 2)).drawOfferedBy).toBe(0);
    expect((await play(drawn.id, ['Nc6'], 3)).drawOfferedBy).toBeNull();
    await bobAgent.post(`/api/v1/games/${drawn.id}/draw`).expect(200);
    const agreed = game((await aliceAgent.post(`/api/v1/games/${drawn.id}/draw`).expect(200)).body);
    expect(agreed).toMatchObject({
      status: 'finished',
      result: { winner: null, reason: 'agreement' },
    });
    expect((await gameNews(bobAgent)).at(0)).toMatchObject({
      type: 'GAME_ENDED',
      game: { outcome: 'drawn' },
    });
  });

  it('runs a live game on the stored clocks: free first moves, time and increment, the flag', async () => {
    const invitation = await invite({ pace: 'live-10-5' });
    const start = new Date('2026-12-11T10:00:00.000Z');
    const at = (seconds: number) => new Date(start.getTime() + seconds * 1000);
    const accepted = await games.accept(bob.id, invitation.id, start);
    expect(accepted).toMatchObject({ mode: 'live', baseSeconds: 600, incrementSeconds: 5 });
    // Nothing runs before a player's first move; there are five minutes to make it.
    expect(accepted.clocks).toMatchObject({ remainingMs: [600_000, 600_000], runningSince: null });
    expect(accepted.deadlineAt).toBe(at(300).toISOString());

    await games.move(alice.id, invitation.id, { ply: 0, move: 'e4' }, at(20));
    const opened = await games.move(bob.id, invitation.id, { ply: 1, move: 'e5' }, at(50));
    // Both first moves were free. Now white's clock runs, from black's move.
    expect(opened.clocks).toMatchObject({
      remainingMs: [600_000, 600_000],
      runningSince: at(50).toISOString(),
    });
    expect(opened.deadlineAt).toBe(at(650).toISOString());
    expect(opened.moves.map((move) => move.spentMs)).toEqual([20_000, 30_000]);

    // White thinks for a minute: 60 s off, 5 s on. Then black's clock runs.
    const third = await games.move(alice.id, invitation.id, { ply: 2, move: 'Nf3' }, at(110));
    expect(third.clocks).toMatchObject({
      remainingMs: [545_000, 600_000],
      runningSince: at(110).toISOString(),
    });
    expect(third.deadlineAt).toBe(at(710).toISOString());

    // Nobody can claim a clock that still runs, and a watcher cannot claim at all.
    await expect(games.claimTimeout(alice.id, invitation.id, at(700))).rejects.toMatchObject({
      status: 409,
    });
    await expect(games.claimTimeout(carol.id, invitation.id, at(800))).rejects.toMatchObject({
      status: 404,
    });
    // Black moves after the flag fell: the move is not played, the game is lost on time.
    await expect(
      games.move(bob.id, invitation.id, { ply: 3, move: 'Nc6' }, at(711)),
    ).rejects.toMatchObject({ status: 409, message: 'Your time ran out' });
    const flagged = await read(aliceAgent, invitation.id);
    expect(flagged).toMatchObject({
      status: 'finished',
      moveCount: 3,
      result: { winner: 0, reason: 'timeout' },
    });
    expect(flagged.clocks).toMatchObject({ remainingMs: [545_000, 0], runningSince: null });
    // A claim after the end changes nothing.
    expect((await games.claimTimeout(alice.id, invitation.id, at(900))).status).toBe('finished');
    // Both hear of it: the clock ended it, neither of them did.
    expect(await told(aliceAgent)).toEqual([['GAME_ENDED', 'bob']]);
    expect((await told(bobAgent)).at(0)).toEqual(['GAME_ENDED', 'alice']);

    // A claim that is right ends the game the same way.
    const second = await invite({ pace: 'live-5-0' });
    await games.accept(bob.id, second.id, start);
    await games.move(alice.id, second.id, { ply: 0, move: 'd4' }, at(1));
    await games.move(bob.id, second.id, { ply: 1, move: 'd5' }, at(2));
    const claimed = await games.claimTimeout(bob.id, second.id, at(302));
    expect(claimed).toMatchObject({ status: 'finished', result: { winner: 1, reason: 'timeout' } });

    // And a live game whose first move never came is given up as never played.
    const third2 = await invite({ pace: 'live-5-0' });
    await games.accept(bob.id, third2.id, start);
    const abandoned = await games.claimTimeout(bob.id, third2.id, at(301));
    expect(abandoned).toMatchObject({ status: 'cancelled', result: null });
  });

  it('ends overdue games and takes back stale invitations from the frequent job', async () => {
    const jobs = t.app.get(JobsService);
    const now = new Date();
    const later = (ms: number) => new Date(now.getTime() + ms);

    const slow = await started({ pace: 'days-1' });
    await play(slow.id, ['e4', 'e5']);
    const waiting = await started({ pace: 'days-7' });
    const fresh = await inviteAs(carol, alice);
    const live = await inviteAs(carol, bob, { pace: 'live-5-0' });

    // A quarter of an hour on: only the live invitation was waiting too long.
    await jobs.runFrequent(later(16 * MINUTE));
    expect((await read(carolAgent, live.id)).status).toBe('cancelled');
    expect(await told(bobAgent)).not.toContainEqual(['GAME_INVITED', 'carol']);
    expect((await read(carolAgent, fresh.id)).status).toBe('invited');
    expect((await read(aliceAgent, slow.id)).status).toBe('active');

    // Past a day: white did not answer black's move and loses on time. The slower game goes on.
    await jobs.runFrequent(later(DAY + 10 * MINUTE));
    expect(await read(aliceAgent, slow.id)).toMatchObject({
      status: 'finished',
      result: { winner: 1, reason: 'timeout' },
    });
    expect((await read(aliceAgent, waiting.id)).status).toBe('active');
    // A second run finds nothing left to do.
    await jobs.runFrequent(later(DAY + 15 * MINUTE));
    expect(await t.prisma.game.count({ where: { status: 'finished' } })).toBe(1);

    // Past a week: the game nobody moved in never counted, and the invitation is taken back.
    await jobs.runFrequent(later(8 * DAY));
    expect((await read(aliceAgent, waiting.id)).status).toBe('cancelled');
    expect((await read(carolAgent, fresh.id)).status).toBe('cancelled');
  });

  it('offers a rematch with the seats swapped, once, and takes the other’s as a yes', async () => {
    const { id } = await started();
    await aliceAgent.post(`/api/v1/games/${id}/rematch`).expect(409);
    await play(id, SCHOLARS_MATE);
    await carolAgent.post(`/api/v1/games/${id}/rematch`).expect(404);

    const rematch = game((await bobAgent.post(`/api/v1/games/${id}/rematch`).expect(201)).body);
    expect(rematch).toMatchObject({ status: 'invited', createdById: bob.id, rematchOfId: id });
    expect(rematch.players.map((player) => player.user.username)).toEqual(['bob', 'alice']);
    expect((await read(aliceAgent, id)).rematchId).toBe(rematch.id);
    expect(await told(aliceAgent)).toContainEqual(['GAME_INVITED', 'bob']);
    // Asking again changes nothing; the other asking is the yes.
    const same = game((await bobAgent.post(`/api/v1/games/${id}/rematch`).expect(201)).body);
    expect(same).toMatchObject({ id: rematch.id, status: 'invited' });
    const on = game((await aliceAgent.post(`/api/v1/games/${id}/rematch`).expect(201)).body);
    expect(on).toMatchObject({ id: rematch.id, status: 'active', mySeat: 1 });
  });

  it('asks the other player’s leave for a rematch, as for any invitation', async () => {
    // Audit 2026-12-18: a rematch skipped the member's own choice of who may invite them.
    const { id } = await started();
    await play(id, SCHOLARS_MATE);
    await t.prisma.user.update({
      where: { id: alice.id },
      data: { settings: { gameInvites: 'nobody' } },
    });
    const refused = await bobAgent.post(`/api/v1/games/${id}/rematch`).expect(403);
    expect(errorOf(refused.body).message).toMatch(/is not taking invitations to games$/);
  });

  it('ends a game on time once the flag fell, whatever the player asks for', async () => {
    // Audit 2026-12-18: the one who ran out could still take a draw offered before, and the
    // other could resign a game already won on time.
    const start = new Date('2026-12-18T10:00:00.000Z');
    const at = (seconds: number) => new Date(start.getTime() + seconds * 1000);
    const live = async () => {
      const invitation = await invite({ pace: 'live-10-5' });
      await games.accept(bob.id, invitation.id, start);
      await games.move(alice.id, invitation.id, { ply: 0, move: 'e4' }, at(20));
      await games.move(bob.id, invitation.id, { ply: 1, move: 'e5' }, at(50));
      return invitation.id;
    };
    const onTime = { status: 'finished', result: { winner: 1, reason: 'timeout' } };

    // White's clock runs from 50 s and falls at 650 s. Black offered a draw before that.
    const drawn = await live();
    await games.offerDraw(bob.id, drawn, at(60));
    await expect(games.offerDraw(alice.id, drawn, at(700))).rejects.toMatchObject({
      status: 409,
      message: 'The time on the clock ran out',
    });
    expect(await read(aliceAgent, drawn)).toMatchObject(onTime);

    const resigned = await live();
    await expect(games.resign(bob.id, resigned, at(700))).rejects.toMatchObject({ status: 409 });
    expect(await read(bobAgent, resigned)).toMatchObject(onTime);
  });

  it('keeps to the caps on invitations sent at the same moment', async () => {
    // Audit 2026-12-18: the counts were read before any of them was written.
    const many = await Promise.all(
      Array.from({ length: GAME_OPEN_INVITES_MAX + 3 }, () => createUser(t.prisma)),
    );
    await Promise.allSettled(many.map((opponent) => inviteAs(alice, opponent)));
    expect(await t.prisma.game.count({ where: { createdById: alice.id } })).toBe(
      GAME_OPEN_INVITES_MAX,
    );
    await Promise.allSettled([inviteAs(bob, carol), inviteAs(carol, bob)]);
    expect(
      await t.prisma.game.count({
        where: { OR: [{ createdById: bob.id }, { createdById: carol.id }] },
      }),
    ).toBe(1);
  });

  it('ends every game across a block, even when one of them cannot be ended', async () => {
    // Audit 2026-12-18: the first that failed (a move at that moment, a 409) stopped the rest.
    const first = await started();
    const second = await started({ plays: 'second' });
    const resign = vi.spyOn(games, 'resign').mockRejectedValueOnce(conflict('Moved on'));
    try {
      await aliceAgent.put(`/api/v1/users/${bob.id}/block`).expect(204);
    } finally {
      resign.mockRestore();
    }
    const statuses = await Promise.all(
      [first.id, second.id].map(
        async (id) =>
          (await t.prisma.game.findUniqueOrThrow({ where: { id }, select: { status: true } }))
            .status,
      ),
    );
    expect(statuses.toSorted()).toEqual(['active', 'cancelled']);
  });

  it('ends what two members had going when one blocks the other', async () => {
    const playing = await started();
    await play(playing.id, ['e4', 'e5']);
    const invitation = await inviteAs(bob, carol);
    const asked = await inviteAs(carol, alice);

    await bobAgent.put(`/api/v1/users/${alice.id}/block`).expect(204);
    // The member who blocks gives the game up; games with anyone else are not touched.
    expect(await t.prisma.game.findUnique({ where: { id: playing.id } })).toMatchObject({
      status: 'finished',
      winnerId: alice.id,
      endReason: 'resignation',
    });
    expect((await read(bobAgent, invitation.id)).status).toBe('invited');
    await carolAgent.put(`/api/v1/users/${alice.id}/block`).expect(204);
    expect(await t.prisma.game.findUnique({ where: { id: asked.id } })).toMatchObject({
      status: 'cancelled',
    });
  });

  it('puts the games into the export and lets them go with either player’s account', async () => {
    const { id } = await started();
    await play(id, SCHOLARS_MATE);
    const exported = accountExportSchema.parse(
      (await bobAgent.get('/api/v1/users/me/export').expect(200)).body,
    );
    expect(exported.games).toMatchObject([
      {
        id,
        type: 'chess',
        status: 'finished',
        opponent: 'alice',
        seat: 1,
        outcome: 'lost',
        endReason: 'checkmate',
        moves: SCHOLARS_MATE,
      },
    ]);

    const leaver = await createUser(t.prisma);
    const theirs = await inviteAs(leaver, alice);
    await aliceAgent.post(`/api/v1/games/${theirs.id}/accept`).expect(200);
    await t.prisma.user.delete({ where: { id: leaver.id } });
    expect(await t.prisma.game.count({ where: { id: theirs.id } })).toBe(0);
    await aliceAgent.get(`/api/v1/games/${theirs.id}`).expect(404);
    expect((await mine(aliceAgent)).map((item) => item.id)).toEqual([]);
  });
});

describe('games over the socket (ADR 0032)', () => {
  let t: TestApp;
  const sockets: Socket[] = [];

  beforeAll(async () => {
    t = await createTestApp({ listen: true });
  });

  afterAll(async () => {
    for (const socket of sockets) socket.disconnect();
    await t.app.close();
  });

  async function member(): Promise<{ user: CreatedUser; agent: TestAgent; socket: Socket }> {
    const user = await createUser(t.prisma);
    await holdEveryBadge(t.prisma, user);
    const { agent, token } = await sessionFor(t, user);
    const socket = connect(t, { token });
    sockets.push(socket);
    await connected(socket);
    return { user, agent, socket };
  }

  const watch = async (socket: Socket, gameId: string) =>
    gameWatchAckSchema.parse(
      await socket.timeout(5000).emitWithAck(GAME_SOCKET_EVENTS.watch, { gameId }),
    );
  const updateOf = (socket: Socket, gameId: string) =>
    waitFor<{ gameId: string }>(
      socket,
      GAME_SOCKET_EVENTS.update,
      (payload) => payload.gameId === gameId,
    );

  it('counts nobody who stopped watching before the check finished', async () => {
    // Audit 2026-12-18: an "unwatch" that overtook its "watch", or a second "watch", left the
    // socket counted until it closed.
    const white = await member();
    const black = await member();
    const watcher = await member();
    const latecomer = await member();
    await watcher.agent.put(`/api/v1/users/${white.user.id}/follow`).expect(200);
    await latecomer.agent.put(`/api/v1/users/${white.user.id}/follow`).expect(200);
    const invitation = gameSchema.parse(
      (
        await white.agent
          .post('/api/v1/games')
          .send({ opponentId: black.user.id, visibility: 'followers' })
          .expect(201)
      ).body,
    );
    await black.agent.post(`/api/v1/games/${invitation.id}/accept`).expect(200);

    const first = watch(watcher.socket, invitation.id);
    watcher.socket.emit(GAME_SOCKET_EVENTS.unwatch, { gameId: invitation.id });
    const again = watch(watcher.socket, invitation.id);
    watcher.socket.emit(GAME_SOCKET_EVENTS.unwatch, { gameId: invitation.id });
    expect(await first).toEqual({ ok: true, watchers: 1 });
    expect(await again).toEqual({ ok: true, watchers: 1 });
    // Both watches were taken back: the latecomer is the only one looking.
    expect(await watch(latecomer.socket, invitation.id)).toEqual({ ok: true, watchers: 1 });
  });

  it('tells the players and whoever watches that the game changed, counts the watchers, and spares a player at the board the notification', async () => {
    const white = await member();
    const black = await member();
    const watcher = await member();
    const stranger = await member();
    await watcher.agent.put(`/api/v1/users/${white.user.id}/follow`).expect(200);

    // The invited member is told wherever they are in the app, before anyone opened the game.
    const invited = waitFor<{ gameId: string }>(black.socket, GAME_SOCKET_EVENTS.update);
    const invitation = gameSchema.parse(
      (
        await white.agent
          .post('/api/v1/games')
          .send({ opponentId: black.user.id, plays: 'first' })
          .expect(201)
      ).body,
    );
    expect(await invited).toEqual({ gameId: invitation.id });
    const { id } = invitation;
    // An invitation is nobody else's to open.
    expect(await watch(watcher.socket, id)).toMatchObject({
      ok: false,
      error: { statusCode: 404 },
    });
    await black.agent.post(`/api/v1/games/${id}/accept`).expect(200);

    // White has the board open; black is elsewhere in the app. Nobody watches yet.
    expect(await watch(white.socket, id)).toEqual({ ok: true, watchers: 0 });
    // A follower of a player may watch and is counted; a stranger may not; nonsense is refused.
    const counted = waitFor<unknown>(white.socket, GAME_SOCKET_EVENTS.watchers);
    expect(await watch(watcher.socket, id)).toEqual({ ok: true, watchers: 1 });
    expect(gameWatchersSchema.parse(await counted)).toEqual({ gameId: id, count: 1 });
    expect(await watch(stranger.socket, id)).toMatchObject({
      ok: false,
      error: { statusCode: 404 },
    });
    expect(await watch(stranger.socket, 'chess')).toMatchObject({
      ok: false,
      error: { code: 'VALIDATION_ERROR' },
    });
    expect(
      gameSchema.parse((await white.agent.get(`/api/v1/games/${id}`).expect(200)).body).watchers,
    ).toBe(1);

    // A move reaches both players and the watcher, and nobody else.
    const strays = collectUntil<unknown>(
      stranger.socket,
      GAME_SOCKET_EVENTS.update,
      new Promise((resolve) => setTimeout(resolve, 400)),
    );
    const heard = Promise.all([white, black, watcher].map(({ socket }) => updateOf(socket, id)));
    await white.agent.post(`/api/v1/games/${id}/moves`).send({ ply: 0, move: 'e4' }).expect(201);
    expect(await heard).toEqual([{ gameId: id }, { gameId: id }, { gameId: id }]);
    expect(await strays).toEqual([]);

    // Black was not looking: "your move". White is, so black's answer needs no notification.
    const typesFor = async (agent: TestAgent) =>
      notificationListSchema
        .parse((await agent.get('/api/v1/notifications').expect(200)).body)
        .items.filter((item) => item.game !== null)
        .map((item) => item.type);
    expect(await typesFor(black.agent)).toEqual(['GAME_TURN']);
    await black.agent.post(`/api/v1/games/${id}/moves`).send({ ply: 1, move: 'e5' }).expect(201);
    expect(await typesFor(white.agent)).toEqual(['GAME_ACCEPTED']);

    // The watcher leaves: the count goes down for those still there.
    const left = waitFor<unknown>(white.socket, GAME_SOCKET_EVENTS.watchers);
    watcher.socket.emit(GAME_SOCKET_EVENTS.unwatch, { gameId: id });
    expect(gameWatchersSchema.parse(await left)).toEqual({ gameId: id, count: 0 });
    // And a watcher who simply goes away is not counted either.
    await watch(watcher.socket, id);
    const gone = waitFor<unknown>(white.socket, GAME_SOCKET_EVENTS.watchers);
    watcher.socket.disconnect();
    expect(gameWatchersSchema.parse(await gone)).toEqual({ gameId: id, count: 0 });
  });
});
