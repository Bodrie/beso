/**
 * Domain events about games (ADR 0032); names are `<entity>.<past tense>`. `GameChangedEvent`
 * is the one the socket listens to: whatever happened, the players and whoever watches read the
 * game again. The others say what happened, for the notifications, the activity and the badges.
 */
export class GameChangedEvent {
  static readonly EVENT = 'game.changed';
  constructor(
    readonly gameId: string,
    readonly playerIds: readonly string[],
  ) {}
}

export class GameInvitedEvent {
  static readonly EVENT = 'game.invited';
  constructor(
    readonly gameId: string,
    readonly inviterId: string,
    readonly inviteeId: string,
  ) {}
}

/** The invitation was answered or taken back: `accepted` says whether a game came of it. */
export class GameAnsweredEvent {
  static readonly EVENT = 'game.answered';
  constructor(
    readonly gameId: string,
    readonly inviterId: string,
    readonly inviteeId: string,
    readonly accepted: boolean,
  ) {}
}

/** A move was made and the game goes on: it is `nextId`'s turn. */
export class GameMovedEvent {
  static readonly EVENT = 'game.moved';
  constructor(
    readonly gameId: string,
    readonly moverId: string,
    readonly nextId: string,
  ) {}
}

/**
 * The game is over. `finished` is false for one that never counted (given up or timed out
 * before both had moved): nobody won, nothing is recorded. `endedById` is the player whose
 * doing it was (the last move, a resignation, taking a draw), null when the clock decided.
 */
export class GameEndedEvent {
  static readonly EVENT = 'game.ended';
  constructor(
    readonly gameId: string,
    readonly playerIds: readonly [string, string],
    readonly finished: boolean,
    readonly winnerId: string | null,
    readonly endedById: string | null,
    readonly watchable: boolean,
  ) {}
}
