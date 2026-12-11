import {
  FOLLOW_REQUESTS_PATH,
  NOTIFICATION_PHRASES,
  NOTIFICATION_TYPES,
  type Notification,
  notificationGroupKey,
  notificationLink,
  notificationSchema,
} from './notifications.js';
import { NOTIFICATION_KINDS, userSettingsSchema } from './users.js';

const POST = '01a13ed6-d3ec-71cb-b39f-fbc256a293b3';
const COMMENT = '01a13ed6-d3ec-71cb-b39f-fbc256a293b4';
let sequence = 0;
const notification = (overrides: Partial<Notification>): Notification => ({
  id: `01a13ed6-d3ec-71cb-b39f-fbc2560000${String((sequence += 1)).padStart(2, '0')}`,
  type: 'POST_LIKED',
  actor: null,
  achievementKey: null,
  post: { id: POST, excerpt: 'Hello world' },
  comment: null,
  game: null,
  readAt: null,
  createdAt: '2026-10-22T10:00:00.000Z',
  others: 0,
  otherActors: [],
  ...overrides,
});

const reaction = (comment: string) =>
  notification({ type: 'COMMENT_REACTED', comment: { id: comment, excerpt: 'Nice' } });
const follow = (createdAt: string) =>
  notificationGroupKey(notification({ type: 'USER_FOLLOWED', post: null, createdAt }));

describe('notificationGroupKey', () => {
  it('folds likes, reposts and comments by the post, each type on its own', () => {
    const like = notificationGroupKey(notification({}));
    expect(notificationGroupKey(notification({}))).toBe(like);
    expect(notificationGroupKey(notification({ type: 'POST_REPOSTED' }))).not.toBe(like);
    expect(
      notificationGroupKey(notification({ post: { id: COMMENT, excerpt: 'Another post' } })),
    ).not.toBe(like);
    // Two comments on one post share an item, whichever comment each row names.
    const first = notification({
      type: 'POST_COMMENTED',
      comment: { id: COMMENT, excerpt: 'Nice' },
    });
    const second = notification({ type: 'POST_COMMENTED', comment: { id: POST, excerpt: 'Yes' } });
    expect(notificationGroupKey(first)).toBe(notificationGroupKey(second));
  });

  it('folds reactions by the comment and new followers by the UTC day', () => {
    expect(notificationGroupKey(reaction(COMMENT))).toBe(notificationGroupKey(reaction(COMMENT)));
    expect(notificationGroupKey(reaction(COMMENT))).not.toBe(notificationGroupKey(reaction(POST)));

    expect(follow('2026-10-22T00:00:01.000Z')).toBe(follow('2026-10-22T23:59:59.000Z'));
    expect(follow('2026-10-22T23:59:59.000Z')).not.toBe(follow('2026-10-23T00:00:01.000Z'));
  });

  it('leaves every other notification an item of its own', () => {
    for (const type of [
      'MENTIONED_IN_POST',
      'POST_QUOTED',
      'COMMENT_REPLIED',
      'POLL_ENDED',
    ] as const) {
      const one = notification({ type });
      expect(notificationGroupKey(one)).toBe(one.id);
      expect(notificationGroupKey(notification({ type }))).not.toBe(one.id);
    }
  });
});

describe('notification kinds', () => {
  it('gives every type a kind that Settings offers', () => {
    for (const type of NOTIFICATION_TYPES) {
      expect(NOTIFICATION_KINDS).toContain(NOTIFICATION_PHRASES[type].kind);
    }
    // And every kind is used, so no switch does nothing.
    const used = new Set(NOTIFICATION_TYPES.map((type) => NOTIFICATION_PHRASES[type].kind));
    expect([...used].toSorted()).toEqual([...NOTIFICATION_KINDS].toSorted());
  });

  it('reads a stored list of switched-off kinds, and none where it does not read', () => {
    expect(userSettingsSchema.parse({}).notificationsOff).toEqual([]);
    expect(
      userSettingsSchema.parse({ notificationsOff: ['likes', 'polls'] }).notificationsOff,
    ).toEqual(['likes', 'polls']);
    expect(userSettingsSchema.parse({ notificationsOff: ['shouting'] }).notificationsOff).toEqual(
      [],
    );
  });

  it('reads a notification pushed without the group fields as one person’s', () => {
    const { others, otherActors, ...single } = notification({});
    expect(others).toBe(0);
    expect(otherActors).toEqual([]);
    expect(notificationSchema.parse(single)).toMatchObject({ others: 0, otherActors: [] });
  });
});

describe('requests to follow a private account (ADR 0025)', () => {
  const bob = {
    id: '01a13ed6-d3ec-71cb-b39f-fbc256a293b7',
    username: 'bob',
    name: 'Bob Brown',
    avatarUrl: null,
    ring: null,
  };
  const request = notification({ type: 'FOLLOW_REQUESTED', actor: bob, post: null });
  const answer = notification({ type: 'FOLLOW_ACCEPTED', actor: bob, post: null });

  it('leads a request to where it is answered, and a yes to who gave it', () => {
    expect(notificationLink(request)).toBe(FOLLOW_REQUESTS_PATH);
    expect(notificationLink(answer)).toBe('/u/bob');
  });

  it('keeps each request an item of its own (it carries its own answer), in the kind of follows', () => {
    const other = notification({ type: 'FOLLOW_REQUESTED', actor: bob, post: null });
    expect(notificationGroupKey(request)).not.toBe(notificationGroupKey(other));
    expect(NOTIFICATION_PHRASES.FOLLOW_REQUESTED.kind).toBe('follows');
    expect(NOTIFICATION_PHRASES.FOLLOW_ACCEPTED.kind).toBe('follows');
  });
});
