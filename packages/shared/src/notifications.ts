import * as z from 'zod/mini';
import { excerptSchema } from './activities.js';
import { cursorQuerySchema, paginatedSchema } from './pagination.js';
import { type NotificationKind, userSummarySchema } from './users.js';

/** Mirrors the database enum. Chat has its own unread counts and stays out (ADR 0015). */
export const NOTIFICATION_TYPES = [
  'POST_LIKED',
  'POST_COMMENTED',
  /** `comment` is the reply to your comment (C2). */
  'COMMENT_REPLIED',
  'COMMENT_REACTED',
  'USER_FOLLOWED',
  'MENTIONED_IN_POST',
  'MENTIONED_IN_COMMENT',
  /** `post` is your post that was reposted. */
  'POST_REPOSTED',
  /** `post` is the quote (its excerpt is the quoter's words); it leads to the quote's page. */
  'POST_QUOTED',
  /** The actor registered through your invite link and now follows you (F1). */
  'INVITE_JOINED',
  /** The member earned the badge `achievementKey` (F2); without an actor. */
  'ACHIEVEMENT_EARNED',
  /**
   * A poll closed (F3): to its voters with the poll's author as the actor, and to the author
   * without one (nobody is told about their own doing). `post` is the poll.
   */
  'POLL_ENDED',
  /**
   * The actor asked to follow the member's private account (ADR 0025). The row is there while
   * the request waits: accepted, it reads on as `USER_FOLLOWED`; declined or taken back, it goes.
   */
  'FOLLOW_REQUESTED',
  /** The actor let the member follow their private account. */
  'FOLLOW_ACCEPTED',
  /** Games (ADR 0032), `game` set: the actor asked for one, said yes, moved, or it ended. */
  'GAME_INVITED',
  'GAME_ACCEPTED',
  /** One row per game, new again with every move; none while the member has the game open. */
  'GAME_TURN',
  'GAME_ENDED',
] as const;
export const notificationTypeSchema = z.enum(NOTIFICATION_TYPES);
export type NotificationType = z.infer<typeof notificationTypeSchema>;

/**
 * The game a notification is about, and how it went for the member once it is over. The name of
 * the game is a plain word here: what a game is lives in `@beso/shared/games`, off the first paint.
 */
export const notificationGameSchema = z.object({
  id: z.uuid(),
  type: z.string(),
  outcome: z.nullable(z.enum(['won', 'lost', 'drawn'])),
});
export type NotificationGame = z.infer<typeof notificationGameSchema>;

/**
 * Something that happened to the viewer's own things. `actor` is null for an earned badge and
 * for the end of the member's own poll; `post` is set for everything but a follow, an invite,
 * a badge and a game; `comment` for the comment types; `achievementKey` for a badge; `game`
 * for the game types; `readAt` once the viewer has seen it.
 */
export const notificationSchema = z.object({
  id: z.uuid(),
  type: notificationTypeSchema,
  actor: z.nullable(userSummarySchema),
  achievementKey: z.nullable(z.string()),
  post: z.nullable(excerptSchema),
  comment: z.nullable(excerptSchema),
  /** Absent in what a tab cached before games existed. */
  game: z._default(z.nullable(notificationGameSchema), null),
  readAt: z.nullable(z.iso.datetime()),
  createdAt: z.iso.datetime(),
  /**
   * The list reads several people doing the same thing to the same thing as one item (R25):
   * `actor` did it last, `others` more people did too, and `otherActors` names up to
   * `NOTIFICATION_OTHERS_NAMED` of them. A pushed notification is always one person's.
   */
  others: z._default(z.number().check(z.int(), z.nonnegative()), 0),
  otherActors: z._default(z.array(userSummarySchema), []),
});
export type Notification = z.infer<typeof notificationSchema>;

export const NOTIFICATION_OTHERS_NAMED = 2;

/**
 * What the list folds into one item (R25), as a key two notifications share: likes, reposts
 * and comments by the post, reactions by the comment, new followers by the day (UTC); every
 * other notification stands alone. The API's list groups by the same rule in SQL
 * (`NotificationsService`), and the web uses this to fold a pushed notification into the item
 * it belongs to.
 */
