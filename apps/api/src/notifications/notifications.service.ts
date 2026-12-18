import { Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  type CursorQuery,
  NOTIFICATION_OTHERS_NAMED,
  NOTIFICATION_PHRASES,
  type Notification,
  type Paginated,
  type UnreadCount,
} from '@beso/shared';
import { AssetsService } from '../assets/assets.service.js';
import { notFound } from '../common/errors.js';
import { decodeCursor, encodeCursor, paginateWith } from '../common/pagination.js';
import { NotificationCreatedEvent } from '../events/notification.events.js';
import { type NotificationType, Prisma } from '../generated/prisma/client.js';
import { VisibilityService } from '../moderation/visibility.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { toUserSettings, toUserSummary, userSummarySelect } from '../users/users.mapper.js';
import {
  type NotificationGroup,
  notificationSelect,
  toNotification,
} from './notifications.mapper.js';

/** Rows older than this are removed by the daily jobs; nobody scrolls back that far. */
export const NOTIFICATION_RETENTION_DAYS = 90;

/**
 * The key of the group a row folds into in the list (R25), over the alias `n`. Keep it in step
 * with `notificationGroupKey` in shared, which the web uses for a pushed notification.
 */
const GROUP_KEY = Prisma.sql`CASE
  WHEN n.type IN ('POST_LIKED', 'POST_REPOSTED', 'POST_COMMENTED') AND n.post_id IS NOT NULL
    THEN n.type::text || ':' || n.post_id::text
  WHEN n.type = 'COMMENT_REACTED' AND n.comment_id IS NOT NULL
    THEN n.type::text || ':' || n.comment_id::text
  WHEN n.type = 'USER_FOLLOWED'
    THEN n.type::text || ':' || to_char(n.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD')
  ELSE n.id::text
END`;

type HeadRow = { id: string; created_at: Date; group_key: string; unread: boolean };
type PersonRow = { group_key: string; actor_id: string; place: number; size: number };

/** Who is told about what; the subjects a type carries. A badge and one's own poll have no actor. */
export type NotificationInput = {
  userId: string;
  type: NotificationType;
  actorId: string | null;
  postId?: string | null;
  commentId?: string | null;
  achievementKey?: string | null;
  gameId?: string | null;
};

/**
 * What happened to a member's own things (ADR 0015). Rows are written by the listener from
 * domain events; the member reads them newest first, counts the unread ones and marks them
 * read. Chat is not here: conversations keep their own unread counts.
 */
