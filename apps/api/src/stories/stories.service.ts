import { Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { CursorQuery, Paginated, UserPublic } from '@beso/shared';
import {
  type CreateStoryData,
  STORY_BACKGROUNDS,
  STORY_LIFETIME_HOURS,
  STORY_MAX_ACTIVE,
  type Story,
  type StoryGroup,
  inRowOrder,
} from '@beso/shared/stories';
import { AssetsService } from '../assets/assets.service.js';
import { badRequest, forbidden, notFound, validationError } from '../common/errors.js';
import { decodeCursor, paginateBy } from '../common/pagination.js';
import { StoryCreatedEvent, StoryViewedEvent } from '../events/story.events.js';
import type { Prisma } from '../generated/prisma/client.js';
import { VisibilityService } from '../moderation/visibility.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { UploadsService } from '../uploads/uploads.service.js';
import { toUserPublic, userPublicSelect } from '../users/users.mapper.js';
import { UsersService } from '../users/users.service.js';
import { type StoryRow, storySelect, toStory } from './stories.mapper.js';

const HOUR_MS = 60 * 60 * 1000;
/** A story is on show from its making until its day is over, unless it was cleared before. */
const showing = (now: Date) =>
  ({ expiresAt: { gt: now }, clearedAt: null }) satisfies Prisma.StoryWhereInput;
/** The row above the feed carries every story of the people it shows; nobody follows this many. */
const FEED_STORIES_MAX = 500;

/**
 * Stories (ADR 0026): made by a member, shown for a day to whoever may read their posts
 * (`VisibilityService.canRead`, so blocks and private accounts apply as they do to posts),
 * opened once per viewer, and cleared when the day is over. The clock is a parameter wherever a
 * test wants a day of its own.
 */
@Injectable()
export class StoriesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly uploads: UploadsService,
    private readonly users: UsersService,
    private readonly events: EventEmitter2,
    private readonly assets: AssetsService,
    private readonly visibility: VisibilityService,
  ) {}

  async create(authorId: string, input: CreateStoryData, now = new Date()): Promise<Story> {
    if (input.imageKey !== undefined) {
      await this.uploads.assertOwned(input.imageKey, {
        ownerId: authorId,
        kind: 'story',
        field: 'imageKey',
      });
      // One upload, one story: taking either down must not take the other's picture.
      const used = await this.prisma.story.count({ where: { imageKey: input.imageKey } });
      if (used > 0) throw validationError({ imageKey: 'This picture is a story already' });
    }
    const active = await this.prisma.story.count({ where: { userId: authorId, ...showing(now) } });
    if (active >= STORY_MAX_ACTIVE) {
      throw badRequest(
        `You have ${STORY_MAX_ACTIVE} stories showing, which is the most at once. Take one down or wait for one to end.`,
      );
    }
    const row = await this.prisma.story.create({
      data: {
        userId: authorId,
        imageKey: input.imageKey ?? null,
        text: input.text ? input.text : null,
        // Words alone stand on a ground; a picture is its own.
        background:
          input.imageKey === undefined ? (input.background ?? STORY_BACKGROUNDS[0]) : null,
        createdAt: now,
        expiresAt: new Date(now.getTime() + STORY_LIFETIME_HOURS * HOUR_MS),
      },
      select: storySelect(authorId),
    });
    await this.events.emitAsync(
      StoryCreatedEvent.EVENT,
      new StoryCreatedEvent(row.id, authorId, await this.audience(authorId)),
    );
    return toStory(row, this.assets.base, authorId);
  }

  /**
   * Whose rows a new story belongs in: the author's own, and those of the followers who may
   * open it (the rule of the feed: nobody on either side of a block, nobody who muted them).
   */
  private async audience(authorId: string): Promise<string[]> {
    const follows = await this.prisma.follow.findMany({
      where: { followeeId: authorId },
      select: { followerId: true },
    });
    const followers = await this.visibility.viewersOf(
      follows.map((follow) => follow.followerId),
      [authorId],
    );
    return [authorId, ...followers];
  }

  /** The author's own, or an admin's from the reports queue (`asAdmin`, ADR 0016). */
  async delete(
    viewerId: string,
    storyId: string,
    options: { asAdmin?: boolean } = {},
  ): Promise<void> {
    const story = await this.prisma.story.findUnique({
      where: { id: storyId },
      select: { userId: true, imageKey: true },
    });
    if (!story) throw notFound('Story not found');
    if (!options.asAdmin && story.userId !== viewerId) {
      throw forbidden('You can only take down your own stories');
    }
    await this.prisma.story.delete({ where: { id: storyId } });
    await this.uploads.discard(story.imageKey);
  }

  /**
   * The row above the feed: the stories on show of the viewer and of the people they follow,
   * one group per member, in the row's order (`inRowOrder`: the viewer's own, then whoever has
   * something they have not opened, then the rest). Nothing by someone blocked, suspended or
   * muted.
   */
  async feed(viewerId: string, now = new Date()): Promise<Paginated<StoryGroup>> {
    const rows = await this.prisma.story.findMany({
      where: {
        ...showing(now),
        userId: { notIn: await this.visibility.silencedIds(viewerId) },
        user: { OR: [{ id: viewerId }, { followers: { some: { followerId: viewerId } } }] },
      },
      select: storySelect(viewerId),
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: FEED_STORIES_MAX,
    });
    const byMember = new Map<string, StoryRow[]>();
    for (const row of rows) {
      byMember.set(row.user.id, [...(byMember.get(row.user.id) ?? []), row]);
    }
    const others = [...byMember.keys()].filter((id) => id !== viewerId);
    const closed = new Set(await this.visibility.closedTo(viewerId, others));
    const groups = [...byMember.values()].map((stories) =>
      this.group(stories, viewerId, !closed.has(stories[0]?.user.id ?? viewerId)),
    );
    return { items: inRowOrder(groups, viewerId), nextCursor: null };
  }

  /**
   * One member's stories on show, for their profile: empty when they have none, and when the
   * viewer may not read their posts (a block, a private account they do not follow).
   */
  async byUser(viewerId: string, userId: string, now = new Date()): Promise<StoryGroup> {
    const user = await this.users.summary(userId);
    if (!user) throw notFound('User not found');
    if (!(await this.visibility.canRead(viewerId, userId))) {
      return { user, stories: [], seen: true, canReply: false };
    }
    const rows = await this.prisma.story.findMany({
      where: { userId, ...showing(now) },
      select: storySelect(viewerId),
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const closed =
      userId === viewerId || rows.length === 0 || (await this.closedTo(viewerId, userId));
    return { ...this.group(rows, viewerId, !closed), user };
  }

  private async closedTo(viewerId: string, userId: string): Promise<boolean> {
    return (await this.visibility.closedTo(viewerId, [userId])).length > 0;
  }

  private group(rows: StoryRow[], viewerId: string, open: boolean): StoryGroup {
    const stories = rows.map((row) => toStory(row, this.assets.base, viewerId));
    const [first] = stories;
    if (!first) throw new Error('A group of stories needs a story');
    return {
      user: first.author,
      stories,
      seen: stories.every((story) => story.seen),
      canReply: open && first.author.id !== viewerId,
    };
  }

  /**
   * The author of a story the viewer may open now: it is on show, and its author's posts are
   * theirs to read. A 404 otherwise, whichever the reason.
   */
  private async authorOf(viewerId: string, storyId: string, now: Date): Promise<string> {
    const story = await this.prisma.story.findFirst({
      where: { id: storyId, ...showing(now) },
      select: { userId: true },
    });
    if (!story || !(await this.visibility.canRead(viewerId, story.userId))) {
      throw notFound('Story not found');
    }
    return story.userId;
  }

  /** The viewer opened it. Once per viewer, never for one's own; only the first time is told. */
  async view(viewerId: string, storyId: string, now = new Date()): Promise<void> {
    const authorId = await this.authorOf(viewerId, storyId, now);
    if (authorId === viewerId) return;
    const result = await this.prisma.storyView.createMany({
      data: { storyId, viewerId, viewedAt: now },
      skipDuplicates: true,
    });
    if (result.count === 1) {
      await this.events.emitAsync(
        StoryViewedEvent.EVENT,
        new StoryViewedEvent(storyId, viewerId, authorId),
      );
    }
  }

  /**
   * Who opened the story, newest first: for its author alone, while it shows. To anyone else
   * the story's viewers do not exist. Members on either side of a block with the author are
   * left out; the count on the story keeps them.
   */
  async viewers(
    viewerId: string,
    storyId: string,
    query: CursorQuery,
    now = new Date(),
  ): Promise<Paginated<UserPublic>> {
    const own = await this.prisma.story.count({
      where: { id: storyId, userId: viewerId, ...showing(now) },
    });
    if (own === 0) throw notFound('Story not found');
    const cursor = decodeCursor(query.cursor);
    const rows = await this.prisma.storyView.findMany({
      where: {
        AND: [
          { storyId, viewerId: { notIn: await this.visibility.blockedIds(viewerId) } },
          cursor
            ? {
                OR: [
                  { viewedAt: { lt: cursor.createdAt } },
                  { viewedAt: cursor.createdAt, viewerId: { lt: cursor.id } },
                ],
              }
            : {},
        ],
      },
      select: {
        viewerId: true,
        viewedAt: true,
        viewer: { select: userPublicSelect(viewerId) },
      },
      orderBy: [{ viewedAt: 'desc' }, { viewerId: 'desc' }],
      take: query.limit + 1,
    });
    return paginateBy(
      rows,
      query.limit,
      (row) => ({ createdAt: row.viewedAt, id: row.viewerId }),
      (row) => toUserPublic(row.viewer, this.assets.base, viewerId),
    );
  }

  /**
   * Housekeeping (the frequent jobs): stories whose day is over lose their content in one
   * statement (the picture's key, the words, who opened them) and are stamped, so a second run
   * finds nothing; then the files go. A file that outlives a crash in between is nobody's any
   * more and leaves with the daily orphans. Returns the count cleared.
   */
  async clearExpired(now: Date): Promise<number> {
    const due = await this.prisma.$queryRaw<{ id: string; image_key: string | null }[]>`
      WITH due AS (
        SELECT id, image_key FROM stories
        WHERE expires_at <= ${now} AND cleared_at IS NULL
        FOR UPDATE SKIP LOCKED
      ), cleared AS (
        UPDATE stories AS s
        SET cleared_at = ${now}, image_key = NULL, text = NULL, background = NULL
        FROM due WHERE s.id = due.id
      ), unseen AS (
        DELETE FROM story_views AS v USING due WHERE v.story_id = due.id
      )
      SELECT id, image_key FROM due`;
    for (const story of due) {
      // oxlint-disable-next-line no-await-in-loop -- a handful of files, one at a time
      await this.uploads.discard(story.image_key);
    }
    return due.length;
  }
}
