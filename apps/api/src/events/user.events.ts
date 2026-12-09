/** Domain events about members (users, follows, mentions); names are `<entity>.<past tense>`. */
export class UserRegisteredEvent {
  static readonly EVENT = 'user.registered';
  constructor(readonly userId: string) {}
}

/**
 * The member's address was confirmed for the first time, so the account is open (by the mailed
 * link, a password reset, or confirming a corrected address from the waiting room).
 */
export class UserVerifiedEvent {
  static readonly EVENT = 'user.verified';
  constructor(readonly userId: string) {}
}

export class ProfileUpdatedEvent {
  static readonly EVENT = 'profile.updated';
  constructor(
    readonly userId: string,
    readonly changedFields: string[],
  ) {}
}

/** Account preferences changed (`PATCH /users/me/settings`): the keys whose value moved. */
export class UserSettingsChangedEvent {
  static readonly EVENT = 'user.settings_changed';
  constructor(
    readonly userId: string,
    readonly keys: string[],
  ) {}
}

export class UserFollowedEvent {
  static readonly EVENT = 'user.followed';
  constructor(
    readonly followerId: string,
    readonly followeeId: string,
    /** The new member following whoever invited them (F1): told as INVITE_JOINED instead. */
    readonly viaInvite = false,
    /**
     * The follow is a request the followee let through (ADR 0025): by accepting it, or by
     * opening their account again. They are not told about their own doing; the follower is.
     */
    readonly accepted = false,
  ) {}
}

/** `requesterId` asked to follow the private account of `targetId` (ADR 0025). */
export class FollowRequestedEvent {
  static readonly EVENT = 'follow.requested';
  constructor(
    readonly requesterId: string,
    readonly targetId: string,
  ) {}
}

/**
 * A request went without becoming a follow: its sender took it back, the member said no, or a
 * block swept it away. Nobody is told; what the request left behind goes with it.
 */
export class FollowRequestEndedEvent {
  static readonly EVENT = 'follow.request_ended';
  constructor(
    readonly requesterId: string,
    readonly targetId: string,
  ) {}
}

/**
 * A block between two members was set or lifted. No person is told (a block is nobody's
 * business); it exists for what both are shown live, such as who is online.
 */
export class BlockChangedEvent {
  static readonly EVENT = 'block.changed';
  constructor(
    readonly blockerId: string,
    readonly blockedId: string,
  ) {}
}

export class UserUnfollowedEvent {
  static readonly EVENT = 'user.unfollowed';
  constructor(
    readonly followerId: string,
    readonly followeeId: string,
  ) {}
}

/** `actorId` mentioned `targetUserId` in a post (`commentId` null) or a comment; emitted once per new mention. */
export class UserMentionedEvent {
  static readonly EVENT = 'user.mentioned';
  constructor(
    readonly actorId: string,
    readonly targetUserId: string,
    readonly postId: string,
    readonly commentId: string | null,
  ) {}
}

/** A device of the member switched web push on (ADR 0022). */
export class PushSubscribedEvent {
  static readonly EVENT = 'push.subscribed';
  constructor(readonly userId: string) {}
}