@Injectable()
export class NotificationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventEmitter2,
    private readonly assets: AssetsService,
    private readonly visibility: VisibilityService,
  ) {}

  /**
   * The member's notifications as the list reads them (R25): each row with the key of the group
   * it folds into. Several people doing the same thing to the same thing are one item: likes,
   * reposts and comments by the post, reactions by the comment, new followers by the day (UTC);
   * anything else stands alone. Rows stay one per person and event, so taking a like back still
   * removes exactly its row. `notificationGroupKey` in shared is the same rule for the web.
   * Nothing from someone the member blocked, who blocked them, or whom they muted (ADR 0016);
   * actor-less rows (badges) always pass. Nothing about a post the member cannot open now either
   * (its author blocked, blocking, suspended or closed to them): a row written before the block
   * would show the post's words and lead to a page that is not there (audit 2026-12-18).
   */
  private async grouped(userId: string): Promise<Prisma.Sql> {
    const [hidden, unreadable] = await Promise.all([
      this.visibility.silencedIds(userId),
      this.visibility.unreadableAuthorIds(userId),
    ]);
    return Prisma.sql`
      SELECT n.id, n.created_at, n.read_at, n.actor_id, ${GROUP_KEY} AS group_key
      FROM notifications n
      WHERE n.user_id = ${userId}::uuid
        AND (n.actor_id IS NULL OR NOT (n.actor_id = ANY(${hidden}::uuid[])))
        AND NOT EXISTS (
          SELECT 1 FROM posts p
          WHERE p.id = n.post_id AND p.author_id = ANY(${unreadable}::uuid[])
        )
    `;
  }

  /**
   * Newest first, a group standing where its newest row is; unread while any of its rows is.
   * The keyset runs on that newest row, so the cursor is the ordinary one.
   */
  async list(userId: string, query: CursorQuery): Promise<Paginated<Notification>> {
    const cursor = decodeCursor(query.cursor);
    const mine = await this.grouped(userId);
    const heads = await this.prisma.$queryRaw<HeadRow[]>(Prisma.sql`
      WITH mine AS (${mine}), ranked AS (
        SELECT mine.*,
          row_number() OVER (PARTITION BY group_key ORDER BY created_at DESC, id DESC) AS place,
          bool_or(read_at IS NULL) OVER (PARTITION BY group_key) AS unread
        FROM mine
      )
      SELECT id, created_at, group_key, unread FROM ranked
      WHERE place = 1
        ${cursor ? Prisma.sql`AND (created_at, id) < (${cursor.createdAt}, ${cursor.id}::uuid)` : Prisma.empty}
      ORDER BY created_at DESC, id DESC
      LIMIT ${query.limit + 1}
    `);
    if (heads.length === 0) return { items: [], nextCursor: null };

    // Who is in each group: how many people, and the newest few. One more than is named, so
    // that the person in front (the newest row's, which two rows of one moment can make a
    // different one than the first here) can be left out and enough names remain.
    const people = await this.prisma.$queryRaw<PersonRow[]>(Prisma.sql`
      WITH mine AS (${mine}), people AS (
        SELECT group_key, actor_id, max(created_at) AS latest
        FROM mine
        WHERE actor_id IS NOT NULL AND group_key = ANY(${heads.map((head) => head.group_key)}::text[])
        GROUP BY group_key, actor_id
      ), placed AS (
        SELECT people.*,
          row_number() OVER (PARTITION BY group_key ORDER BY latest DESC, actor_id DESC) AS place,
          count(*) OVER (PARTITION BY group_key)::int AS size
        FROM people
      )
      SELECT group_key, actor_id, place::int, size FROM placed
      WHERE place <= ${NOTIFICATION_OTHERS_NAMED + 1}
    `);
    const [rows, actors] = await Promise.all([
      this.prisma.notification.findMany({
        where: { id: { in: heads.map((head) => head.id) } },
        select: notificationSelect,
      }),
      this.prisma.user.findMany({
        where: { id: { in: people.map((row) => row.actor_id) } },
        select: userSummarySelect,
      }),
    ]);
    const rowById = new Map(rows.map((row) => [row.id, row]));
    const actorById = new Map(actors.map((actor) => [actor.id, actor]));
    const groupOf = (key: string, inFront: string | undefined): NotificationGroup => {
      const members = people.filter((row) => row.group_key === key);
      return {
        others: Math.max(0, (members[0]?.size ?? 1) - 1),
        otherActors: members
          .filter((row) => row.actor_id !== inFront)
          .toSorted((a, b) => a.place - b.place)
          .slice(0, NOTIFICATION_OTHERS_NAMED)
          .flatMap((row) => {
            const actor = actorById.get(row.actor_id);
            return actor ? [toUserSummary(actor, this.assets.base)] : [];
          }),
      };
    };
    return paginateWith(
      heads.flatMap((head) => {
        const row = rowById.get(head.id);
        return row ? [{ head, row }] : [];
      }),
      query.limit,
      ({ head }) => encodeCursor({ createdAt: head.created_at, id: head.id }),
      ({ head, row }) => ({
        ...toNotification(row, this.assets.base, groupOf(head.group_key, row.actor?.id)),
        // Unread while anything in the group is: the newest row alone may have been read.
        readAt: head.unread ? null : (row.readAt?.toISOString() ?? null),
      }),
    );
  }

  /** What the bell counts: items of the list with something unread, not rows. */
  async unreadCount(userId: string): Promise<UnreadCount> {
    const mine = await this.grouped(userId);
    const [answer] = await this.prisma.$queryRaw<{ count: number }[]>(Prisma.sql`
      WITH mine AS (${mine})
      SELECT count(DISTINCT group_key)::int AS count FROM mine WHERE read_at IS NULL
    `);
    return { count: answer?.count ?? 0 };
  }

  /** Everything up to now; the page calls it when it opens. */
  async markAllRead(userId: string, now = new Date()): Promise<void> {
    await this.prisma.notification.updateMany({
      where: { userId, readAt: null },
      data: { readAt: now },
    });
  }

  /**
   * One item of the list: the row and whatever the list folds in with it. A second call leaves
   * the first mark alone. Somebody else's is a 404.
   */
  async markRead(userId: string, id: string, now = new Date()): Promise<void> {
    const row = await this.prisma.notification.findFirst({
      where: { id, userId },
      select: { id: true },
    });
    if (!row) throw notFound('Notification not found');
    await this.prisma.$executeRaw(Prisma.sql`
      UPDATE notifications n SET read_at = ${now}
      WHERE n.user_id = ${userId}::uuid AND n.read_at IS NULL
        AND ${GROUP_KEY} = (
          SELECT ${GROUP_KEY} FROM notifications n WHERE n.id = ${id}::uuid
        )
    `);
  }

  /**
   * Writes the notification and pushes it. Nobody is told about their own doing. A repeat of
   * the same event (a reaction removed and put back, a mention edited out and in) refreshes
   * the one row, new and unread again, rather than adding another; the unique key covers the
   * types whose subjects are all set, this lookup the ones with a null subject. A badge and the
   * end of one's own poll have no actor, so those two rules do not apply to them. Nobody is told
   * about a post they cannot open either (`canRead`): a mention in a private account's post, or a
   * quote by one, would lead to a page that is not there (ADR 0025), and a reply under the post
   * of someone they are blocked with, or who is suspended, would show its words (audit
   * 2026-12-18).
   */
  async notify(input: NotificationInput): Promise<Notification | null> {
    if (input.actorId !== null) {
      if (input.userId === input.actorId) return null;
      // Nothing from someone the recipient blocked, who blocked them, or whom they muted (ADR 0016).
      if (await this.visibility.isSilencedFor(input.userId, input.actorId)) return null;
    }
    if (input.postId) {
      const post = await this.prisma.post.findUnique({
        where: { id: input.postId },
        select: { authorId: true },
      });
      if (post && !(await this.visibility.canRead(input.userId, post.authorId))) return null;
    }
    // A kind the member switched off in Settings (R25) is not written, and so not pushed.
    const recipient = await this.prisma.user.findUnique({
      where: { id: input.userId },
      select: { settings: true },
    });
    if (!recipient) return null;
    const { notificationsOff } = toUserSettings(recipient.settings);
    if (notificationsOff.includes(NOTIFICATION_PHRASES[input.type].kind)) return null;
    const key = {
      userId: input.userId,
      type: input.type,
      actorId: input.actorId,
      postId: input.postId ?? null,
      commentId: input.commentId ?? null,
      achievementKey: input.achievementKey ?? null,
      gameId: input.gameId ?? null,
    };
    const existing = await this.prisma.notification.findFirst({ where: key, select: { id: true } });
    const row = existing
      ? await this.prisma.notification.update({
          where: { id: existing.id },
          data: { createdAt: new Date(), readAt: null },
          select: notificationSelect,
        })
      : await this.prisma.notification.create({ data: key, select: notificationSelect });
    const notification = toNotification(row, this.assets.base);
    await this.events.emitAsync(
      NotificationCreatedEvent.EVENT,
      new NotificationCreatedEvent(input.userId, notification),
    );
    return notification;
  }

  /** An undone action (unlike, unfollow) takes its notification with it, read or not. */
  async retract(where: {
    type: NotificationType;
    actorId: string;
    userId?: string;
    postId?: string;
  }): Promise<void> {
    await this.prisma.notification.deleteMany({ where });
  }

  /**
   * What a game's notifications said is over (ADR 0032): the invitation once it was answered,
   * "your move" once the game ended. Read or not, for both players.
   */
  async retractGame(gameId: string, types: NotificationType[]): Promise<void> {
    await this.prisma.notification.deleteMany({ where: { gameId, type: { in: types } } });
  }

  /**
   * A request to follow that the member let through reads on as the follow it became
   * (ADR 0025): the same row where it stood, read, since it was the member's own doing. Without
   * a row (the kind is switched off, the requester muted, the row aged out) nothing is written.
   */
  async requestAccepted(userId: string, actorId: string, now = new Date()): Promise<void> {
    const request = await this.prisma.notification.findFirst({
      where: { userId, actorId, type: 'FOLLOW_REQUESTED' },
      select: { id: true, readAt: true },
    });
    if (!request) return;
    await this.prisma.$transaction([
      this.prisma.notification.deleteMany({ where: { userId, actorId, type: 'USER_FOLLOWED' } }),
      this.prisma.notification.update({
        where: { id: request.id },
        data: { type: 'USER_FOLLOWED', readAt: request.readAt ?? now },
      }),
    ]);
  }

  /** Housekeeping (JobsService). Returns the count. */
  async deleteOlderThan(before: Date): Promise<number> {
    const { count } = await this.prisma.notification.deleteMany({
      where: { createdAt: { lt: before } },
    });
    return count;
  }
}
