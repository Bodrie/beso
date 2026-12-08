import type { LinkCard } from '@beso/shared';

export class PostCreatedEvent {
  static readonly EVENT = 'post.created';
  constructor(
    readonly postId: string,
    readonly authorId: string,
  ) {}
}

export class PostLikedEvent {
  static readonly EVENT = 'post.liked';
  constructor(
    readonly postId: string,
    readonly actorId: string,
    readonly authorId: string,
  ) {}
}

export class PostUnlikedEvent {
  static readonly EVENT = 'post.unliked';
  constructor(
    readonly postId: string,
    readonly actorId: string,
  ) {}
}

/** A plain repost by `actorId` of `authorId`'s post (ADR 0017); emitted once per repost. */
export class PostRepostedEvent {
  static readonly EVENT = 'post.reposted';
  constructor(
    readonly postId: string,
    readonly actorId: string,
    readonly authorId: string,
  ) {}
}

export class PostUnrepostedEvent {
  static readonly EVENT = 'post.unreposted';
  constructor(
    readonly postId: string,
    readonly actorId: string,
  ) {}
}

/** `actorId` published `quoteId`, a post of their own that embeds `originalId` by `originalAuthorId`. */
export class PostQuotedEvent {
  static readonly EVENT = 'post.quoted';
  constructor(
    readonly quoteId: string,
    readonly originalId: string,
    readonly actorId: string,
    readonly originalAuthorId: string,
  ) {}
}

/** A member saved a post for later (C3a); only the first save of a post emits it. */
export class PostBookmarkedEvent {
  static readonly EVENT = 'post.bookmarked';
  constructor(
    readonly postId: string,
    readonly userId: string,
  ) {}
}

/** The author changed the text of a post (an unchanged text is no edit). */
export class PostEditedEvent {
  static readonly EVENT = 'post.edited';
  constructor(
    readonly postId: string,
    readonly authorId: string,
  ) {}
}

/**
 * The card of a post's first link was read after the post was saved (ADR 0024); the author's
 * open tabs get it, everyone else at their next read.
 */
export class PostLinkResolvedEvent {
  static readonly EVENT = 'post.link_resolved';
  constructor(
    readonly postId: string,
    readonly authorId: string,
    readonly link: LinkCard,
  ) {}
}

/** `voterId` voted in the poll of `authorId`'s post (F3); a vote is final, so never undone. */
export class PollVotedEvent {
  static readonly EVENT = 'poll.voted';
  constructor(
    readonly postId: string,
    readonly voterId: string,
    readonly authorId: string,
  ) {}
}

/** A poll closed and is announced, once (the frequent job stamps `ended_notified_at`). */
export class PollEndedEvent {
  static readonly EVENT = 'poll.ended';
  constructor(
    readonly postId: string,
    readonly authorId: string,
    readonly voterIds: readonly string[],
  ) {}
}
