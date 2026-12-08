import { sendMessageSchema, storyRefSchema } from './conversations.js';
import { reportTargetTypeSchema } from './moderation.js';
import {
  STORY_BACKGROUNDS,
  STORY_TEXT_MAX_LENGTH,
  createStorySchema,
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
