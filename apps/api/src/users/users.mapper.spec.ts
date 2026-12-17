import { userPrivateSchema, userPublicSchema } from '@beso/shared';
import { type UserPrivateRow, toUserPrivate, toUserPublic } from './users.mapper.js';

const row: UserPrivateRow = {
  id: '01a13ed6-d3ec-71cb-b39f-fbc256a293b9',
  username: 'alice',
  name: 'Alice',
  bio: null,
  city: 'Sofia',
  website: null,
  avatarKey: 'avatars/alice.webp',
  coverKey: null,
  avatarPreset: null,
  coverPreset: null,
  createdAt: new Date('2026-10-15T10:00:00.000Z'),
  updatedAt: new Date('2026-10-15T11:00:00.000Z'),
  email: 'alice@example.com',
  settings: { chatBubbles: false, unknownKey: 1 },
  emailVerifiedAt: new Date('2026-10-15T10:05:00.000Z'),
  pendingEmail: null,
  role: 'member',
  suspendedAt: null,
  pinnedPostId: null,
  ring: null,
  featuredBadges: ['posts-1'],
  isPrivate: false,
  _count: { posts: 3, followers: 2, following: 1 },
  followers: [{ followerId: 'viewer' }],
  following: [],
  followRequestedBy: [],
  passwordHash: 'argon2-hash',
  identities: [],
};
const VIEWER = '01a13ed6-d3ec-71cb-b39f-fbc256a293b6';
const PINNED = '01a13ed6-d3ec-71cb-b39f-fbc256a293c1';

describe('users mapper', () => {
  it('builds asset URLs, ISO dates and counts for the public shape', () => {
    const user = toUserPublic(row, 'http://assets.local/files', VIEWER);

    expect(userPublicSchema.parse(user)).toEqual(user);
    expect(user.avatarUrl).toBe('http://assets.local/files/avatars/alice.webp');
    expect(user.coverUrl).toBeNull();
    expect(user.createdAt).toBe('2026-10-15T10:00:00.000Z');
    expect(user.counts).toEqual({ posts: 3, followers: 2, following: 1 });
    expect(user).toMatchObject({
      followedByMe: true,
      followsMe: false,
      isPrivate: false,
      requestedByMe: false,
    });
    expect(user).not.toHaveProperty('email');
  });

  it('keeps the header of a private account and leaves out what leads under it (ADR 0025)', () => {
    const closed = { ...row, isPrivate: true, pinnedPostId: PINNED };
    // Someone who asked and waits: the header, the request, nothing that leads to a post or badge.
    const waiting = toUserPublic(
      { ...closed, followers: [], followRequestedBy: [{ requesterId: VIEWER }] },
      'http://assets.local',
      VIEWER,
    );
    expect(waiting).toMatchObject({
      isPrivate: true,
      followedByMe: false,
      requestedByMe: true,
      pinnedPostId: null,
      featuredBadges: [],
      counts: { posts: 3, followers: 2, following: 1 },
    });
    // A follower and the member themselves read it whole.
    expect(toUserPublic(closed, 'http://assets.local', VIEWER)).toMatchObject({
      pinnedPostId: PINNED,
      featuredBadges: ['posts-1'],
    });
    expect(
      toUserPublic({ ...closed, followers: [] }, 'http://assets.local', closed.id),
    ).toMatchObject({ pinnedPostId: PINNED, featuredBadges: ['posts-1'] });
  });

  it('adds email and updatedAt for the private shape', () => {
    const me = toUserPrivate(row, 'http://assets.local');

    expect(userPrivateSchema.parse(me)).toEqual(me);
    expect(me.email).toBe('alice@example.com');
    expect(me.updatedAt).toBe('2026-10-15T11:00:00.000Z');
    // The hash stays behind: only whether there is one is said (ADR 0028).
    expect(me).toMatchObject({ hasPassword: true, google: null });
    expect(JSON.stringify(me)).not.toContain('argon2-hash');
  });

  it('says when an account has no password yet and which Google account it is connected to', () => {
    const me = toUserPrivate(
      {
        ...row,
        passwordHash: null,
        identities: [{ provider: 'google', email: 'alice@gmail.example' }],
      },
      'http://assets.local',
    );
    expect(me).toMatchObject({ hasPassword: false, google: { email: 'alice@gmail.example' } });
  });
});

describe('toUserSettings', () => {
  it('applies the defaults, keeps what is stored and drops what it does not know', async () => {
    const { toUserSettings } = await import('./users.mapper.js');
    expect(toUserSettings({ chatBubbles: false, unknownKey: 1 })).toEqual({
      chatBubbles: false,
      messageSound: false,
      browserNotifications: false,
      pushMessages: true,
      pushSocial: true,
      pushPreviews: true,
      pushGames: true,
      showAchievements: true,
      showRing: true,
      hideGettingStarted: false,
      messagesFrom: 'everyone',
      showOnline: true,
      showSeen: true,
      gameInvites: 'everyone',
      notificationsOff: [],
      timeZone: null,
    });
    expect(toUserSettings(null)).toEqual({
      chatBubbles: true,
      messageSound: false,
      browserNotifications: false,
      pushMessages: true,
      pushSocial: true,
      pushPreviews: true,
      pushGames: true,
      showAchievements: true,
      showRing: true,
      hideGettingStarted: false,
      messagesFrom: 'everyone',
      showOnline: true,
      showSeen: true,
      gameInvites: 'everyone',
      notificationsOff: [],
      timeZone: null,
    });
    expect(toUserSettings('garbage').chatBubbles).toBe(true);
    // A zone Intl no longer knows reads as none and spoils nothing else.
    expect(toUserSettings({ timeZone: 'Atlantis/Capital', chatBubbles: false })).toMatchObject({
      timeZone: null,
      chatBubbles: false,
    });
    expect(toUserSettings({ timeZone: 'Europe/Sofia' }).timeZone).toBe('Europe/Sofia');
  });
});
