import { Logger, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OnEvent } from '@nestjs/event-emitter';
import {
  ConnectedSocket,
  MessageBody,
  type OnGatewayConnection,
  type OnGatewayDisconnect,
  type OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import {
  type ApiError,
  type ConversationReadPayload,
  type ConversationRef,
  type MarkReadAck,
  type MessageAck,
  type PostLinkPayload,
  SOCKET_EVENTS,
  type StoryNewPayload,
  type TypingUpdate,
  type UserSummary,
  markReadPayloadSchema,
  sendMessagePayloadSchema,
  typingPayloadSchema,
} from '@beso/shared';
import {
  GAME_SOCKET_EVENTS,
  type GameRef,
  type GameWatchAck,
  type GameWatchers,
  gameRefSchema,
} from '@beso/shared/games';
import type { DefaultEventsMap, Server, Socket } from 'socket.io';
import { fieldsFromIssues, toApiError } from '../common/errors.js';
import type { Env } from '../config/env.js';
import { ConversationsService } from '../conversations/conversations.service.js';
import { ActivityRecordedEvent } from '../events/activity.events.js';
import { SessionsEndedEvent, SessionsRevokedEvent } from '../events/auth.events.js';
import { GameChangedEvent } from '../events/game.events.js';
import { GameRoomsService } from '../games/game-rooms.service.js';
import { GamesService } from '../games/games.service.js';
import {
  ConversationDeletedEvent,
  ConversationLeftEvent,
  ConversationReadEvent,
  ConversationUpdatedEvent,
  MessageDeletedEvent,
  MessageSentEvent,
  MessageUpdatedEvent,
} from '../events/conversation.events.js';
import { NotificationCreatedEvent } from '../events/notification.events.js';
import { PostLinkResolvedEvent } from '../events/post.events.js';
import { StoryCreatedEvent } from '../events/story.events.js';
import {
  BlockChangedEvent,
  ProfileUpdatedEvent,
  UserSettingsChangedEvent,
} from '../events/user.events.js';
import { VisibilityService } from '../moderation/visibility.service.js';
import { AccessTokensService } from '../tokens/access-tokens.service.js';
import { SignInsService } from '../tokens/sign-ins.service.js';
import { UsersService } from '../users/users.service.js';
import { authenticateSocket } from './handshake.js';
import { PresenceService } from './presence.service.js';
import { SocketRateLimiter } from './rate-limiter.js';

type SocketData = {
  userId: string;
  /** The sign-in the socket was opened under: it is cut when that session ends (ADR 0031). */
  signInId: string;
  expiresAt: Date | null;
  /** Typing relays of this socket, in order (see onTyping). */
  typingQueue?: Promise<void>;
  /** The games this socket has open, with their players (ADR 0032): left on disconnect. */
  games?: Map<string, readonly string[]>;
  /** Watching and unwatching games, in order (see onGameWatch). */
  gameQueue?: Promise<unknown>;
};
type ChatSocket = Socket<DefaultEventsMap, DefaultEventsMap, DefaultEventsMap, SocketData>;

export const userRoom = (userId: string): string => `user:${userId}`;
/** Everyone with that game open: the players and whoever watches (ADR 0032). */
export const gameRoom = (gameId: string): string => `game:${gameId}`;
/** Games a socket may have open at once; a member watches one, perhaps a few in tabs. */
const GAMES_PER_SOCKET = 10;
const userRooms = (userIds: readonly string[]): string[] => userIds.map(userRoom);
/** Sockets whose user is in the presence list; a socket still being set up gets no list. */
export const PRESENCE_ROOM = 'presence';

/** Default for `SOCKET_MAX_PER_USER`: open sockets per user (tabs/devices); more are refused at handshake. */
export const MAX_SOCKETS_PER_USER = 5;
/**
 * Default for `SOCKET_CONNECTS_PER_MINUTE`: authenticated handshakes per user and minute,
 * accepted or not. Plenty for a few tabs on a flaky network, not for a connect/disconnect loop
 * (each one costs a lookup and a broadcast). Both limits are per user, so a test run in which
 * every browser is the same member raises them through the environment.
 */
export const CONNECT_LIMIT = { limit: 30, windowMs: 60_000 };
/** Presence changes within this window go out as one broadcast of the list. */
export const PRESENCE_BROADCAST_DELAY_MS = 1000;
export const SEND_LIMIT = { limit: 60, windowMs: 60_000 };
const READ_LIMIT = { limit: 120, windowMs: 60_000 };
/** A composer signals at most every few seconds; anything faster is a misbehaving client. */
const TYPING_LIMIT = { limit: 120, windowMs: 60_000 };

type AckFailure = { ok: false; error: ApiError };

const tooMany = (message: string): AckFailure => ({
  ok: false,
  error: { statusCode: 429, code: 'TOO_MANY_REQUESTS', message },
});

/**
 * Presence and messaging on the same HTTP server as the REST API.
 * Every socket is authenticated at handshake and lives at most as long as its
 * access token; nothing about the user is trusted from the client. Messages
 * are persisted by ConversationsService and delivered here through domain
 * events to every member's room, so HTTP and socket sends behave alike.
 */
@WebSocketGateway()
export class ChatGateway
  implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect, OnModuleDestroy
{
  @WebSocketServer()
  server!: Server;

  private readonly logger = new Logger(ChatGateway.name);
  private readonly sendLimiter = new SocketRateLimiter(SEND_LIMIT.limit, SEND_LIMIT.windowMs);
  private readonly readLimiter = new SocketRateLimiter(READ_LIMIT.limit, READ_LIMIT.windowMs);
  private readonly typingLimiter = new SocketRateLimiter(TYPING_LIMIT.limit, TYPING_LIMIT.windowMs);
  private readonly connectLimiter: SocketRateLimiter;
  private readonly maxSocketsPerUser: number;
  /** Accepted handshakes per user. Presence fills in later (after a lookup), so the cap counts here. */
  private readonly socketsByUser = new Map<string, number>();
  private presenceTimer: ReturnType<typeof setTimeout> | undefined;
  /** Lists go out one after the other, so a slow lookup never lets an older list arrive last. */
  private presenceQueue: Promise<void> = Promise.resolve();

  constructor(
    private readonly tokens: AccessTokensService,
    private readonly signIns: SignInsService,
    private readonly users: UsersService,
    private readonly presence: PresenceService,
    private readonly conversations: ConversationsService,
    private readonly visibility: VisibilityService,
    private readonly games: GamesService,
    private readonly gameRooms: GameRoomsService,
    config: ConfigService<Env, true>,
  ) {
    this.maxSocketsPerUser = config.get('SOCKET_MAX_PER_USER', { infer: true });
    this.connectLimiter = new SocketRateLimiter(
      config.get('SOCKET_CONNECTS_PER_MINUTE', { infer: true }),
      CONNECT_LIMIT.windowMs,
    );
  }

  afterInit(server: Server): void {
    server.use((socket: ChatSocket, next) => {
      void (async () => {
        const session = await authenticateSocket(socket, this.tokens).catch(() => undefined);
        if (!session) {
          next(new Error('Unauthorized'));
          return;
        }
        // Same refusal as the cap below, so the client backs off and knocks again later.
        if (!this.connectLimiter.allow(session.userId)) {
          next(new Error('Too many connections'));
          return;
        }
        const open = this.socketsByUser.get(session.userId) ?? 0;
        if (open >= this.maxSocketsPerUser) {
          next(new Error('Too many connections'));
          return;
        }
        // Closed while the session was being looked up: socket.io drops such a socket without a
        // "disconnect", so a slot taken for it was never given back (audit 2026-12-18). Open
        // here, it is still open when socket.io looks, in the same turn, and will be connected.
        if (socket.conn.readyState !== 'open') {
          next(new Error('Connection closed'));
          return;
        }
        this.socketsByUser.set(session.userId, open + 1);
        socket.data.userId = session.userId;
        socket.data.signInId = session.signInId;
        socket.data.expiresAt = session.expiresAt;
        next();
      })();
    });
  }

  async handleConnection(socket: ChatSocket): Promise<void> {
    const userId = socket.data.userId;
    this.expireWithToken(socket);

    // Nest drops the promise this hook returns, so nothing may escape it: an unhandled
    // rejection (a database hiccup during a reconnect wave) would end the process.
    try {
      const profile = await this.users.presenceProfile(userId);
      if (!profile || socket.disconnected) {
        socket.disconnect(true);
        return;
      }
      await socket.join(userRoom(userId));
      // Hidden by their own choice (R23): in nobody's list, and given nobody's. Everything else
      // about the socket is as for anyone.
      if (!profile.visible) {
        socket.emit(SOCKET_EVENTS.presenceUpdate, []);
        return;
      }
      const { user } = profile;

      const cameOnline = this.presence.add(user, socket.id);
      if (socket.disconnected) {
        // Dropped while we were looking the user up: undo without ever showing them online.
        this.presence.remove(userId, socket.id);
        return;
      }
      // Only now: a broadcast that was already scheduled must not reach a socket whose user it
      // leaves out.
      await socket.join(PRESENCE_ROOM);
      if (cameOnline) {
        // Everyone, this socket included, gets the list with the next broadcast.
        this.broadcastPresence();
      } else {
        // Another tab of a user who is already online: only that tab needs the list.
        socket.emit(SOCKET_EVENTS.presenceUpdate, await this.presenceFor(userId));
      }
    } catch (error) {
      this.logger.error({ err: error, userId }, 'Could not set up a socket connection');
      // Close the transport, not the namespace: the client then reconnects on its own with
      // back-off, as after a network drop, instead of treating it as an ended session.
      // handleDisconnect cleans up whatever was registered.
      socket.conn.close();
    }
  }

  handleDisconnect(socket: ChatSocket): void {
    const userId = socket.data.userId;
    if (!userId) return;
    const open = (this.socketsByUser.get(userId) ?? 1) - 1;
    if (open > 0) this.socketsByUser.set(userId, open);
    else this.socketsByUser.delete(userId);
    // The limiters keep counting: a member who closes the socket and opens another one is in
    // the same minute as before, with what is left of its allowance.
    if (this.presence.remove(userId, socket.id)) this.broadcastPresence();
    for (const [gameId, playerIds] of socket.data.games ?? []) {
      this.leftGame(gameId, userId, playerIds);
    }
  }

  /**
   * The socket has a game open (ADR 0032): it joins the game's room after the same check the
   * page's read makes (a player, or someone who may watch), so it is told when the game changes
   * and counts among those looking. The answer is how many watch; nobody is named.
   */
  @SubscribeMessage(GAME_SOCKET_EVENTS.watch)
  async onGameWatch(
    @ConnectedSocket() socket: ChatSocket,
    @MessageBody() body: unknown,
  ): Promise<GameWatchAck> {
    const userId = socket.data.userId;
    if (!this.readLimiter.allow(userId)) return tooMany('Too many requests, slow down');
    const parsed = gameRefSchema.safeParse(body);
    if (!parsed.success) {
      return {
        ok: false,
        error: {
          statusCode: 400,
          code: 'VALIDATION_ERROR',
          message: 'Validation failed',
          fields: fieldsFromIssues(parsed.error.issues),
        },
      };
    }
    // The check is async; chaining per socket keeps an "unwatch" from overtaking the "watch"
    // before it, and a second "watch" from counting the socket twice (audit 2026-12-18: either
    // left a watcher counted until the socket closed).
    const watching = (socket.data.gameQueue ?? Promise.resolve()).then(() =>
      this.watchGame(socket, userId, parsed.data.gameId),
    );
    socket.data.gameQueue = watching;
    return watching;
  }

  private async watchGame(
    socket: ChatSocket,
    userId: string,
    gameId: string,
  ): Promise<GameWatchAck> {
    try {
      const open = (socket.data.games ??= new Map<string, readonly string[]>());
      const known = open.get(gameId);
      if (known) return { ok: true, watchers: this.gameRooms.watchers(gameId, known) };
      if (open.size >= GAMES_PER_SOCKET) return tooMany('Too many games open at once');
      const playerIds = await this.games.playersFor(userId, gameId);
      if (!playerIds || socket.disconnected) {
        return {
          ok: false,
          error: { statusCode: 404, code: 'NOT_FOUND', message: 'Game not found' },
        };
      }
      open.set(gameId, playerIds);
      await socket.join(gameRoom(gameId));
      const watchers = this.gameRooms.watchers(gameId, playerIds);
      if (this.gameRooms.join(gameId, userId) && !playerIds.includes(userId)) {
        this.sendWatchers(gameId, playerIds);
        return { ok: true, watchers: watchers + 1 };
      }
      return { ok: true, watchers };
    } catch (error) {
      return { ok: false, error: toApiError(error) };
    }
  }

  /**
   * The socket closed the game; a payload that does not read is dropped, as for typing. It waits
   * for the socket's watching before it, which may still be checking the game.
   */
  @SubscribeMessage(GAME_SOCKET_EVENTS.unwatch)
  onGameUnwatch(@ConnectedSocket() socket: ChatSocket, @MessageBody() body: unknown): void {
    const parsed = gameRefSchema.safeParse(body);
    if (!parsed.success) return;
    const { gameId } = parsed.data;
    socket.data.gameQueue = (socket.data.gameQueue ?? Promise.resolve())
      .then(() => {
        const playerIds = socket.data.games?.get(gameId);
        if (!playerIds) return undefined;
        socket.data.games?.delete(gameId);
        void socket.leave(gameRoom(gameId));
        this.leftGame(gameId, socket.data.userId, playerIds);
        return undefined;
      })
      .catch((error: unknown) => this.logger.warn({ err: error, gameId }, 'Could not unwatch'));
  }

  private leftGame(gameId: string, userId: string, playerIds: readonly string[]): void {
    if (this.gameRooms.leave(gameId, userId) && !playerIds.includes(userId)) {
      this.sendWatchers(gameId, playerIds);
    }
  }

  private sendWatchers(gameId: string, playerIds: readonly string[]): void {
    const payload: GameWatchers = { gameId, count: this.gameRooms.watchers(gameId, playerIds) };
    this.server.to(gameRoom(gameId)).emit(GAME_SOCKET_EVENTS.watchers, payload);
  }

  /**
   * Something about a game changed (an invitation, its answer, a move, the end): the players,
   * wherever they are in the app, and whoever has the game open are told to read it again.
   * Only which game goes out: what each of them may see of it is the read's business.
   */
  @OnEvent(GameChangedEvent.EVENT)
  onGameChanged(event: GameChangedEvent): void {
    const payload: GameRef = { gameId: event.gameId };
    this.server
      .to([gameRoom(event.gameId), ...userRooms(event.playerIds)])
      .emit(GAME_SOCKET_EVENTS.update, payload);
  }

  @SubscribeMessage(SOCKET_EVENTS.messageSend)
  async onSend(
    @ConnectedSocket() socket: ChatSocket,
    @MessageBody() body: unknown,
  ): Promise<MessageAck> {
    const userId = socket.data.userId;
    if (!this.sendLimiter.allow(userId)) return tooMany('Too many messages, slow down');
    const parsed = sendMessagePayloadSchema.safeParse(body);
    if (!parsed.success) {
      return {
        ok: false,
        error: {
          statusCode: 400,
          code: 'VALIDATION_ERROR',
          message: 'Validation failed',
          fields: fieldsFromIssues(parsed.error.issues),
        },
      };
    }
    try {
      const { conversationId, ...input } = parsed.data;
      const message = await this.conversations.send(userId, conversationId, input);
      return { ok: true, message };
    } catch (error) {
      return { ok: false, error: toApiError(error) };
    }
  }

  @SubscribeMessage(SOCKET_EVENTS.messageRead)
  async onRead(
    @ConnectedSocket() socket: ChatSocket,
    @MessageBody() body: unknown,
  ): Promise<MarkReadAck> {
    const userId = socket.data.userId;
    if (!this.readLimiter.allow(userId)) return tooMany('Too many requests, slow down');
    const parsed = markReadPayloadSchema.safeParse(body);
    if (!parsed.success) {
      return {
        ok: false,
        error: {
          statusCode: 400,
          code: 'VALIDATION_ERROR',
          message: 'Validation failed',
          fields: fieldsFromIssues(parsed.error.issues),
        },
      };
    }
    try {
      const { readAt } = await this.conversations.markRead(userId, parsed.data.conversationId);
      return { ok: true, readAt };
    } catch (error) {
      return { ok: false, error: toApiError(error) };
    }
  }

  /**
   * Typing is ephemeral: relayed to the other members' open tabs, never stored, no ack.
   * Invalid payloads and conversations the sender is not in are dropped silently; the
   * client expires a stale "typing" on its own, so a lost "stopped" costs nothing.
   */
  @SubscribeMessage(SOCKET_EVENTS.typing)
  onTyping(@ConnectedSocket() socket: ChatSocket, @MessageBody() body: unknown): void {
    const userId = socket.data.userId;
    if (!this.typingLimiter.allow(userId)) return;
    const parsed = typingPayloadSchema.safeParse(body);
    if (!parsed.success) return;
    const { conversationId, typing } = parsed.data;
    // The membership lookup is async; chaining per socket keeps "stopped" from overtaking "started".
    const previous = socket.data.typingQueue ?? Promise.resolve();
    socket.data.typingQueue = previous
      .then(async () => {
        const others = await this.conversations.otherMemberIds(userId, conversationId);
        const payload: TypingUpdate = { conversationId, userId, typing };
        this.emitTo(others, SOCKET_EVENTS.typingUpdate, payload);
        return undefined;
      })
      .catch((error: unknown) => this.logger.warn({ err: error }, 'Could not relay typing'));
  }

  @OnEvent(MessageSentEvent.EVENT)
  onMessageSent(event: MessageSentEvent): void {
    this.emitTo(event.memberIds, SOCKET_EVENTS.messageNew, event.message);
  }

  @OnEvent(MessageDeletedEvent.EVENT)
  onMessageDeleted(event: MessageDeletedEvent): void {
    this.emitTo(event.memberIds, SOCKET_EVENTS.messageDeleted, event.message);
  }

  /** An edit or a reaction: the same copy to every member, the actor's own tabs included. */
  @OnEvent(MessageUpdatedEvent.EVENT)
  onMessageUpdated(event: MessageUpdatedEvent): void {
    this.emitTo(event.memberIds, SOCKET_EVENTS.messageUpdated, event.message);
  }

  @OnEvent(ConversationReadEvent.EVENT)
  onConversationRead(event: ConversationReadEvent): void {
    const payload: ConversationReadPayload = {
      conversationId: event.conversationId,
      userId: event.readerId,
      readAt: event.readAt.toISOString(),
    };
    this.emitTo(event.memberIds, SOCKET_EVENTS.conversationRead, payload);
  }

  @OnEvent(ConversationUpdatedEvent.EVENT)
  onConversationUpdated(event: ConversationUpdatedEvent): void {
    const payload: ConversationRef = { conversationId: event.conversationId };
    this.emitTo(event.memberIds, SOCKET_EVENTS.conversationUpdate, payload);
  }

  @OnEvent(ConversationDeletedEvent.EVENT)
  onConversationDeleted(event: ConversationDeletedEvent): void {
    const payload: ConversationRef = { conversationId: event.conversationId };
    this.emitTo(event.memberIds, SOCKET_EVENTS.conversationRemoved, payload);
  }

  @OnEvent(ConversationLeftEvent.EVENT)
  onConversationLeft(event: ConversationLeftEvent): void {
    const payload: ConversationRef = { conversationId: event.conversationId };
    this.emitTo(event.memberIds, SOCKET_EVENTS.conversationUpdate, payload);
    this.emitTo([event.userId], SOCKET_EVENTS.conversationRemoved, payload);
  }

  /** The recipient's tabs raise their bell; the item itself travels so no refetch is needed. */
  @OnEvent(NotificationCreatedEvent.EVENT)
  onNotificationCreated(event: NotificationCreatedEvent): void {
    this.emitTo([event.userId], SOCKET_EVENTS.notificationNew, event.notification);
  }

  /** Followers who may see it get the activity as `GET /activities` would show it (C7). */
  @OnEvent(ActivityRecordedEvent.EVENT)
  onActivityRecorded(event: ActivityRecordedEvent): void {
    this.emitTo(event.recipientIds, SOCKET_EVENTS.activityNew, event.activity);
  }

  /** The card of a link, read after the post was saved (ADR 0024): the author's tabs draw it. */
  @OnEvent(PostLinkResolvedEvent.EVENT)
  onPostLinkResolved(event: PostLinkResolvedEvent): void {
    const payload: PostLinkPayload = { postId: event.postId, link: event.link };
    this.emitTo([event.authorId], SOCKET_EVENTS.postLink, payload);
  }

  /**
   * A story was shared (ADR 0026): the author's tabs and the followers who may open it read
   * their rows again. Only whose it is goes out; what each of them sees of it is the read's.
   */
  @OnEvent(StoryCreatedEvent.EVENT)
  onStoryCreated(event: StoryCreatedEvent): void {
    const payload: StoryNewPayload = { userId: event.authorId };
    this.emitTo(event.recipientIds, SOCKET_EVENTS.storyNew, payload);
  }

  /** logout-all or refresh-token reuse: every open socket of the user is cut. */
  @OnEvent(SessionsRevokedEvent.EVENT)
  onSessionsRevoked(event: SessionsRevokedEvent): void {
    this.server.in(userRoom(event.userId)).disconnectSockets(true);
  }

  /**
   * Some of a member's sessions ended (one device signed out from another, a new password, a
   * sign-out): the sockets opened under them are cut, the others stay (ADR 0031). The browser
   * behind a cut socket asks for a new token, is refused, and shows the sign-in page, which is
   * how a tab that sits idle learns that it was signed out. Every socket of the member is looked
   * at, not their room: one that is still being set up has not joined it yet.
   */
  @OnEvent(SessionsEndedEvent.EVENT)
  async onSessionsEnded(event: SessionsEndedEvent): Promise<void> {
    try {
      const sockets = [...this.server.sockets.sockets.values()].filter(
        (socket: ChatSocket) => socket.data.userId === event.userId,
      );
      if (sockets.length === 0) return;
      const open = await this.signIns.openOf(event.userId);
      for (const socket of sockets) {
        if (!open.has(socket.data.signInId)) socket.disconnect(true);
      }
    } catch (error) {
      this.logger.error({ err: error, userId: event.userId }, 'Could not cut the ended sessions');
    }
  }

  /** Keep the presence list current when an online user changes name or avatar. */
  @OnEvent(ProfileUpdatedEvent.EVENT)
  async onProfileUpdated(event: ProfileUpdatedEvent): Promise<void> {
    if (
      !event.changedFields.some(
        (field) => field === 'name' || field === 'username' || field === 'avatarKey',
      )
    )
      return;
    const user = await this.users.summary(event.userId);
    if (user && this.presence.refresh(user)) this.broadcastPresence();
  }

  /**
   * "Show when I'm online" switched (R23): the member's open sockets leave the list and stop
   * getting it, or join it, without a reconnect.
   */
  @OnEvent(UserSettingsChangedEvent.EVENT)
  async onSettingsChanged(event: UserSettingsChangedEvent): Promise<void> {
    if (!event.keys.includes('showOnline')) return;
    try {
      const profile = await this.users.presenceProfile(event.userId);
      if (!profile) return;
      const sockets = await this.server.in(userRoom(event.userId)).fetchSockets();
      for (const socket of sockets) {
        if (profile.visible) {
          this.presence.add(profile.user, socket.id);
          socket.join(PRESENCE_ROOM);
        } else {
          this.presence.remove(event.userId, socket.id);
          socket.leave(PRESENCE_ROOM);
          socket.emit(SOCKET_EVENTS.presenceUpdate, []);
        }
      }
      this.broadcastPresence();
    } catch (error) {
      this.logger.error({ err: error, userId: event.userId }, 'Could not apply a presence setting');
    }
  }

  /**
   * A block set or lifted between two members who are both online: each one's list changes, and
   * nobody else's.
   */
  @OnEvent(BlockChangedEvent.EVENT)
  onBlockChanged(event: BlockChangedEvent): void {
    if (
      this.presence.socketCount(event.blockerId) > 0 &&
      this.presence.socketCount(event.blockedId) > 0
    ) {
      this.broadcastPresence();
    }
  }

  /** A socket never outlives the access token it was opened with. */
  private expireWithToken(socket: ChatSocket): void {
    const expiresAt = socket.data.expiresAt;
    if (!expiresAt) return;
    const timer = setTimeout(
      () => socket.disconnect(true),
      Math.max(expiresAt.getTime() - Date.now(), 0),
    );
    socket.once('disconnect', () => clearTimeout(timer));
  }

  /** Never `to([])`: an empty room list would broadcast to every socket. */
  private emitTo(userIds: readonly string[], event: string, payload: unknown): void {
    if (userIds.length === 0) return;
    this.server.to(userRooms(userIds)).emit(event, payload);
  }

  /**
   * Schedules one broadcast of the list as it is then: however many people come and go in
   * the meantime (a reconnect wave after a deploy, a client in a loop), every socket gets at
   * most one list per PRESENCE_BROADCAST_DELAY_MS.
   */
  private broadcastPresence(): void {
    if (this.presenceTimer) return;
    this.presenceTimer = setTimeout(() => {
      this.presenceTimer = undefined;
      this.presenceQueue = this.presenceQueue.then(() => this.sendPresence());
    }, PRESENCE_BROADCAST_DELAY_MS);
  }

  /**
   * The list as each member may see it (ADR 0029): the members on either side of a block with
   * someone online get a list of their own without them, everybody else the same broadcast.
   * Never rejects; the next change sends the list again.
   */
  private async sendPresence(): Promise<void> {
    try {
      const online = this.presence.list();
      const across = await this.visibility.blockedAmong(online.map((user) => user.id));
      const everyone = this.server.to(PRESENCE_ROOM);
      const rest = across.size > 0 ? everyone.except(userRooms([...across.keys()])) : everyone;
      rest.emit(SOCKET_EVENTS.presenceUpdate, online);
      for (const [userId, hidden] of across) {
        this.server.to(userRoom(userId)).emit(
          SOCKET_EVENTS.presenceUpdate,
          online.filter((user) => !hidden.has(user.id)),
        );
      }
    } catch (error) {
      this.logger.warn({ err: error }, 'Could not broadcast presence');
    }
  }

  /** The list for one member's socket, without whoever is across a block from them. */
  private async presenceFor(userId: string): Promise<UserSummary[]> {
    const online = this.presence.list();
    const hidden = (await this.visibility.blockedAmong(online.map((user) => user.id))).get(userId);
    return hidden ? online.filter((user) => !hidden.has(user.id)) : online;
  }

  onModuleDestroy(): void {
    clearTimeout(this.presenceTimer);
    this.presenceTimer = undefined;
  }
}
