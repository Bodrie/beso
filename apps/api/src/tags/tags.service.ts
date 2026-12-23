import { Injectable } from '@nestjs/common';
import type { Paginated, TrendingTag } from '@beso/shared';
import { Prisma } from '../generated/prisma/client.js';
import { VisibilityService } from '../moderation/visibility.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { escapeLike } from '../users/users.service.js';

/** Tags are "trending" by how many posts carried them in the last week. */
export const TRENDING_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
/** `#` autocomplete looks further back: a tag used this season is worth offering. */
export const SUGGEST_WINDOW_MS = 90 * 24 * 60 * 60 * 1000;
export const SUGGEST_LIMIT = 8;

type TagRow = { tag: string; count: number };
type Ranking = { since: Date; limit: number; prefix?: string };

/**
 * Two numbers per tag, and only one of them is shown (ADR 0013 amendment 2026-12-22):
 *
 * - **What ranks a tag** is how many posts carried it inside the window, among what everyone
 *   can read: a tag used only on the posts of private accounts (ADR 0025) is nobody's trend,
 *   and neither is one used only by people the reader does not hear from.
 * - **What is written next to it** is how many posts the reader finds behind it, however old:
 *   the list of `GET /tags/:tag/posts`, counted on the same rule (`hiddenAuthorIds`). A count
 *   of the window alone read as a mistake: "1 post" led to a page of four.
 */
@Injectable()
export class TagsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly visibility: VisibilityService,
  ) {}

  /**
   * Tags starting with `prefix` among the posts of the last 90 days, most used first, at most
   * eight: what the composer offers while `#` is being typed.
   */
  suggest(viewerId: string, prefix: string): Promise<Paginated<TrendingTag>> {
    return this.ranked(viewerId, {
      since: new Date(Date.now() - SUGGEST_WINDOW_MS),
      limit: SUGGEST_LIMIT,
      prefix,
    });
  }

  /** The most used tags of the last week, most used first. Not paginated. */
  trending(viewerId: string, limit: number): Promise<Paginated<TrendingTag>> {
    return this.ranked(viewerId, { since: new Date(Date.now() - TRENDING_WINDOW_MS), limit });
  }

  /**
   * By use inside the window, then by the posts behind the tag, then by name. One statement:
   * the window is indexed (`created_at`), and the count behind each tag of the window is a
   * lookup on the primary key `(tag, post_id)`, which also serves the prefix.
   */
  private async ranked(viewerId: string, ranking: Ranking): Promise<Paginated<TrendingTag>> {
    const hidden = await this.visibility.hiddenAuthorIds(viewerId);
    const starting =
      ranking.prefix === undefined
        ? Prisma.empty
        : Prisma.sql`AND h.tag LIKE ${`${escapeLike(ranking.prefix)}%`}`;
    const items = await this.prisma.$queryRaw<TagRow[]>(Prisma.sql`
      SELECT used.tag, behind.count
      FROM (
        SELECT h.tag, COUNT(*) AS uses
        FROM post_hashtags h
        JOIN posts p ON p.id = h.post_id
        JOIN users u ON u.id = p.author_id
        WHERE h.created_at >= ${ranking.since}
          AND NOT u.is_private
          AND NOT (p.author_id = ANY(${hidden}::uuid[]))
          ${starting}
        GROUP BY h.tag
      ) AS used
      CROSS JOIN LATERAL (
        SELECT COUNT(*)::int AS count
        FROM post_hashtags h
        JOIN posts p ON p.id = h.post_id
        WHERE h.tag = used.tag
          AND NOT (p.author_id = ANY(${hidden}::uuid[]))
      ) AS behind
      ORDER BY used.uses DESC, behind.count DESC, used.tag ASC
      LIMIT ${ranking.limit}
    `);
    return { items, nextCursor: null };
  }
}
