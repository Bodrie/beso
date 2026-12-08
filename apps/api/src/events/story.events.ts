/** Domain events about stories (ADR 0026); names are `<entity>.<past tense>`. */
export class StoryCreatedEvent {
  static readonly EVENT = 'story.created';
  constructor(
    readonly storyId: string,
    readonly authorId: string,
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
