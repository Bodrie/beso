import { randomInt } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import type { Paginated } from '@beso/shared';
import {
  type CreateGameData,
  GAME_ACTIVE_MAX,
  GAME_INVITE_LIFETIME_SECONDS,
  GAME_OPEN_INVITES_MAX,
  GAME_PACES,
  type Game,
  type GameEnd,
  type GameSummary,
  type GamesQuery,
  LIVE_FIRST_MOVE_SECONDS,
  type PlayMoveInput,
  type Seat,
  otherSeat,
} from '@beso/shared/games';
import { AssetsService } from '../assets/assets.service.js';
import { badRequest, conflict, forbidden, notFound, validationError } from '../common/errors.js';
import { decodeCursor, paginateBy } from '../common/pagination.js';
import {
  GameAnsweredEvent,
  GameChangedEvent,
  GameEndedEvent,
  GameInvitedEvent,
  GameMovedEvent,
} from '../events/game.events.js';
import { BlockChangedEvent } from '../events/user.events.js';
import type { Prisma } from '../generated/prisma/client.js';
import { VisibilityService } from '../moderation/visibility.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { toUserSettings } from '../users/users.mapper.js';
import { GameRoomsService } from './game-rooms.service.js';
import { gameSelect, gameSummarySelect, seatOf, toGame, toGameSummary } from './games.mapper.js';
import { RULES } from './games.rules.js';

/** What the referee reads of a game before deciding anything about it. */
const refereeSelect = {
  id: true,
  type: true,
  status: true,
  mode: true,
  baseSeconds: true,
  incrementSeconds: true,
  visibility: true,
  createdById: true,
  firstPlayerId: true,
  secondPlayerId: true,
  position: true,
  moveCount: true,
  turnSeat: true,
  deadlineAt: true,
  firstClockMs: true,
  secondClockMs: true,
  drawOfferedBySeat: true,
  lastMoveAt: true,
  rematchOfId: true,
} satisfies Prisma.GameSelect;
type RefereeRow = Prisma.GameGetPayload<{ select: typeof refereeSelect }>;

/** A game with fewer moves than this never counted: giving it up or letting it time out is no loss. */
const COUNTS_FROM_MOVES = 2;
/** How many games the lists answer at once where they are not paged. */
const OPEN_GAMES_MAX = 200;
const WATCH_LIST_MAX = 30;
const MOVED_ON = 'The game has moved on: look at the board again';

const playersOf = (game: { firstPlayerId: string; secondPlayerId: string }): [string, string] => [
  game.firstPlayerId,
  game.secondPlayerId,
];
const playedBy = (userId: string): Prisma.GameWhereInput => ({
  OR: [{ firstPlayerId: userId }, { secondPlayerId: userId }],
});

/**
 * Turn-based games between two members (ADR 0032). This is the referee and the clerk: it takes
 * invitations and their answers, judges every move with the game's rules (`RULES`, shared with
 * the browser), keeps the record, and ends games on the board, on the clock, by a resignation
 * or by a draw both took. Every change of a game is one guarded `UPDATE` (`status` and
 * `move_count` as they were read), so two requests at once cannot both win, and it is followed
 * by events: `GameChangedEvent` for the sockets, the others for whoever tells people.
 *
 * No timer runs for a clock. A live game keeps what each seat had left at the last move and
 * when that was; `deadline_at` is when the player to move is out of time, checked when a move
 * arrives, when a player claims it, and by the frequent job for the games nobody looks at. The
 * clock is a parameter wherever a test wants a time of its own.
 */
@Injectable()
export class GamesService {
  private readonly logger = new Logger(GamesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventEmitter2,
    private readonly assets: AssetsService,
    private readonly visibility: VisibilityService,
    private readonly rooms: GameRoomsService,
  ) {}

  /** An invitation to a game: `input.plays` is the seat the inviter takes, a coin by default. */
  async invite(userId: string, input: CreateGameData): Promise<Game> {
    if (input.opponentId === userId) {
      throw badRequest('Invite someone else', { opponentId: 'Invite someone else' });
    }
    await this.assertInvitable(userId, input.opponentId);
    const pace = GAME_PACES[input.pace];
    const inviterFirst =
      input.plays === 'first' || (input.plays === 'random' && randomInt(2) === 0);
    const id = await this.createInvitation(userId, input.opponentId, {
      type: input.type,
      mode: pace.mode,
      baseSeconds: pace.baseSeconds,
      incrementSeconds: pace.incrementSeconds,
      visibility: input.visibility,
      createdById: userId,
      firstPlayerId: inviterFirst ? userId : input.opponentId,
      secondPlayerId: inviterFirst ? input.opponentId : userId,
      position: RULES[input.type].start(),
    });
    await this.invited(id, userId, input.opponentId);
    return this.read(id, userId);
  }

