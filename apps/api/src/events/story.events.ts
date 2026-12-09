/**
 * Domain events about stories (ADR 0026); names are `<entity>.<past tense>`. `recipientIds`:
 * whose rows show the new story, the author and the followers who may open it, for the push
 * that has those rows read again.
 */
export class StoryCreatedEvent {
  static readonly EVENT = 'story.created';
  constructor(
    readonly storyId: string,
    readonly authorId: string,
    readonly recipientIds: readonly string[],
  ) {}
}

/** `viewerId` opened a story of `authorId` for the first time. */
export class StoryViewedEvent {
  static readonly EVENT = 'story.viewed';
  constructor(
    readonly storyId: string,
    readonly viewerId: string,
    readonly authorId: string,
  ) {}
}
