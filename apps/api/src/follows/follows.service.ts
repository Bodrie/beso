import { Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  type CursorQuery,
  type FollowState,
  KNOWN_FOLLOWERS_SHOWN,
  type KnownFollowers,
  type Paginated,
  type UnreadCount,
  type UserPublic,
} from '@beso/shared';
import { AssetsService } from '../assets/assets.service.js';
import { badRequest, notFound } from '../common/errors.js';
import { decodeCursor, keysetAfter, paginateBy } from '../common/pagination.js';
import {
  FollowRequestEndedEvent,
  FollowRequestedEvent,
  UserFollowedEvent,
  UserUnfollowedEvent,
} from '../events/user.events.js';
import { VisibilityService } from '../moderation/visibility.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  toUserPublic,
  toUserSummary,
  userPublicSelect,
  userSummarySelect,
} from '../users/users.mapper.js';
import { UsersService } from '../users/users.service.js';

const NOBODY: Paginated<UserPublic> = { items: [], nextCursor: null };

@Injectable()
export class FollowsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly events: EventEmitter2,
    private readonly assets: AssetsService,
    private readonly visibility: VisibilityService,
  ) {}

  /**
   * Idempotent; only a new follow emits an event. A private account is asked first (ADR 0025):
   * the answer says which of the two happened. `viaInvite`: the follow an invite makes (F1),
   * which the inviter asked for themselves and so needs no second yes.
   */
  async follow(
    viewerId: string,
    targetId: string,
    options: { viaInvite?: boolean } = {},
  ): Promise<FollowState> {
    if (viewerId === targetId) throw badRequest('You cannot follow yourself');
    const target = await this.prisma.user.findUnique({
      where: { id: targetId },
      select: {
        isPrivate: true,
        followers: { where: { followerId: viewerId }, select: { followerId: true } },
      },
    });
    if (!target) throw notFound('User not found');
    await this.visibility.assertNotBlocked(viewerId, targetId);
    if (target.followers.length > 0) return { following: true, requested: false };
    if (target.isPrivate && !options.viaInvite) {
      const asked = await this.prisma.followRequest.createMany({
        data: { requesterId: viewerId, targetId },
        skipDuplicates: true,
      });
      if (asked.count === 1) {
        await this.events.emitAsync(
          FollowRequestedEvent.EVENT,
          new FollowRequestedEvent(viewerId, targetId),
        );
      }
      return { following: false, requested: true };
    }
    const result = await this.prisma.follow.createMany({
      data: { followerId: viewerId, followeeId: targetId },
      skipDuplicates: true,
    });
    if (result.count === 1) {
      await this.events.emitAsync(
        UserFollowedEvent.EVENT,
        new UserFollowedEvent(viewerId, targetId, options.viaInvite ?? false),
      );
    }
    return { following: true, requested: false };
  }

  /** Ends the follow, or takes back a request that is still waiting. Idempotent. */
  async unfollow(viewerId: string, targetId: string): Promise<void> {
    await this.users.assertExists(targetId);
    await this.endFollow(viewerId, targetId);
    await this.endRequest(viewerId, targetId);
  }

  /**
   * Takes `followerId` off the viewer's followers (R20), without a block and without a word to
   * them: to everything else it is an unfollow (the activity and the notification of the follow
   * go, counts follow). Someone who is only asking is told no the same way. Idempotent; they may
   * follow, or ask, again.
   */
  async removeFollower(viewerId: string, followerId: string): Promise<void> {
    await this.users.assertExists(followerId);
    await this.endFollow(followerId, viewerId);
    await this.endRequest(followerId, viewerId);
  }

  private async endFollow(followerId: string, followeeId: string): Promise<void> {
    const result = await this.prisma.follow.deleteMany({ where: { followerId, followeeId } });
    if (result.count === 1) {
      await this.events.emitAsync(
        UserUnfollowedEvent.EVENT,
        new UserUnfollowedEvent(followerId, followeeId),
      );
    }
  }

  private async endRequest(requesterId: string, targetId: string): Promise<void> {
    const result = await this.prisma.followRequest.deleteMany({
      where: { requesterId, targetId },
    });
    if (result.count === 1) {
      await this.events.emitAsync(
        FollowRequestEndedEvent.EVENT,
        new FollowRequestEndedEvent(requesterId, targetId),
      );
    }
  }

  /**
   * The viewer lets `requesterId` follow them (ADR 0025): the request becomes the follow, in
   * one transaction, and is told as a follow that was accepted. A 404 without a request.
   */
  async accept(viewerId: string, requesterId: string): Promise<void> {
    const accepted = await this.prisma.$transaction(async (tx) => {
      const request = await tx.followRequest.deleteMany({
        where: { requesterId, targetId: viewerId },
      });
      if (request.count === 0) return null;
      const follow = await tx.follow.createMany({
        data: { followerId: requesterId, followeeId: viewerId },
        skipDuplicates: true,
      });
      return follow.count === 1;
    });
    if (accepted === null) throw notFound('This member is not asking to follow you');
    if (accepted) await this.announceAccepted(requesterId, viewerId);
  }

  private async announceAccepted(followerId: string, followeeId: string): Promise<void> {
    await this.events.emitAsync(
      UserFollowedEvent.EVENT,
      new UserFollowedEvent(followerId, followeeId, false, true),
    );
  }

  /**
   * Who is asking to follow the viewer, newest first. A suspended member's request waits
   * unseen, as everything of theirs does (ADR 0016); a block removed the request with it.
   */
  async requests(viewerId: string, query: CursorQuery): Promise<Paginated<UserPublic>> {
    const cursor = decodeCursor(query.cursor);
    const rows = await this.prisma.followRequest.findMany({
      where: {
        AND: [
          { targetId: viewerId, requester: { suspendedAt: null } },
          cursor ? keysetAfter(cursor, (id) => ({ requesterId: { lt: id } })) : {},
        ],
      },
      select: {
        requesterId: true,
        createdAt: true,
        requester: { select: userPublicSelect(viewerId) },
      },
      orderBy: [{ createdAt: 'desc' }, { requesterId: 'desc' }],
      take: query.limit + 1,
    });
    return paginateBy(
      rows,
      query.limit,
      (row) => ({ createdAt: row.createdAt, id: row.requesterId }),
      (row) => toUserPublic(row.requester, this.assets.base, viewerId),
    );
  }

  /** How many are waiting for the viewer's answer: the number beside "Follow requests". */
  async requestCount(viewerId: string): Promise<UnreadCount> {
    const count = await this.prisma.followRequest.count({
      where: { targetId: viewerId, requester: { suspendedAt: null } },
    });
    return { count };
  }

  /**
   * Makes the viewer's account private or open again (ADR 0025). Going private changes nothing
   * for the followers there are: they stay, and only new ones are asked about. Opening it lets
   * in everyone who was waiting, since nothing is left to ask. Idempotent.
   */
  async setPrivate(viewerId: string, isPrivate: boolean): Promise<void> {
    if (isPrivate) {
      await this.prisma.user.update({ where: { id: viewerId }, data: { isPrivate: true } });
      return;
    }
    const waiting = await this.prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: viewerId }, data: { isPrivate: false } });
      const requests = await tx.followRequest.findMany({
        where: { targetId: viewerId },
        select: { requesterId: true },
        orderBy: { createdAt: 'asc' },
      });
      await tx.followRequest.deleteMany({ where: { targetId: viewerId } });
      const followed = await tx.follow.createManyAndReturn({
        data: requests.map((request) => ({
          followerId: request.requesterId,
          followeeId: viewerId,
        })),
        skipDuplicates: true,
        select: { followerId: true },
      });
      return followed.map((follow) => follow.followerId);
    });
    for (const followerId of waiting) {
      // oxlint-disable-next-line no-await-in-loop -- a row and a push each, in the order they asked
      await this.announceAccepted(followerId, viewerId);
    }
  }

  /**
   * The followers of `userId` whom the viewer follows (R20, "Followed by Bob, Carol and 3 others
   * you follow"): how many, and the newest few. Nothing for one's own profile or across a block.
   * A private account answers it too: it is what tells a stranger whether to ask.
   */
  async knownFollowers(viewerId: string, userId: string): Promise<KnownFollowers> {
    await this.users.assertExists(userId);
    const blocked = await this.visibility.blockedIds(viewerId);
    if (userId === viewerId || blocked.includes(userId)) return { items: [], total: 0 };
    const where = {
      followeeId: userId,
      followerId: { notIn: [...blocked, viewerId] },
      follower: { followers: { some: { followerId: viewerId } } },
    };
    const [total, rows] = await Promise.all([
      this.prisma.follow.count({ where }),
      this.prisma.follow.findMany({
        where,
        select: { follower: { select: userSummarySelect } },
        orderBy: [{ createdAt: 'desc' }, { followerId: 'desc' }],
        take: KNOWN_FOLLOWERS_SHOWN,
      }),
    ]);
    return { items: rows.map((row) => toUserSummary(row.follower, this.assets.base)), total };
  }

  /**
   * Users following `userId`, most recent follow first. A private account shows the list to
   * its followers only (ADR 0025); to everyone else it is empty, as the profile says why.
   * Across a block, or for a suspended member, there is no list either, and nobody the viewer
   * is blocked with nor anybody suspended is in one (ADR 0016; audit 2026-12-18). The counts
   * on the profile keep them, as they do for likes.
   */
  async followers(
    viewerId: string,
    userId: string,
    query: CursorQuery,
  ): Promise<Paginated<UserPublic>> {
    const blocked = await this.listable(viewerId, userId);
    if (!blocked) return NOBODY;
    const cursor = decodeCursor(query.cursor);
    const rows = await this.prisma.follow.findMany({
      where: {
        AND: [
          { followeeId: userId, followerId: { notIn: blocked } },
          cursor ? keysetAfter(cursor, (id) => ({ followerId: { lt: id } })) : {},
        ],
      },
      select: {
        followerId: true,
        createdAt: true,
        follower: { select: userPublicSelect(viewerId) },
      },
      orderBy: [{ createdAt: 'desc' }, { followerId: 'desc' }],
      take: query.limit + 1,
    });
    return paginateBy(
      rows,
      query.limit,
      (row) => ({ createdAt: row.createdAt, id: row.followerId }),
      (row) => toUserPublic(row.follower, this.assets.base, viewerId),
    );
  }

  /** Users that `userId` follows, most recent follow first; closed and narrowed like `followers`. */
  async following(
    viewerId: string,
    userId: string,
    query: CursorQuery,
  ): Promise<Paginated<UserPublic>> {
    const blocked = await this.listable(viewerId, userId);
    if (!blocked) return NOBODY;
    const cursor = decodeCursor(query.cursor);
    const rows = await this.prisma.follow.findMany({
      where: {
        AND: [
          { followerId: userId, followeeId: { notIn: blocked } },
          cursor ? keysetAfter(cursor, (id) => ({ followeeId: { lt: id } })) : {},
        ],
      },
      select: {
        followeeId: true,
        createdAt: true,
        followee: { select: userPublicSelect(viewerId) },
      },
      orderBy: [{ createdAt: 'desc' }, { followeeId: 'desc' }],
      take: query.limit + 1,
    });
    return paginateBy(
      rows,
      query.limit,
      (row) => ({ createdAt: row.createdAt, id: row.followeeId }),
      (row) => toUserPublic(row.followee, this.assets.base, viewerId),
    );
  }

  /**
   * Whether the viewer may see `userId`'s followers and followees: null when not (a block either
   * way, a suspension, a private account they do not follow), otherwise the members to leave out
   * of the list (`VisibilityService.blockedIds`). A 404 for a member who does not exist.
   */
  private async listable(viewerId: string, userId: string): Promise<string[] | null> {
    await this.users.assertExists(userId);
    const blocked = await this.visibility.blockedIds(viewerId);
    if (blocked.includes(userId) || (await this.visibility.isClosedTo(viewerId, userId))) {
      return null;
    }
    return blocked;
  }
}
