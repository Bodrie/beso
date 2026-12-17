import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { CommentCreatedEvent, CommentReactedEvent } from '../events/comment.events.js';
import {
  GameAnsweredEvent,
  GameEndedEvent,
  GameInvitedEvent,
  GameMovedEvent,
} from '../events/game.events.js';
import {
  PollEndedEvent,
  PostLikedEvent,
  PostQuotedEvent,
  PostRepostedEvent,
  PostUnlikedEvent,
  PostUnrepostedEvent,
} from '../events/post.events.js';
import {
  FollowRequestEndedEvent,
  FollowRequestedEvent,
  UserFollowedEvent,
  UserMentionedEvent,
  UserUnfollowedEvent,
} from '../events/user.events.js';
import { GameRoomsService } from '../games/game-rooms.service.js';
import { type NotificationInput, NotificationsService } from './notifications.service.js';

/**
 * Turns domain events into notifications for the person they concern (ADR 0015), the way
 * `ActivitiesListener` turns them into activity rows. Services `emitAsync`, so the row and
 * its push exist before the triggering request returns; a failure here is logged and never
 * fails that request.
 */
@Injectable()
export class NotificationsListener {
  private readonly logger = new Logger(NotificationsListener.name);

  constructor(
    private readonly notifications: NotificationsService,
    private readonly gameRooms: GameRoomsService,
  ) {}

  @OnEvent(PostLikedEvent.EVENT)
  onPostLiked(event: PostLikedEvent): Promise<void> {
    return this.notify({
      userId: event.authorId,
      type: 'POST_LIKED',
      actorId: event.actorId,
      postId: event.postId,
    });
  }

  @OnEvent(PostUnlikedEvent.EVENT)
  onPostUnliked(event: PostUnlikedEvent): Promise<void> {
    return this.retract({ type: 'POST_LIKED', actorId: event.actorId, postId: event.postId });
  }

  @OnEvent(PostRepostedEvent.EVENT)
  onPostReposted(event: PostRepostedEvent): Promise<void> {
    return this.notify({
      userId: event.authorId,
      type: 'POST_REPOSTED',
      actorId: event.actorId,
      postId: event.postId,
    });
  }

  @OnEvent(PostUnrepostedEvent.EVENT)
  onPostUnreposted(event: PostUnrepostedEvent): Promise<void> {
    return this.retract({ type: 'POST_REPOSTED', actorId: event.actorId, postId: event.postId });
  }

  /** The quote is the subject: its page shows the quoter's words above the embedded original. */
  @OnEvent(PostQuotedEvent.EVENT)
  onPostQuoted(event: PostQuotedEvent): Promise<void> {
    return this.notify({
      userId: event.originalAuthorId,
      type: 'POST_QUOTED',
      actorId: event.actorId,
      postId: event.quoteId,
    });
  }

  /** A reply tells the parent's author; the post's author hears of it too unless that is the same person. */
  @OnEvent(CommentCreatedEvent.EVENT)
  async onCommentCreated(event: CommentCreatedEvent): Promise<void> {
    if (event.parentAuthorId !== null) {
      await this.notify({
        userId: event.parentAuthorId,
        type: 'COMMENT_REPLIED',
        actorId: event.authorId,
        postId: event.postId,
        commentId: event.commentId,
      });
      if (event.parentAuthorId === event.postAuthorId) return;
    }
    await this.notify({
      userId: event.postAuthorId,
      type: 'POST_COMMENTED',
      actorId: event.authorId,
      postId: event.postId,
      commentId: event.commentId,
    });
  }

  /** Only a first reaction; switching the emoji tells nobody. */
  @OnEvent(CommentReactedEvent.EVENT)
  async onCommentReacted(event: CommentReactedEvent): Promise<void> {
    if (!event.first) return;
    await this.notify({
      userId: event.commentAuthorId,
      type: 'COMMENT_REACTED',
      actorId: event.actorId,
      postId: event.postId,
      commentId: event.commentId,
    });
  }

  /**
   * A follow that an invite made says so (F1): one notification, not "started following you".
   * A follow the member let through themselves (ADR 0025) tells the follower instead, and the
   * member's "asked to follow you" becomes "started following you" where it stood.
   */
  @OnEvent(UserFollowedEvent.EVENT)
  async onUserFollowed(event: UserFollowedEvent): Promise<void> {
    if (event.accepted) {
      try {
        await this.notifications.requestAccepted(event.followeeId, event.followerId);
      } catch (error) {
        this.logger.error({ err: error, follow: event }, 'Could not settle a follow request');
      }
      await this.notify({
        userId: event.followerId,
        type: 'FOLLOW_ACCEPTED',
        actorId: event.followeeId,
      });
      return;
    }
    await this.notify({
      userId: event.followeeId,
      type: event.viaInvite ? 'INVITE_JOINED' : 'USER_FOLLOWED',
      actorId: event.followerId,
    });
  }