  /**
   * Whether `userId` may invite `opponentId` now: a confirmed member, not suspended, not blocked
   * either way, who takes invitations from them (their `gameInvites`). A rematch is an invitation
   * too and asks the same: it skipped the member's own choice (audit 2026-12-18).
   */
  private async assertInvitable(userId: string, opponentId: string): Promise<void> {
    const opponent = await this.prisma.user.findUnique({
      where: { id: opponentId },
      select: {
        id: true,
        name: true,
        suspendedAt: true,
        emailVerifiedAt: true,
        settings: true,
        // Whether the invited member follows the inviter, for "the people I follow".
        following: { where: { followeeId: userId }, select: { followeeId: true } },
      },
    });
    if (!opponent || opponent.suspendedAt !== null || opponent.emailVerifiedAt === null) {
      throw notFound('User not found');
    }
    await this.visibility.assertNotBlocked(userId, opponent.id);
    const { gameInvites } = toUserSettings(opponent.settings);
    if (
      gameInvites === 'nobody' ||
      (gameInvites === 'following' && opponent.following.length === 0)
    ) {
      throw forbidden(`${opponent.name} is not taking invitations to games`);
    }
  }

  /**
   * Writes an invitation once there is room for it. Both members' rows are held, in one order,
   * while the room is counted and the row written: two invitations between them, or two from one
   * member at the cap, could otherwise both pass the counts (audit 2026-12-18).
   */
  private async createInvitation(
    userId: string,
    opponentId: string,
    data: Prisma.GameUncheckedCreateInput,
  ): Promise<string> {
    const [low, high] = [userId, opponentId].toSorted();
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT 1 FROM users WHERE id IN (${low}::uuid, ${high}::uuid) ORDER BY id FOR NO KEY UPDATE`;
      await this.assertRoomForAnInvitation(tx, userId, opponentId);
      return (await tx.game.create({ data, select: { id: true } })).id;
    });
  }

  /** One invitation between two members at a time, and not a pile of them from one. */
  private async assertRoomForAnInvitation(
    tx: Prisma.TransactionClient,
    userId: string,
    opponentId: string,
  ): Promise<void> {
    const [between, mine] = await Promise.all([
      tx.game.count({
        where: {
          status: 'invited',
          OR: [
            { firstPlayerId: userId, secondPlayerId: opponentId },
            { firstPlayerId: opponentId, secondPlayerId: userId },
          ],
        },
      }),
      tx.game.count({ where: { status: 'invited', createdById: userId } }),
    ]);
    if (between > 0) {
      throw conflict('An invitation between the two of you is already waiting for an answer');
    }
    if (mine >= GAME_OPEN_INVITES_MAX) {
      throw badRequest(
        `You have ${GAME_OPEN_INVITES_MAX} invitations waiting, which is the most at once. Take one back or wait for an answer.`,
      );
    }
  }

  private async invited(gameId: string, inviterId: string, inviteeId: string): Promise<void> {
    await this.events.emitAsync(
      GameInvitedEvent.EVENT,
      new GameInvitedEvent(gameId, inviterId, inviteeId),
    );
    await this.changed(gameId, [inviterId, inviteeId]);
  }

  /** The invited member says yes: the game starts, the first seat to move. */
  async accept(userId: string, gameId: string, now = new Date()): Promise<Game> {
    const game = await this.mine(gameId, userId);
    if (game.createdById === userId) {
      throw forbidden('The invitation is for the other player to answer');
    }
    if (game.status !== 'invited') throw conflict('This invitation is no longer open');
    await this.visibility.assertNotBlocked(userId, game.createdById);
    const active = await this.prisma.game.count({
      where: { status: 'active', ...playedBy(userId) },
    });
    if (active >= GAME_ACTIVE_MAX) {
      throw badRequest(
        `You have ${GAME_ACTIVE_MAX} games under way, which is the most at once. Finish one first.`,
      );
    }
    const clock = game.mode === 'live' ? game.baseSeconds * 1000 : null;
    const claimed = await this.prisma.game.updateMany({
      where: { id: gameId, status: 'invited' },
      data: {
        status: 'active',
        startedAt: now,
        lastMoveAt: now,
        turnSeat: 0,
        firstClockMs: clock,
        secondClockMs: clock,
        deadlineAt: this.deadline(game, 0, clock, now),
      },
    });
    if (claimed.count !== 1) throw conflict('This invitation is no longer open');
    await this.answered(game, true);
    return this.read(gameId, userId);
  }

  /** No, from either side: the invited member declines, the inviter takes the invitation back. */
  async refuse(userId: string, gameId: string, now = new Date()): Promise<Game> {
    const game = await this.mine(gameId, userId);
    if (game.status !== 'invited') throw conflict('This invitation is no longer open');
    const claimed = await this.prisma.game.updateMany({
      where: { id: gameId, status: 'invited' },
      data: { status: game.createdById === userId ? 'cancelled' : 'declined', finishedAt: now },
    });
    if (claimed.count !== 1) throw conflict('This invitation is no longer open');
    await this.answered(game, false);
    return this.read(gameId, userId);
  }

  private async answered(game: RefereeRow, accepted: boolean): Promise<void> {
    const [first, second] = playersOf(game);
    const inviteeId = game.createdById === first ? second : first;
    await this.events.emitAsync(
      GameAnsweredEvent.EVENT,
      new GameAnsweredEvent(game.id, game.createdById, inviteeId, accepted),
    );
    await this.changed(game.id, [first, second]);
  }

  /**
   * A move. `input.ply` is how many moves the sender saw: when the game has moved on since (a
   * second tab, a double press) it is a 409, and the same guard is in the `UPDATE`, so of two
   * moves at one moment exactly one is played. A live move that arrives after its player's time
   * is not played: the game is lost on the clock.
   */
  async move(
    userId: string,
    gameId: string,
    input: PlayMoveInput,
    now = new Date(),
  ): Promise<Game> {
    const game = await this.mine(gameId, userId);
    if (game.status !== 'active') throw conflict('This game is not being played');
    const seat = this.seatOf(game, userId);
    if (input.ply !== game.moveCount) throw conflict(MOVED_ON);
    if (game.turnSeat !== seat) throw conflict('It is not your move');
    if (game.deadlineAt !== null && now.getTime() > game.deadlineAt.getTime()) {
      await this.timeOut(game, now);
      throw conflict('Your time ran out');
    }

    const record = await this.prisma.gameMove.findMany({
      where: { gameId },
      orderBy: { ply: 'asc' },
      select: { notation: true },
    });
    const played = RULES[game.type].play(
      { position: game.position, moves: record.map((move) => move.notation) },
      input.move,
      seat,
    );
    if (!played.ok) throw validationError({ move: played.error });

    // A live clock runs from the last move, once its player has made a first one.
    const clocks: [number | null, number | null] = [game.firstClockMs, game.secondClockMs];
    const spentMs =
      game.mode === 'live' && game.lastMoveAt !== null
        ? Math.max(0, now.getTime() - game.lastMoveAt.getTime())
        : null;
    if (spentMs !== null && game.moveCount >= COUNTS_FROM_MOVES) {
      clocks[seat] = (clocks[seat] ?? 0) - spentMs + game.incrementSeconds * 1000;
    }
    const next = otherSeat(seat);
    const [first, second] = playersOf(game);
    const end = played.end;
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.game.updateMany({
        where: { id: gameId, status: 'active', moveCount: input.ply },
        data: {
          position: played.position,
          moveCount: { increment: 1 },
          lastMoveAt: now,
          firstClockMs: clocks[0],
          secondClockMs: clocks[1],
          // Moving on is how an offer is declined; one's own stands until it is answered.
          drawOfferedBySeat: game.drawOfferedBySeat === seat ? seat : null,
          ...(end
            ? this.over(end, [first, second], now)
            : {
                turnSeat: next,
                deadlineAt: this.deadline(game, input.ply + 1, clocks[next], now),
              }),
        },
      });
      if (claimed.count !== 1) throw conflict(MOVED_ON);
      await tx.gameMove.create({
        data: { gameId, ply: input.ply, seat, notation: played.notation, spentMs, createdAt: now },
      });
    });
    if (end) {
      const winnerId = end.winner === null ? null : end.winner === 0 ? first : second;
      await this.ended(game, true, winnerId, userId);
    } else {
      await this.events.emitAsync(
        GameMovedEvent.EVENT,
        new GameMovedEvent(gameId, userId, next === 0 ? first : second),
      );
      await this.changed(gameId, [first, second]);
    }
    return this.read(gameId, userId);
  }

  /** Giving the game up: the other player wins, unless it had not really begun. */
  async resign(userId: string, gameId: string, now = new Date()): Promise<Game> {
    const game = await this.mine(gameId, userId);
    if (game.status !== 'active') throw conflict('This game is not being played');
    await this.assertClockRunning(game, now);
    const [first, second] = playersOf(game);
    const counts = game.moveCount >= COUNTS_FROM_MOVES;
    const winnerId = userId === first ? second : first;
    const claimed = await this.prisma.game.updateMany({
      where: { id: gameId, status: 'active', moveCount: game.moveCount },
      data: counts
        ? this.over(
            { winner: otherSeat(this.seatOf(game, userId)), reason: 'resignation' },
            [first, second],
            now,
          )
        : this.neverCounted(now),
    });
    if (claimed.count !== 1) throw conflict(MOVED_ON);
    await this.ended(game, counts, counts ? winnerId : null, userId);
    return this.read(gameId, userId);
  }

  /**
   * Offering a draw, which is also how one is accepted: when the other player's offer stands,
   * the game is drawn. An offer stands until it is answered, withdrawn, or the other moves.
   */
  async offerDraw(userId: string, gameId: string, now = new Date()): Promise<Game> {
    const game = await this.mine(gameId, userId);
    if (game.status !== 'active') throw conflict('This game is not being played');
    if (game.moveCount < COUNTS_FROM_MOVES) throw badRequest('Make a move first');
    await this.assertClockRunning(game, now);
    const seat = this.seatOf(game, userId);
    const [first, second] = playersOf(game);
    if (game.drawOfferedBySeat === otherSeat(seat)) {
      const claimed = await this.prisma.game.updateMany({
        where: { id: gameId, status: 'active', drawOfferedBySeat: otherSeat(seat) },
        data: this.over({ winner: null, reason: 'agreement' }, [first, second], now),
      });
      if (claimed.count !== 1) throw conflict(MOVED_ON);
      await this.ended(game, true, null, userId);
    } else if (game.drawOfferedBySeat === null) {
      await this.prisma.game.updateMany({
        where: { id: gameId, status: 'active', drawOfferedBySeat: null },
        data: { drawOfferedBySeat: seat },
      });
      await this.changed(gameId, [first, second]);
    }
    return this.read(gameId, userId);
  }

  /** Declining the other player's offer, or taking one's own back. */
  async clearDraw(userId: string, gameId: string): Promise<Game> {
    const game = await this.mine(gameId, userId);
    if (game.status === 'active' && game.drawOfferedBySeat !== null) {
      await this.prisma.game.updateMany({
        where: { id: gameId, status: 'active' },
        data: { drawOfferedBySeat: null },
      });
      await this.changed(gameId, playersOf(game));
    }
    return this.read(gameId, userId);
  }

  /**
   * What a player asks once the clock of the player to move ran out comes too late: the game is
   * over on time, as for a move (audit 2026-12-18: the one who had run out could still agree to
   * a draw offered before, and either could resign a game already lost on time).
   */
  private async assertClockRunning(game: RefereeRow, now: Date): Promise<void> {
    if (game.deadlineAt !== null && now.getTime() > game.deadlineAt.getTime()) {
      await this.timeOut(game, now);
      throw conflict('The time on the clock ran out');
    }
  }

  /**
   * A player says the clock has run out (their own or the other's; the browser counts down and
   * asks when it reaches zero). The stored times decide: 409 while there is time left.
   */
  async claimTimeout(userId: string, gameId: string, now = new Date()): Promise<Game> {
    const game = await this.mine(gameId, userId);
    if (game.status !== 'active') return this.read(gameId, userId);
    if (game.deadlineAt === null || now.getTime() < game.deadlineAt.getTime()) {
      throw conflict('There is still time on the clock');
    }
    await this.timeOut(game, now);
    return this.read(gameId, userId);
  }

  /**
   * Once more with the seats swapped, as an invitation the other player answers. A game has one
   * rematch: when the other asked first, asking is accepting; asking twice changes nothing.
   */
  async rematch(userId: string, gameId: string, now = new Date()): Promise<Game> {
    const game = await this.mine(gameId, userId);
    if (game.status !== 'finished') throw conflict('A rematch follows a finished game');
    const existing = await this.prisma.game.findUnique({
      where: { rematchOfId: gameId },
      select: { id: true, status: true, createdById: true },
    });
    if (existing) {
      return existing.status === 'invited' && existing.createdById !== userId
        ? this.accept(userId, existing.id, now)
        : this.read(existing.id, userId);
    }
    const [first, second] = playersOf(game);
    const opponentId = userId === first ? second : first;
    await this.assertInvitable(userId, opponentId);
    const id = await this.createInvitation(userId, opponentId, {
      type: game.type,
      mode: game.mode,
      baseSeconds: game.baseSeconds,
      incrementSeconds: game.incrementSeconds,
      visibility: game.visibility,
      createdById: userId,
      firstPlayerId: second,
      secondPlayerId: first,
      position: RULES[game.type].start(),
      rematchOfId: gameId,
    });
    await this.invited(id, userId, opponentId);
    // The page of the game that was played shows where the next one is.
    await this.changed(gameId, [first, second]);
    return this.read(id, userId);
  }

  /**
   * The game with its record, for a player or for someone who may watch it; a 404 to anyone
   * else. A member who opens a game they are not playing is counted among those who watched it.
   */
  async get(viewerId: string, gameId: string): Promise<Game> {
    const row = await this.prisma.game.findUnique({ where: { id: gameId }, select: gameSelect });
    if (!row || !(await this.maySee(viewerId, { ...row, ...this.idsOf(row) }))) {
      throw notFound('Game not found');
    }
    const players = [row.firstPlayer.id, row.secondPlayer.id];
    if (!players.includes(viewerId)) {
      await this.prisma.gameWatcher.createMany({
        data: { gameId, userId: viewerId },
        skipDuplicates: true,
      });
    }
    return toGame(row, this.assets.base, viewerId, this.rooms.watchers(gameId, players));
  }

  /**
   * The viewer's own games. `open`: invitations both ways and games being played, all of them
   * (their number is capped where they are made). `finished`: the newest first, in pages.
   */
  async listMine(userId: string, query: GamesQuery): Promise<Paginated<GameSummary>> {
    const map = (row: Prisma.GameGetPayload<{ select: typeof gameSummarySelect }>) =>
      toGameSummary(row, this.assets.base, userId);
    if (query.status === 'open') {
      const rows = await this.prisma.game.findMany({
        where: { status: { in: ['invited', 'active'] }, ...playedBy(userId) },
        select: gameSummarySelect,
        orderBy: [{ lastMoveAt: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }],
        take: OPEN_GAMES_MAX,
      });
      return { items: rows.map(map), nextCursor: null };
    }
    const cursor = decodeCursor(query.cursor);
    const rows = await this.prisma.game.findMany({
      where: {
        status: 'finished',
        finishedAt: { not: null },
        AND: [
          playedBy(userId),
          cursor
            ? {
                OR: [
                  { finishedAt: { lt: cursor.createdAt } },
                  { finishedAt: cursor.createdAt, id: { lt: cursor.id } },
                ],
              }
            : {},
        ],
      },
      select: gameSummarySelect,
      orderBy: [{ finishedAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
    });
    return paginateBy(
      rows,
      query.limit,
      (row) => ({ createdAt: row.finishedAt ?? row.createdAt, id: row.id }),
      map,
    );
  }

  /**
   * Games being played that the viewer may watch: the public ones, and those shown to the
   * followers of a player the viewer follows; never their own, never one with a player on
   * either side of a block with them. The one moved in last comes first.
   */
  async watchable(viewerId: string): Promise<Paginated<GameSummary>> {
    const hidden = [viewerId, ...(await this.visibility.blockedIds(viewerId))];
    const followedByViewer = { followers: { some: { followerId: viewerId } } };
    const rows = await this.prisma.game.findMany({
      where: {
        status: 'active',
        firstPlayerId: { notIn: hidden },
        secondPlayerId: { notIn: hidden },
        OR: [
          { visibility: 'public' },
          {
            visibility: 'followers',
            OR: [{ firstPlayer: followedByViewer }, { secondPlayer: followedByViewer }],
          },
        ],
      },
      select: gameSummarySelect,
      orderBy: [{ lastMoveAt: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }],
      take: WATCH_LIST_MAX,
    });
    return {
      items: rows.map((row) => toGameSummary(row, this.assets.base, viewerId)),
      nextCursor: null,
    };
  }

  /**
   * The players of a game the member may have open (for the socket's room), or null. The
   * players themselves always; anyone else only a game that is being played or was, by the
   * game's visibility.
   */
  async playersFor(viewerId: string, gameId: string): Promise<[string, string] | null> {
    const game = await this.prisma.game.findUnique({
      where: { id: gameId },
      select: { status: true, visibility: true, firstPlayerId: true, secondPlayerId: true },
    });
    return game && (await this.maySee(viewerId, game)) ? playersOf(game) : null;
  }

  private async maySee(
    viewerId: string,
    game: Pick<RefereeRow, 'status' | 'visibility' | 'firstPlayerId' | 'secondPlayerId'>,
  ): Promise<boolean> {
    const players = playersOf(game);
    if (players.includes(viewerId)) return true;
    if (game.visibility === 'players') return false;
    if (game.status !== 'active' && game.status !== 'finished') return false;
    const blocked = await this.visibility.blockedIds(viewerId);
    if (players.some((id) => blocked.includes(id))) return false;
    if (game.visibility === 'public') return true;
    const follows = await this.prisma.follow.count({
      where: { followerId: viewerId, followeeId: { in: players } },
    });
    return follows > 0;
  }

  /**
   * Housekeeping (the frequent jobs): games whose player to move is out of time are ended as
   * the clock says, and invitations nobody answered are taken back. Returns how many it settled.
   */
  async endOverdue(now: Date): Promise<number> {
    let settled = 0;
    const overdue = await this.prisma.game.findMany({
      where: { status: 'active', deadlineAt: { lte: now } },
      select: refereeSelect,
      take: OPEN_GAMES_MAX,
    });
    for (const game of overdue) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- a handful of games, one at a time
        if (await this.timeOut(game, now)) settled += 1;
      } catch (error) {
        this.logger.error({ err: error, gameId: game.id }, 'Could not end a game on time');
      }
    }
    const stale = await this.prisma.game.findMany({
      where: {
        status: 'invited',
        OR: (['correspondence', 'live'] as const).map((mode) => ({
          mode,
          createdAt: { lte: new Date(now.getTime() - GAME_INVITE_LIFETIME_SECONDS[mode] * 1000) },
        })),
      },
      select: refereeSelect,
      take: OPEN_GAMES_MAX,
    });
    for (const game of stale) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- a handful of invitations, one at a time
        const claimed = await this.prisma.game.updateMany({
          where: { id: game.id, status: 'invited' },
          data: { status: 'cancelled', finishedAt: now },
        });
        if (claimed.count === 1) {
          // oxlint-disable-next-line no-await-in-loop -- as above
          await this.answered(game, false);
          settled += 1;
        }
      } catch (error) {
        this.logger.error({ err: error, gameId: game.id }, 'Could not take back an invitation');
      }
    }
    return settled;
  }

  /**
   * A block ends what the two had going (ADR 0016): invitations between them are off, and the
   * member who blocks gives up the games they were playing against the other.
   */
  @OnEvent(BlockChangedEvent.EVENT)
  async onBlockChanged(event: BlockChangedEvent): Promise<void> {
    try {
      if (!(await this.visibility.isBlockedBetween(event.blockerId, event.blockedId))) return;
      const games = await this.prisma.game.findMany({
        where: {
          status: { in: ['invited', 'active'] },
          OR: [
            { firstPlayerId: event.blockerId, secondPlayerId: event.blockedId },
            { firstPlayerId: event.blockedId, secondPlayerId: event.blockerId },
          ],
        },
        select: { id: true, status: true },
      });
      for (const game of games) {
        // Each on its own: one that moved on at this moment (a 409) used to stop the others
        // (audit 2026-12-18).
        try {
          // oxlint-disable-next-line no-await-in-loop -- the few games two members share
          await (game.status === 'invited'
            ? this.refuse(event.blockerId, game.id)
            : this.resign(event.blockerId, game.id));
        } catch (error) {
          this.logger.warn(
            { err: error, gameId: game.id, blockerId: event.blockerId },
            'Could not end a game across a block',
          );
        }
      }
    } catch (error) {
      this.logger.error(
        { err: error, blockerId: event.blockerId, blockedId: event.blockedId },
        'Could not end the games across a block',
      );
    }
  }

  /**
   * The player to move is out of time: the game is lost on the clock (or drawn, where the other
   * side could never win), unless it had not really begun, in which case it never counted.
   * False when the game moved on in the meantime.
   */
  private async timeOut(game: RefereeRow, now: Date): Promise<boolean> {
    const flagged = seatOf(game.turnSeat) ?? 0;
    const players = playersOf(game);
    const counts = game.moveCount >= COUNTS_FROM_MOVES;
    const end = RULES[game.type].outOfTime(game.position, flagged);
    const claimed = await this.prisma.game.updateMany({
      where: { id: game.id, status: 'active', moveCount: game.moveCount },
      data: counts
        ? {
            ...this.over(end, players, now),
            // The clock that ran out reads zero from now on.
            ...(game.mode === 'live'
              ? flagged === 0
                ? { firstClockMs: 0 }
                : { secondClockMs: 0 }
              : {}),
          }
        : this.neverCounted(now),
    });
    if (claimed.count !== 1) return false;
    const winnerId = counts && end.winner !== null ? players[end.winner] : null;
    await this.ended(game, counts, winnerId, null);
    return true;
  }

  /** What a finished game's row says. */
  private over(
    end: GameEnd,
    players: readonly [string, string],
    now: Date,
  ): Prisma.GameUncheckedUpdateManyInput {
    return {
      status: 'finished',
      finishedAt: now,
      turnSeat: null,
      deadlineAt: null,
      drawOfferedBySeat: null,
      winnerId: end.winner === null ? null : players[end.winner],
      endReason: end.reason,
    };
  }

  /** A game given up or timed out before both had moved: over, with nothing to record. */
  private neverCounted(now: Date): Prisma.GameUncheckedUpdateManyInput {
    return {
      status: 'cancelled',
      finishedAt: now,
      turnSeat: null,
      deadlineAt: null,
      drawOfferedBySeat: null,
    };
  }

  /**
   * When the player to move after `moveCount` moves is out of time: their days for a move by
   * correspondence; in a live game what their clock holds, or the grace for a first move.
   */
  private deadline(
    game: Pick<RefereeRow, 'mode' | 'baseSeconds'>,
    moveCount: number,
    clockMs: number | null,
    now: Date,
  ): Date {
    if (game.mode === 'correspondence') return new Date(now.getTime() + game.baseSeconds * 1000);
    if (moveCount < COUNTS_FROM_MOVES) {
      return new Date(now.getTime() + LIVE_FIRST_MOVE_SECONDS * 1000);
    }
    return new Date(now.getTime() + Math.max(0, clockMs ?? 0));
  }

  private async ended(
    game: RefereeRow,
    finished: boolean,
    winnerId: string | null,
    endedById: string | null,
  ): Promise<void> {
    const players = playersOf(game);
    await this.events.emitAsync(
      GameEndedEvent.EVENT,
      new GameEndedEvent(
        game.id,
        players,
        finished,
        winnerId,
        endedById,
        game.visibility !== 'players',
      ),
    );
    await this.changed(game.id, players);
  }

  private async changed(gameId: string, playerIds: readonly string[]): Promise<void> {
    await this.events.emitAsync(GameChangedEvent.EVENT, new GameChangedEvent(gameId, playerIds));
  }

  /** The game for one of its players; to anyone else it is not there. */
  private async mine(gameId: string, userId: string): Promise<RefereeRow> {
    const game = await this.prisma.game.findFirst({
      where: { id: gameId, ...playedBy(userId) },
      select: refereeSelect,
    });
    if (!game) throw notFound('Game not found');
    return game;
  }

  private seatOf(game: RefereeRow, userId: string): Seat {
    return game.firstPlayerId === userId ? 0 : 1;
  }

  private idsOf(row: { firstPlayer: { id: string }; secondPlayer: { id: string } }) {
    return { firstPlayerId: row.firstPlayer.id, secondPlayerId: row.secondPlayer.id };
  }

  private async read(gameId: string, viewerId: string): Promise<Game> {
    const row = await this.prisma.game.findUniqueOrThrow({
      where: { id: gameId },
      select: gameSelect,
    });
    const players = [row.firstPlayer.id, row.secondPlayer.id];
    return toGame(row, this.assets.base, viewerId, this.rooms.watchers(gameId, players));
  }
}
