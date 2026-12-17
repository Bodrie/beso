import type { Notification } from '@beso/shared';
import { excerpt } from '../activities/activities.mapper.js';
import type { Prisma } from '../generated/prisma/client.js';
import { toUserSummary, userSummarySelect } from '../users/users.mapper.js';

export const notificationSelect = {
  id: true,
  type: true,
  achievementKey: true,
  readAt: true,
  createdAt: true,
  actor: { select: userSummarySelect },
  post: { select: { id: true, content: true } },
  comment: { select: { id: true, content: true } },
  // Whose notification it is, to say how the game went for them.
  userId: true,
  game: {
    select: { id: true, type: true, status: true, winnerId: true },
  },
} satisfies Prisma.NotificationSelect;

export type NotificationRow = Prisma.NotificationGetPayload<{ select: typeof notificationSelect }>;

/** The rest of a group the list folded into this row (R25); a row read alone has none. */
export type NotificationGroup = { others: number; otherActors: Notification['otherActors'] };
const ALONE: NotificationGroup = { others: 0, otherActors: [] };

export function toNotification(
  row: NotificationRow,
  assetsBase: string,
  group: NotificationGroup = ALONE,
): Notification {
  return {
    id: row.id,
    type: row.type,
    actor: row.actor ? toUserSummary(row.actor, assetsBase) : null,
    achievementKey: row.achievementKey,
    post: row.post ? { id: row.post.id, excerpt: excerpt(row.post.content) } : null,
    comment: row.comment ? { id: row.comment.id, excerpt: excerpt(row.comment.content) } : null,
    game: row.game
      ? {
          id: row.game.id,
          type: row.game.type,
          outcome:
            row.game.status !== 'finished'
              ? null
              : row.game.winnerId === null
                ? 'drawn'
                : row.game.winnerId === row.userId
                  ? 'won'
                  : 'lost',
        }
      : null,
    readAt: row.readAt === null ? null : row.readAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    ...group,
  };
}