  /** The follow goes, and with it both sides' word of it: "followed you" and "accepted". */
  @OnEvent(UserUnfollowedEvent.EVENT)
  async onUserUnfollowed(event: UserUnfollowedEvent): Promise<void> {
    await this.retract({
      userId: event.followeeId,
      type: 'USER_FOLLOWED',
      actorId: event.followerId,
    });
    await this.retract({
      userId: event.followerId,
      type: 'FOLLOW_ACCEPTED',
      actorId: event.followeeId,
    });
  }

  /** The row is there exactly as long as the request waits (ADR 0025). */
  @OnEvent(FollowRequestedEvent.EVENT)
  onFollowRequested(event: FollowRequestedEvent): Promise<void> {
    return this.notify({
      userId: event.targetId,
      type: 'FOLLOW_REQUESTED',
      actorId: event.requesterId,
    });
  }

  @OnEvent(FollowRequestEndedEvent.EVENT)
  onFollowRequestEnded(event: FollowRequestEndedEvent): Promise<void> {
    return this.retract({
      userId: event.targetId,
      type: 'FOLLOW_REQUESTED',
      actorId: event.requesterId,
    });
  }

  @OnEvent(UserMentionedEvent.EVENT)
  onUserMentioned(event: UserMentionedEvent): Promise<void> {
    return this.notify({
      userId: event.targetUserId,
      type: event.commentId === null ? 'MENTIONED_IN_POST' : 'MENTIONED_IN_COMMENT',
      actorId: event.actorId,
      postId: event.postId,
      commentId: event.commentId,
    });
  }

  /**
   * The results are in (F3): the author hears it without an actor (nobody is told about their
   * own doing), each voter with the author as the actor, so a muted or blocked author stays
   * silent like any other.
   */
  @OnEvent(PollEndedEvent.EVENT)
  async onPollEnded(event: PollEndedEvent): Promise<void> {
    await this.notify({
      userId: event.authorId,
      type: 'POLL_ENDED',
      actorId: null,
      postId: event.postId,
    });
    for (const voterId of event.voterIds) {
      // oxlint-disable-next-line no-await-in-loop -- one row and push at a time is plenty here
      await this.notify({
        userId: voterId,
        type: 'POLL_ENDED',
        actorId: event.authorId,
        postId: event.postId,
      });
    }
  }

  /** Games (ADR 0032). An invitation is told to the invited, and stands while it waits. */
  @OnEvent(GameInvitedEvent.EVENT)
  onGameInvited(event: GameInvitedEvent): Promise<void> {
    return this.notify({
      userId: event.inviteeId,
      type: 'GAME_INVITED',
      actorId: event.inviterId,
      gameId: event.gameId,
    });
  }

  /** Answered or taken back, the invitation is no longer news; a yes is told to who asked. */
  @OnEvent(GameAnsweredEvent.EVENT)
  async onGameAnswered(event: GameAnsweredEvent): Promise<void> {
    await this.retractGame(event.gameId, ['GAME_INVITED']);
    if (!event.accepted) return;
    await this.notify({
      userId: event.inviterId,
      type: 'GAME_ACCEPTED',
      actorId: event.inviteeId,
      gameId: event.gameId,
    });
  }

  /**
   * "Your move", one row per game that is new again with every move. Not said to a player who
   * has the board in front of them: they saw the move arrive.
   */
  @OnEvent(GameMovedEvent.EVENT)
  async onGameMoved(event: GameMovedEvent): Promise<void> {
    if (this.gameRooms.isOpenFor(event.gameId, event.nextId)) return;
    await this.notify({
      userId: event.nextId,
      type: 'GAME_TURN',
      actorId: event.moverId,
      gameId: event.gameId,
    });
  }

  /**
   * Over: nobody is waiting for a move any more, and each player hears of the end from the
   * other, except the one whose doing it was. A game that never counted is told to nobody.
   */
  @OnEvent(GameEndedEvent.EVENT)
  async onGameEnded(event: GameEndedEvent): Promise<void> {
    await this.retractGame(event.gameId, ['GAME_TURN', 'GAME_ACCEPTED']);
    if (!event.finished) return;
    const [first, second] = event.playerIds;
    for (const [userId, actorId] of [
      [first, second],
      [second, first],
    ] as const) {
      if (userId === event.endedById) continue;
      // oxlint-disable-next-line no-await-in-loop -- two rows at most
      await this.notify({ userId, type: 'GAME_ENDED', actorId, gameId: event.gameId });
    }
  }

  private async retractGame(
    gameId: string,
    types: Parameters<NotificationsService['retractGame']>[1],
  ): Promise<void> {
    try {
      await this.notifications.retractGame(gameId, types);
    } catch (error) {
      this.logger.error({ err: error, gameId, types }, 'Could not remove notification');
    }
  }

  private async notify(input: NotificationInput): Promise<void> {
    try {
      await this.notifications.notify(input);
    } catch (error) {
      this.logger.error({ err: error, notification: input }, 'Could not write notification');
    }
  }

  private async retract(where: Parameters<NotificationsService['retract']>[0]): Promise<void> {
    try {
      await this.notifications.retract(where);
    } catch (error) {
      this.logger.error({ err: error, notification: where }, 'Could not remove notification');
    }
  }
}