export function notificationGroupKey(notification: Notification): string {
  const { type, post, comment, createdAt, id } = notification;
  if (type === 'POST_LIKED' || type === 'POST_REPOSTED' || type === 'POST_COMMENTED') {
    return `${type}:${post?.id ?? id}`;
  }
  if (type === 'COMMENT_REACTED') return `${type}:${comment?.id ?? id}`;
  if (type === 'USER_FOLLOWED') return `${type}:${createdAt.slice(0, 10)}`;
  return id;
}

/**
 * How each notification reads after the actor's name, and which excerpt it quotes; `own` is
 * the sentence when there is no actor because it is about the member's own doing. The web
 * renders these words with links (`NotificationText`), a push notification as plain text
 * (`notificationPush`): a new type is one entry here.
 */
export const NOTIFICATION_PHRASES: Record<
  NotificationType,
  { phrase: string; quotes: 'post' | 'comment' | null; kind: NotificationKind; own?: string }
> = {
  POST_LIKED: { phrase: 'liked your post', quotes: 'post', kind: 'likes' },
  POST_COMMENTED: { phrase: 'commented on your post', quotes: 'comment', kind: 'comments' },
  COMMENT_REPLIED: { phrase: 'replied to your comment', quotes: 'comment', kind: 'comments' },
  COMMENT_REACTED: { phrase: 'reacted to your comment', quotes: 'comment', kind: 'likes' },
  USER_FOLLOWED: { phrase: 'started following you', quotes: null, kind: 'follows' },
  MENTIONED_IN_POST: { phrase: 'mentioned you in a post', quotes: 'post', kind: 'mentions' },
  MENTIONED_IN_COMMENT: {
    phrase: 'mentioned you in a comment',
    quotes: 'comment',
    kind: 'mentions',
  },
  POST_REPOSTED: { phrase: 'reposted your post', quotes: 'post', kind: 'reposts' },
  POST_QUOTED: { phrase: 'quoted your post', quotes: 'post', kind: 'reposts' },
  INVITE_JOINED: { phrase: 'accepted your invite and follows you', quotes: null, kind: 'follows' },
  /** Has no actor: the web names the badge (`achievementSentence`, `@beso/shared/achievements`). */
  ACHIEVEMENT_EARNED: { phrase: 'You earned a badge', quotes: null, kind: 'badges' },
  POLL_ENDED: {
    phrase: 'asked, and the results are in',
    quotes: 'post',
    kind: 'polls',
    own: 'The results of your poll are in',
  },
  FOLLOW_REQUESTED: { phrase: 'asked to follow you', quotes: null, kind: 'follows' },
  FOLLOW_ACCEPTED: { phrase: 'accepted your follow request', quotes: null, kind: 'follows' },
  GAME_INVITED: { phrase: 'invited you to a game', quotes: null, kind: 'games' },
  GAME_ACCEPTED: { phrase: 'accepted your invitation to a game', quotes: null, kind: 'games' },
  GAME_TURN: { phrase: 'made a move: it is your turn', quotes: null, kind: 'games' },
  GAME_ENDED: { phrase: 'finished a game with you', quotes: null, kind: 'games' },
};

/** Where the member answers the people who asked to follow them (ADR 0025). */
export const FOLLOW_REQUESTS_PATH = '/follow-requests';

/**
 * Where a notification leads: the post (at the comment, for comment types), the game, the actor,
 * or the member's own badges (`/badges` redirects to the profile tab). A request to follow leads
 * to where it is answered.
 */
export function notificationLink(notification: Notification): string {
  const { post, comment, actor, game } = notification;
  if (notification.type === 'FOLLOW_REQUESTED') return FOLLOW_REQUESTS_PATH;
  if (game) return `/games/${game.id}`;
  if (post && comment) return `/p/${post.id}?comment=${comment.id}`;
  if (post) return `/p/${post.id}`;
  if (actor) return `/u/${actor.username}`;
  return '/badges';
}

export const notificationListSchema = paginatedSchema(notificationSchema);
export type NotificationList = z.infer<typeof notificationListSchema>;

export const notificationsQuerySchema = cursorQuerySchema;

export const unreadCountSchema = z.object({ count: z.number().check(z.int(), z.nonnegative()) });
export type UnreadCount = z.infer<typeof unreadCountSchema>;
