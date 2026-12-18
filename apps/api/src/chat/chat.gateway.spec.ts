import type { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { Activity, Notification, UserSummary } from '@beso/shared';
import type { Server } from 'socket.io';
import type { Mock } from 'vitest';
import { mockDeep } from 'vitest-mock-extended';
import type { Env } from '../config/env.js';
import type { ConversationsService } from '../conversations/conversations.service.js';
import { GameRoomsService } from '../games/game-rooms.service.js';
import type { GamesService } from '../games/games.service.js';
import { ActivityRecordedEvent } from '../events/activity.events.js';
import { SessionsEndedEvent } from '../events/auth.events.js';
import { MessageUpdatedEvent } from '../events/conversation.events.js';
import { NotificationCreatedEvent } from '../events/notification.events.js';
import { BlockChangedEvent } from '../events/user.events.js';
import type { VisibilityService } from '../moderation/visibility.service.js';
import { AccessTokensService } from '../tokens/access-tokens.service.js';
import type { SignInsService } from '../tokens/sign-ins.service.js';
import type { UsersService } from '../users/users.service.js';
import {
  CONNECT_LIMIT,
  ChatGateway,
  MAX_SOCKETS_PER_USER,
  PRESENCE_BROADCAST_DELAY_MS,
  PRESENCE_ROOM,
  SEND_LIMIT,
} from './chat.gateway.js';
import { PresenceService } from './presence.service.js';

type ChatSocket = Parameters<ChatGateway['handleConnection']>[0];

const jwt = new JwtService({
  secret: 'unit-test-secret-unit-test-secret-unit-test',
  signOptions: { expiresIn: 60 },
});

/** The defaults, as the real `ConfigService` would answer without the variables set. */
const limits = {
  SOCKET_MAX_PER_USER: MAX_SOCKETS_PER_USER,
  SOCKET_CONNECTS_PER_MINUTE: CONNECT_LIMIT.limit,
};
const config = {
  get: (key: keyof typeof limits) => limits[key],
} as unknown as ConfigService<Env, true>;

const summary = (n: number): UserSummary => ({
  id: `0199b6a0-0000-7000-8000-00000000000${n}`,
  username: `user${n}`,
  name: `User ${n}`,
  avatarUrl: null,
  ring: null,
});

/** The sign-in of a test's sockets unless it says otherwise. */
const SIGN_IN = '0199b6a0-0000-7000-8000-0000000000f1';

function connectedSocket(userId: string, signInId = SIGN_IN) {
  const socket = {
    id: `socket-${userId}`,
    data: { userId, signInId, expiresAt: null },
    disconnected: false,
    conn: { close: vi.fn() },
    join: vi.fn(),
    emit: vi.fn(),
    disconnect: vi.fn(),
    once: vi.fn(),
  };
  return { socket, chatSocket: socket as unknown as ChatSocket };
}

/** What went out: to which rooms, leaving out which, and what. */
type Sent = { to: unknown; except: string[]; event: string; payload: unknown };

/** The list is sent after a lookup, so a moment after its timer: the timer, then what it started. */
async function afterPresenceDelay(): Promise<void> {
  vi.advanceTimersByTime(PRESENCE_BROADCAST_DELAY_MS);
  await new Promise((resolve) => setImmediate(resolve));
}

describe('ChatGateway', () => {
  let users: ReturnType<typeof mockDeep<UsersService>>;
  let signIns: ReturnType<typeof mockDeep<SignInsService>>;
  let visibility: ReturnType<typeof mockDeep<VisibilityService>>;
  let presence: PresenceService;
  let gateway: ChatGateway;
  let broadcast: Mock<(event: string, payload: unknown) => void>;
  let sent: Sent[];
  let server: {
    to: ReturnType<typeof vi.fn>;
    use: ReturnType<typeof vi.fn>;
    sockets: { sockets: Map<string, unknown> };
  };

  beforeEach(() => {
    users = mockDeep<UsersService>();
    signIns = mockDeep<SignInsService>();
    signIns.isOpen.mockResolvedValue(true);
    visibility = mockDeep<VisibilityService>();
    visibility.blockedAmong.mockResolvedValue(new Map());
    presence = new PresenceService();
    gateway = new ChatGateway(
      new AccessTokensService(jwt, signIns),
      signIns,
      users,
      presence,
      mockDeep<ConversationsService>(),
      visibility,
      mockDeep<GamesService>(),
      new GameRoomsService(),
      config,
    );
    broadcast = vi.fn<(event: string, payload: unknown) => void>();
    sent = [];
    const operator = (to: unknown, except: string[] = []) => ({
      emit: (event: string, payload: unknown) => {
        sent.push({ to, except, event, payload });
        broadcast(event, payload);
      },
      except: (rooms: string[]) => operator(to, rooms),
    });
    server = {
      to: vi.fn((rooms: unknown) => operator(rooms)),
      use: vi.fn(),
      sockets: { sockets: new Map() },
    };
    gateway.server = server as unknown as Server;
  });

  afterEach(() => {
    gateway.onModuleDestroy();
    vi.useRealTimers();
  });

  it('pushes a new notification to the recipient alone', () => {
    const recipient = summary(1);
    const notification: Notification = {
      id: '0199b6a0-0000-7000-8000-0000000000aa',
      type: 'POST_LIKED',
      achievementKey: null,
      actor: summary(2),
      post: { id: '0199b6a0-0000-7000-8000-0000000000bb', excerpt: 'Hello' },
      comment: null,
      game: null,
      readAt: null,
      createdAt: '2026-10-20T10:00:00.000Z',
      others: 0,
      otherActors: [],
    };

    gateway.onNotificationCreated(new NotificationCreatedEvent(recipient.id, notification));

    expect(server.to).toHaveBeenCalledWith([`user:${recipient.id}`]);
    expect(broadcast).toHaveBeenCalledWith('notification:new', notification);
  });

  it('pushes a new activity to the followers it names, and to nobody when it names none', () => {
    const [bob, alice, carol] = [summary(1), summary(2), summary(3)];
    const activity: Activity = {
      id: '0199b6a0-0000-7000-8000-0000000000ee',
      type: 'POST_CREATED',
      actor: bob,
      post: { id: '0199b6a0-0000-7000-8000-0000000000ff', excerpt: 'Hello' },
      comment: null,
      targetUser: null,
      game: null,
      createdAt: '2026-10-22T10:00:00.000Z',
    };

    gateway.onActivityRecorded(new ActivityRecordedEvent(activity, [alice.id, carol.id]));
    expect(server.to).toHaveBeenCalledWith([`user:${alice.id}`, `user:${carol.id}`]);
    expect(broadcast).toHaveBeenCalledWith('activity:new', activity);

    // socket.io would broadcast to everyone for an empty room list.
    server.to.mockClear();
    gateway.onActivityRecorded(new ActivityRecordedEvent(activity, []));
    expect(server.to).not.toHaveBeenCalled();
  });

  it('pushes an edited or reacted-to message to every member, the actor included', () => {
    const [alice, bob] = [summary(1), summary(2)];
    const message = {
      id: '0199b6a0-0000-7000-8000-0000000000cc',
      conversationId: '0199b6a0-0000-7000-8000-0000000000dd',
      senderId: alice.id,
      kind: 'user' as const,
      content: 'fixed',
      images: [],
      image: null,
      voice: null,
      imageUrl: null,
      sharedPost: null,
      replyTo: null,
      story: null,
      editedAt: '2026-10-20T10:01:00.000Z',
      deletedAt: null,
      system: null,
      reactions: [{ userId: bob.id, type: 'LIKE' as const }],
      createdAt: '2026-10-20T10:00:00.000Z',
    };

    gateway.onMessageUpdated(new MessageUpdatedEvent(message, [alice.id, bob.id], bob.id));

    expect(server.to).toHaveBeenCalledWith([`user:${alice.id}`, `user:${bob.id}`]);
    expect(broadcast).toHaveBeenCalledWith('message:updated', message);
  });

  it('survives a failing lookup at connection: logs, closes the transport, registers nothing', async () => {
    users.presenceProfile.mockRejectedValue(new Error('connection pool timeout'));
    const { socket, chatSocket } = connectedSocket(summary(1).id);

    // Nest ignores the returned promise; it must never reject.
    await expect(gateway.handleConnection(chatSocket)).resolves.toBeUndefined();

    expect(socket.conn.close).toHaveBeenCalledTimes(1);
    expect(socket.disconnect).not.toHaveBeenCalled();
    expect(socket.join).not.toHaveBeenCalled();
    expect(presence.list()).toEqual([]);
  });

  it('sends one presence list for a burst of arrivals, to registered sockets only', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const people = [summary(1), summary(2), summary(3)];
    const sockets = people.map((person) => connectedSocket(person.id));
    for (const [i, person] of people.entries()) {
      users.presenceProfile.mockResolvedValueOnce({ user: person, visible: true });
      // oxlint-disable-next-line no-await-in-loop -- one after the other, like real handshakes
      await gateway.handleConnection(sockets[i]?.chatSocket as ChatSocket);
    }
    expect(broadcast).not.toHaveBeenCalled();
    for (const { socket } of sockets) expect(socket.join).toHaveBeenCalledWith(PRESENCE_ROOM);

    await afterPresenceDelay();
    expect(server.to).toHaveBeenCalledWith(PRESENCE_ROOM);
    expect(broadcast).toHaveBeenCalledTimes(1);
    expect(broadcast).toHaveBeenCalledWith('presence:update', people);
  });

  it('gives the members across a block a list without each other, and everyone else the whole one', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const [alice, bob, carol] = [summary(1), summary(2), summary(3)];
    visibility.blockedAmong.mockResolvedValue(
      new Map([
        [alice.id, new Set([bob.id])],
        [bob.id, new Set([alice.id])],
      ]),
    );
    for (const person of [alice, bob, carol]) {
      users.presenceProfile.mockResolvedValueOnce({ user: person, visible: true });
      // oxlint-disable-next-line no-await-in-loop -- one after the other, like real handshakes
      await gateway.handleConnection(connectedSocket(person.id).chatSocket);
    }

    await afterPresenceDelay();
    expect(visibility.blockedAmong).toHaveBeenCalledWith([alice.id, bob.id, carol.id]);
    expect(sent).toEqual([
      {
        to: PRESENCE_ROOM,
        except: [`user:${alice.id}`, `user:${bob.id}`],
        event: 'presence:update',
        payload: [alice, bob, carol],
      },
      { to: `user:${alice.id}`, except: [], event: 'presence:update', payload: [alice, carol] },
      { to: `user:${bob.id}`, except: [], event: 'presence:update', payload: [bob, carol] },
    ]);

    // Another tab of someone already online is answered alone, by the same rule.
    const tab = connectedSocket(alice.id);
    users.presenceProfile.mockResolvedValueOnce({ user: alice, visible: true });
    await gateway.handleConnection(tab.chatSocket);
    expect(tab.socket.emit).toHaveBeenCalledWith('presence:update', [alice, carol]);
  });

  it('sends the lists again when a block is set or lifted between two who are online', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const [alice, bob, away] = [summary(1), summary(2), summary(3)];
    for (const person of [alice, bob]) {
      users.presenceProfile.mockResolvedValueOnce({ user: person, visible: true });
      // oxlint-disable-next-line no-await-in-loop -- one after the other, like real handshakes
      await gateway.handleConnection(connectedSocket(person.id).chatSocket);
    }
    await afterPresenceDelay();
    broadcast.mockClear();

    // Someone who is not online is in nobody's list: nothing to draw again.
    gateway.onBlockChanged(new BlockChangedEvent(alice.id, away.id));
    await afterPresenceDelay();
    expect(broadcast).not.toHaveBeenCalled();

    gateway.onBlockChanged(new BlockChangedEvent(alice.id, bob.id));
    await afterPresenceDelay();
    expect(broadcast).toHaveBeenCalledTimes(1);
  });

  it("keeps counting a member's messages across a reconnect", async () => {
    const first = connectedSocket(summary(1).id);
    for (let i = 0; i < SEND_LIMIT.limit; i += 1) {
      // oxlint-disable-next-line no-await-in-loop -- sequential on purpose
      const ack = await gateway.onSend(first.chatSocket, {});
      expect(ack).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
    }
    gateway.handleDisconnect(first.chatSocket);

    // A new socket is not a new minute.
    const second = connectedSocket(summary(1).id);
    expect(await gateway.onSend(second.chatSocket, {})).toMatchObject({
      ok: false,
      error: { code: 'TOO_MANY_REQUESTS' },
    });
  });

  it('keeps a member who hides their status out of the list and out of its room (R23)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const [shown, hidden] = [summary(1), summary(2)];
    const visible = connectedSocket(shown.id);
    const quiet = connectedSocket(hidden.id);
    users.presenceProfile.mockResolvedValueOnce({ user: shown, visible: true });
    await gateway.handleConnection(visible.chatSocket);
    users.presenceProfile.mockResolvedValueOnce({ user: hidden, visible: false });
    await gateway.handleConnection(quiet.chatSocket);

    // Their own room, so messages and notifications reach them; an empty list, and no place
    // in the room the list is broadcast to.
    expect(quiet.socket.join).toHaveBeenCalledWith(`user:${hidden.id}`);
    expect(quiet.socket.join).not.toHaveBeenCalledWith(PRESENCE_ROOM);
    expect(quiet.socket.emit).toHaveBeenCalledWith('presence:update', []);
    await afterPresenceDelay();
    expect(broadcast).toHaveBeenCalledWith('presence:update', [shown]);

    // Leaving changes nobody's list, so nothing is broadcast for it.
    broadcast.mockClear();
    gateway.handleDisconnect(quiet.chatSocket);
    await afterPresenceDelay();
    expect(broadcast).not.toHaveBeenCalled();
  });

  it('refuses a user who keeps reconnecting, even though no socket stays open', async () => {
    gateway.afterInit(server as unknown as Server);
    const middleware = server.use.mock.calls[0]?.[0] as (
      socket: unknown,
      next: (error?: Error) => void,
    ) => void;
    const token = await jwt.signAsync({ sub: summary(1).id, sid: SIGN_IN });
    const handshake = () => {
      const socket = {
        handshake: { headers: {}, auth: { token } },
        data: {},
        conn: { readyState: 'open' },
      };
      return new Promise<{ socket: typeof socket; error?: Error }>((resolve) =>
        middleware(socket, (error) => resolve({ socket, error })),
      );
    };

    for (let i = 0; i < CONNECT_LIMIT.limit; i += 1) {
      // oxlint-disable-next-line no-await-in-loop -- sequential on purpose
      const { socket, error } = await handshake();
      expect(error).toBeUndefined();
      gateway.handleDisconnect(socket as unknown as ChatSocket);
    }
    expect((await handshake()).error?.message).toBe('Too many connections');
  });

  it('cuts the sockets of a session that ended and leaves the member’s other devices on', async () => {
    const member = summary(1).id;
    const phone = '0199b6a0-0000-7000-8000-0000000000f2';
    const laptop = connectedSocket(member);
    const laptopTab = connectedSocket(member);
    const onPhone = connectedSocket(member, phone);
    const stranger = connectedSocket(summary(2).id);
    for (const [index, { socket }] of [laptop, laptopTab, onPhone, stranger].entries()) {
      server.sockets.sockets.set(`socket-${index}`, socket);
    }
    // The laptop was signed out from the phone: only the phone's sign-in is still open.
    signIns.openOf.mockResolvedValue(new Set([phone]));

    await gateway.onSessionsEnded(new SessionsEndedEvent(member));

    expect(signIns.openOf).toHaveBeenCalledWith(member);
    expect(laptop.socket.disconnect).toHaveBeenCalledWith(true);
    expect(laptopTab.socket.disconnect).toHaveBeenCalledWith(true);
    expect(onPhone.socket.disconnect).not.toHaveBeenCalled();
    expect(stranger.socket.disconnect).not.toHaveBeenCalled();
  });

  it('asks nothing about sessions when the member has no socket, and survives a failed lookup', async () => {
    await gateway.onSessionsEnded(new SessionsEndedEvent(summary(1).id));
    expect(signIns.openOf).not.toHaveBeenCalled();

    const { socket } = connectedSocket(summary(1).id);
    server.sockets.sockets.set('socket-0', socket);
    signIns.openOf.mockRejectedValue(new Error('database is away'));
    await expect(
      gateway.onSessionsEnded(new SessionsEndedEvent(summary(1).id)),
    ).resolves.toBeUndefined();
    expect(socket.disconnect).not.toHaveBeenCalled();
  });
});
