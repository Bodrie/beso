import { Injectable } from '@nestjs/common';
import { blocked, notFound } from '../common/errors.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { toUserSettings } from '../users/users.mapper.js';

export type Relationship = { blocked: boolean; blockedMe: boolean; muted: boolean };

/**
 * Who may not see whom (ADR 0016) and who may read whose posts (ADR 0025). A block works both
 * ways and is enforced here and in the services, never by the client; a mute works for the muter
 * alone; a private account's posts are for the member and their followers. Services ask for the
 * id lists and put them into their `where`s, so every list answers the same question the same
 * way. Which list a query wants:
 *
 * - people (search, lists of people): `blockedIds` (`isBlockedFor` for one of them,
 *   `blockedAmong` for a list every one of them gets);
 * - people whose doings the viewer does not want (suggestions, who a notification or an activity
 *   is from): `silencedIds`;
 * - authors in a list of posts or an embed: `hiddenAuthorIds`;
 * - an author whose posts the viewer went to (a profile, one post): `unreadableAuthorIds`,
 *   or `canRead` for one author.
 */
@Injectable()
export class VisibilityService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Members on either side of a block with the viewer, plus every suspended member: nothing
   * of theirs reaches the viewer (ADR 0016).
   */
  async blockedIds(viewerId: string): Promise<string[]> {
    const [blocks, suspended] = await Promise.all([
      this.prisma.block.findMany({
        where: { OR: [{ blockerId: viewerId }, { blockedId: viewerId }] },
        select: { blockerId: true, blockedId: true },
      }),
      this.prisma.user.findMany({
        where: { suspendedAt: { not: null }, id: { not: viewerId } },
        select: { id: true },
      }),
    ]);
    return [
      ...new Set([
        ...blocks.map((row) => (row.blockerId === viewerId ? row.blockedId : row.blockerId)),
        ...suspended.map((row) => row.id),
      ]),
    ];
  }

  /**
   * `blockedIds` asked about one member: whether nothing of `otherId` reaches the viewer (a block
   * either way, or a suspension). For what is read by id and would be left out of a list.
   */
  async isBlockedFor(viewerId: string, otherId: string): Promise<boolean> {
    if (viewerId === otherId) return false;
    const count = await this.prisma.user.count({
      where: {
        id: otherId,
        OR: [
          { suspendedAt: { not: null } },
          { blocking: { some: { blockedId: viewerId } } },
          { blockedBy: { some: { blockerId: viewerId } } },
        ],
      },
    });
    return count > 0;
  }

  /**
   * Among `userIds`, who must not be shown whom: for every member on either side of a block
   * with another one of them, the ids across it. One query however many there are, for a list
   * that goes to all of them at once (who is online).
   */
  async blockedAmong(userIds: readonly string[]): Promise<Map<string, Set<string>>> {
    const across = new Map<string, Set<string>>();
    if (userIds.length < 2) return across;
    const rows = await this.prisma.block.findMany({
      where: { blockerId: { in: [...userIds] }, blockedId: { in: [...userIds] } },
      select: { blockerId: true, blockedId: true },
    });
    const hide = (from: string, who: string): void => {
      const hidden = across.get(from);
      if (hidden) hidden.add(who);
      else across.set(from, new Set([who]));
    };
    for (const { blockerId, blockedId } of rows) {
      hide(blockerId, blockedId);
      hide(blockedId, blockerId);
    }
    return across;
  }

  /** People the viewer hears nothing from: the blocked set plus whom the viewer muted. */
  async silencedIds(viewerId: string): Promise<string[]> {
    const [blocks, mutes] = await Promise.all([
      this.blockedIds(viewerId),
      this.prisma.mute.findMany({ where: { muterId: viewerId }, select: { mutedId: true } }),
    ]);
    return [...new Set([...blocks, ...mutes.map((row) => row.mutedId)])];
  }

  /**
   * The private members whose posts are closed to the viewer (ADR 0025): every private account
   * but the viewer's own and the ones the viewer follows. The members themselves stay in sight
   * (they can be found, and asked); only what they post is theirs and their followers'.
   */
  async closedIds(viewerId: string): Promise<string[]> {
    const rows = await this.prisma.user.findMany({
      where: {
        isPrivate: true,
        id: { not: viewerId },
        followers: { none: { followerId: viewerId } },
      },
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  /**
   * Authors whose posts every list of posts and every embed leaves out for the viewer: the
   * blocked and the muted, and the private accounts the viewer does not follow.
   */
  async hiddenAuthorIds(viewerId: string): Promise<string[]> {
    const [silenced, closed] = await Promise.all([
      this.silencedIds(viewerId),
      this.closedIds(viewerId),
    ]);
    return [...new Set([...silenced, ...closed])];
  }

  /**
   * Authors whose posts the viewer cannot open even when they go looking: the blocked and the
   * private accounts they do not follow. A muted member's own page still shows their posts.
   */
  async unreadableAuthorIds(viewerId: string): Promise<string[]> {
    const [blocks, closed] = await Promise.all([
      this.blockedIds(viewerId),
      this.closedIds(viewerId),
    ]);
    return [...new Set([...blocks, ...closed])];
  }

  /** Whether `authorId` is a private account the viewer does not follow (and is not their own). */
  async isClosedTo(viewerId: string, authorId: string): Promise<boolean> {
    if (viewerId === authorId) return false;
    const count = await this.prisma.user.count({
      where: {
        id: authorId,
        isPrivate: true,
        followers: { none: { followerId: viewerId } },
      },
    });
    return count > 0;
  }

  /**
   * Whether the viewer may open what `authorId` posts, and what sits under it: their own
   * always; otherwise no block between the two, the author not suspended, and a private author
   * followed by the viewer. One query, for the places that ask about one author.
   */
  async canRead(viewerId: string, authorId: string): Promise<boolean> {
    if (viewerId === authorId) return true;
    const count = await this.prisma.user.count({
      where: {
        id: authorId,
        suspendedAt: null,
        OR: [{ isPrivate: false }, { followers: { some: { followerId: viewerId } } }],
        blocking: { none: { blockedId: viewerId } },
        blockedBy: { none: { blockerId: viewerId } },
      },
    });
    return count > 0;
  }

  /**
   * For anything done to a post or under it (a like, a comment, a vote): 403 `BLOCKED` across a
   * block as before, and a 404 where a private author keeps the post from the viewer, who has no
   * way of knowing it is there.
   */
  async assertMayReach(viewerId: string, authorId: string, missing = 'Post not found') {
    await this.assertNotBlocked(viewerId, authorId);
    // `canRead`, not only `isClosedTo`: a suspended member's post, which no list shows, could
    // still be liked or reposted by its id (audit 2026-12-18).
    if (!(await this.canRead(viewerId, authorId))) throw notFound(missing);
  }

  /**
   * Of `recipientIds`, the members `senderId` may not start a chat with or add to one (R23):
   * either side blocked the other (or the member is suspended), or the member's `messagesFrom`
   * keeps the sender out ("following" lets in the people that member follows). A chat already
   * under way is not this rule's business.
   */
  async closedTo(senderId: string, recipientIds: readonly string[]): Promise<string[]> {
    if (recipientIds.length === 0) return [];
    const [across, rows] = await Promise.all([
      this.blockedIds(senderId),
      this.prisma.user.findMany({
        where: { id: { in: [...recipientIds] } },
        select: {
          id: true,
          settings: true,
          following: { where: { followeeId: senderId }, select: { followeeId: true } },
        },
      }),
    ]);
    const closed = new Set(across.filter((id) => recipientIds.includes(id)));
    for (const row of rows) {
      const { messagesFrom } = toUserSettings(row.settings);
      if (
        messagesFrom === 'nobody' ||
        (messagesFrom === 'following' && row.following.length === 0)
      ) {
        closed.add(row.id);
      }
    }
    return [...closed];
  }

  async isBlockedBetween(a: string, b: string): Promise<boolean> {
    const count = await this.prisma.block.count({
      where: {
        OR: [
          { blockerId: a, blockedId: b },
          { blockerId: b, blockedId: a },
        ],
      },
    });
    return count > 0;
  }

  /** 403 `BLOCKED` when either of the two blocked the other. */
  async assertNotBlocked(viewerId: string, otherId: string): Promise<void> {
    if (await this.isBlockedBetween(viewerId, otherId)) throw blocked();
  }

  /**
   * The members among `viewerIds` who may see something by, about or on the posts of every one
   * of `subjectIds`: `hiddenAuthorIds` asked the other way round, in a few queries however many
   * viewers there are (for pushes that go to many). Nobody, when a subject is suspended. When
   * the thing is on a post, `postAuthorId` is its author: a private one narrows the viewers to
   * their followers (ADR 0025), whoever else is a subject.
   */
  async viewersOf(
    viewerIds: readonly string[],
    subjectIds: readonly string[],
    postAuthorId?: string,
  ): Promise<string[]> {
    if (viewerIds.length === 0) return [];
    const subjects = [...new Set(subjectIds)];
    const [suspended, blocks, mutes, readers] = await Promise.all([
      this.prisma.user.count({ where: { id: { in: subjects }, suspendedAt: { not: null } } }),
      this.prisma.block.findMany({
        where: {
          OR: [
            { blockerId: { in: [...viewerIds] }, blockedId: { in: subjects } },
            { blockerId: { in: subjects }, blockedId: { in: [...viewerIds] } },
          ],
        },
        select: { blockerId: true, blockedId: true },
      }),
      this.prisma.mute.findMany({
        where: { muterId: { in: [...viewerIds] }, mutedId: { in: subjects } },
        select: { muterId: true },
      }),
      postAuthorId === undefined ? null : this.readersAmong(viewerIds, postAuthorId),
    ]);
    if (suspended > 0) return [];
    const viewers = new Set(viewerIds);
    const subjectSet = new Set(subjects);
    const excluded = new Set(mutes.map((row) => row.muterId));
    for (const { blockerId, blockedId } of blocks) {
      if (viewers.has(blockerId) && subjectSet.has(blockedId)) excluded.add(blockerId);
      if (viewers.has(blockedId) && subjectSet.has(blockerId)) excluded.add(blockedId);
    }
    return viewerIds.filter((id) => !excluded.has(id) && (readers === null || readers.has(id)));
  }

  /** Of `viewerIds`, who a private `authorId` lets read their posts; null when the account is open. */
  private async readersAmong(
    viewerIds: readonly string[],
    authorId: string,
  ): Promise<ReadonlySet<string> | null> {
    const author = await this.prisma.user.findUnique({
      where: { id: authorId },
      select: { isPrivate: true },
    });
    if (!author?.isPrivate) return null;
    const follows = await this.prisma.follow.findMany({
      where: { followeeId: authorId, followerId: { in: [...viewerIds] } },
      select: { followerId: true },
    });
    return new Set([authorId, ...follows.map((follow) => follow.followerId)]);
  }

  /** Notifications: nothing from someone the recipient blocked, who blocked them, or whom they muted. */
  async isSilencedFor(recipientId: string, actorId: string): Promise<boolean> {
    if (await this.isBlockedBetween(recipientId, actorId)) return true;
    const muted = await this.prisma.mute.count({
      where: { muterId: recipientId, mutedId: actorId },
    });
    return muted > 0;
  }

  /** The flags a profile carries about the viewer and its owner. */
  async relationship(viewerId: string, otherId: string): Promise<Relationship> {
    const [byViewer, byOther, mutes] = await Promise.all([
      this.prisma.block.count({ where: { blockerId: viewerId, blockedId: otherId } }),
      this.prisma.block.count({ where: { blockerId: otherId, blockedId: viewerId } }),
      this.prisma.mute.count({ where: { muterId: viewerId, mutedId: otherId } }),
    ]);
    return { blocked: byViewer > 0, blockedMe: byOther > 0, muted: mutes > 0 };
  }
}
