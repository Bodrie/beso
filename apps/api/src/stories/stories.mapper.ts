import { type Story, storyBackgroundSchema } from '@beso/shared/stories';
import type { Prisma } from '../generated/prisma/client.js';
import { storedImageSelect, toStoredImage } from '../uploads/uploads.mapper.js';
import { toUserSummary, userSummarySelect } from '../users/users.mapper.js';

/** A story with its author, whether the viewer opened it, and how many did. */
export function storySelect(viewerId: string) {
  return {
    id: true,
    text: true,
    background: true,
    createdAt: true,
    expiresAt: true,
    user: { select: userSummarySelect },
    image: { select: storedImageSelect },
    views: { where: { viewerId }, select: { viewerId: true } },
    _count: { select: { views: true } },
  } satisfies Prisma.StorySelect;
}

export type StoryRow = Prisma.StoryGetPayload<{ select: ReturnType<typeof storySelect> }>;

/** `viewerId` is whom the row was selected for: their own story counts as seen and shows its count. */
export function toStory(row: StoryRow, assetsBase: string, viewerId: string): Story {
  const own = row.user.id === viewerId;
  const background = storyBackgroundSchema.safeParse(row.background);
  return {
    id: row.id,
    author: toUserSummary(row.user, assetsBase),
    image: row.image ? toStoredImage(row.image, assetsBase) : null,
    text: row.text,
    background: background.success ? background.data : null,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    seen: own || row.views.length > 0,
    views: own ? row._count.views : null,
  };
}
