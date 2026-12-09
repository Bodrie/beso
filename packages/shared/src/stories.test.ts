import { sendMessageSchema, storyRefSchema } from './conversations.js';
import { reportTargetTypeSchema } from './moderation.js';
import {
  STORY_BACKGROUNDS,
  STORY_TEXT_MAX_LENGTH,
  type StoryGroup,
  createStorySchema,
  inRowOrder,
  storyFeedSchema,
} from './stories.js';
import { IMAGE_UPLOAD_KINDS, storyKeySchema, uploadKeySchema } from './uploads.js';

const KEY = 'story/01a13ed6-d3ec-71cb-b39f-fbc256a293b1.webp';
const STORY = '01a13ed6-d3ec-71cb-b39f-fbc256a293b2';

describe('createStorySchema', () => {
  it('takes a picture, words, or a picture with a line under it', () => {
    expect(createStorySchema.parse({ imageKey: KEY })).toEqual({ imageKey: KEY });
    expect(createStorySchema.parse({ text: '  Hello  ', background: 'plum' })).toEqual({
      text: 'Hello',
      background: 'plum',
    });
    expect(createStorySchema.safeParse({ imageKey: KEY, text: 'By the sea' }).success).toBe(true);
  });

  it('refuses nothing at all, a ground under a picture, an unknown ground and too many words', () => {
    const empty = createStorySchema.safeParse({ text: '   ' });
    expect(empty.error?.issues[0]).toMatchObject({
      path: ['text'],
      message: 'Add a picture or write something',
    });
    expect(createStorySchema.safeParse({}).success).toBe(false);
    expect(createStorySchema.safeParse({ imageKey: KEY, background: 'ocean' }).success).toBe(false);
    expect(createStorySchema.safeParse({ text: 'Hi', background: 'neon' }).success).toBe(false);
    const long = createStorySchema.safeParse({ text: 'x'.repeat(STORY_TEXT_MAX_LENGTH + 1) });
    expect(long.error?.issues[0]?.message).toBe('Your story is too long (maximum 200 characters)');
    // A post's picture is not a story's.
    expect(createStorySchema.safeParse({ imageKey: KEY.replace('story/', 'post/') }).success).toBe(
      false,
    );
  });
});

/** A member's id, by number. */
const member = (n: number) => `01a13ed6-d3ec-71cb-b39f-fbc256a2930${n}`;

/** A member's stories of the day: when each was shared (the hour) and whether it was opened. */
const group = (n: number, stories: [hour: number, seen: boolean][]): StoryGroup => {
  const user = { id: member(n), username: `user${n}`, name: `User ${n}`, avatarUrl: null };
  return {
    user: { ...user, ring: null },
    stories: stories.map(([hour, seen], index) => ({
      id: `01a13ed6-d3ec-71cb-b39f-fbc256a29${n}${index}0`,
      author: { ...user, ring: null },
      image: null,
      text: 'Hello',
      background: 'ocean',
      createdAt: `2026-12-09T${String(hour).padStart(2, '0')}:00:00.000Z`,
      expiresAt: `2026-12-10T${String(hour).padStart(2, '0')}:00:00.000Z`,
      seen,
      views: null,
    })),
    seen: stories.every(([, seen]) => seen),
    canReply: true,
  };
};
const order = (groups: StoryGroup[], viewer = member(1)) =>
  inRowOrder(groups, viewer).map((item) => item.user.id);

describe('inRowOrder', () => {
  it('puts the viewer first, then whoever has something unopened, then the seen', () => {
    const mine = group(1, [[1, true]]);
    const seen = group(2, [[9, true]]);
    const unopened = group(3, [[2, false]]);
    expect(order([seen, unopened, mine])).toEqual([member(1), member(3), member(2)]);
    // Among their kind, whoever shared last comes first.
    const newer = group(4, [[5, false]]);
    const older = group(5, [[8, true]]);
    expect(order([seen, older, unopened, newer, mine])).toEqual(
      [1, 4, 3, 2, 5].map((n) => member(n)),
    );
  });

  it('keeps a member in front while one of their stories is unopened, however many were seen', () => {
    const half = group(2, [
      [1, true],
      [2, true],
      [3, false],
    ]);
    const fresh = group(3, [[2, false]]);
    const done = group(4, [[9, true]]);
    // The newest story decides among the unopened: the half-watched member shared last.
    expect(order([done, fresh, half])).toEqual([member(2), member(3), member(4)]);
  });

  it('leaves what it was given as it was', () => {
    const given = [group(2, [[1, true]]), group(3, [[2, false]])];
    const before = given.map((item) => item.user.id);
    inRowOrder(given, member(1));
    expect(given.map((item) => item.user.id)).toEqual(before);
  });
});

describe('what stories add to the shared shapes', () => {
  it('has an upload kind of its own', () => {
    expect(IMAGE_UPLOAD_KINDS).toContain('story');
    expect(uploadKeySchema.safeParse(KEY).success).toBe(true);
    expect(storyKeySchema.safeParse(KEY.replace('story/', 'avatar/')).success).toBe(false);
    expect(reportTargetTypeSchema.safeParse('story').success).toBe(true);
    expect(new Set(STORY_BACKGROUNDS).size).toBe(STORY_BACKGROUNDS.length);
  });

  it('answers a story with words alone', () => {
    expect(sendMessageSchema.safeParse({ content: 'Lovely', storyId: STORY }).success).toBe(true);
    const bare = sendMessageSchema.safeParse({ storyId: STORY });
    expect(bare.success).toBe(false);
    const withPost = sendMessageSchema.safeParse({
      content: 'Look',
      storyId: STORY,
      postId: STORY,
    });
    expect(withPost.error?.issues[0]).toMatchObject({
      path: ['storyId'],
      message: 'An answer to a story is words alone',
    });
  });

  it('cites a story whole, or as the frame it leaves', () => {
    const cited = {
      id: STORY,
      image: null,
      text: 'Hello',
      background: 'ocean',
      expiresAt: '2026-12-09T10:00:00.000Z',
    };
    expect(storyRefSchema.parse(cited)).toEqual(cited);
    expect(storyRefSchema.parse({ unavailable: true })).toEqual({ unavailable: true });
    expect(storyFeedSchema.parse({ items: [], nextCursor: null }).items).toEqual([]);
  });
});
