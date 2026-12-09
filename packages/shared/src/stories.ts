import * as z from 'zod/mini';
import { tooLong } from './messages.js';
import { paginatedSchema } from './pagination.js';
import { storedImageSchema, storyKeySchema } from './uploads.js';
import { userSummarySchema } from './users.js';

/**
 * Stories (ADR 0026): a picture or a few words on a coloured ground, shown for a day to whoever
 * may read the author's posts. An entry of its own (`@beso/shared/stories`): the web loads it
 * with the story row, the viewer and the composer, never with the first paint.
 */
export const STORY_LIFETIME_HOURS = 24;
export const STORY_TEXT_MAX_LENGTH = 200;
/** How many stories a member can have showing at once. */
export const STORY_MAX_ACTIVE = 20;

/** The frame of a story's picture: 9:16, what a phone held upright shows. */
export const STORY_PICTURE_SIZE = { width: 1080, height: 1920 } as const;

/**
 * The grounds a story without a picture stands on. Names, not colours: the web maps each to a
 * pair of tokens, so both themes and the contrast of the words on them are the stylesheet's.
 */
export const STORY_BACKGROUNDS = ['ocean', 'sunset', 'forest', 'plum', 'slate', 'sand'] as const;
export const storyBackgroundSchema = z.enum(STORY_BACKGROUNDS);
export type StoryBackground = z.infer<typeof storyBackgroundSchema>;

export const storySchema = z.object({
  id: z.uuid(),
  author: userSummarySchema,
  /** The picture, or null for words on a ground. */
  image: z.nullable(storedImageSchema),
  /** The words of a text story, or the line under a picture. */
  text: z.nullable(z.string()),
  /** Only a story without a picture has one. */
  background: z.nullable(storyBackgroundSchema),
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  /** The viewer opened it already; one's own counts as seen. */
  seen: z.boolean(),
  /** How many members opened it: for the author's eyes only, null to everyone else. */
  views: z.nullable(z.int().check(z.nonnegative())),
});
export type Story = z.infer<typeof storySchema>;

/**
 * One member's stories of the day, oldest first, as the row above the feed and a profile show
 * them: `seen` once the viewer opened them all, `canReply` when the member takes messages from
 * the viewer (a reply is a chat message, R23).
 */
export const storyGroupSchema = z.object({
  user: userSummarySchema,
  stories: z.array(storySchema),
  seen: z.boolean(),
  canReply: z.boolean(),
});
export type StoryGroup = z.infer<typeof storyGroupSchema>;

/** `GET /stories/feed`: the viewer's own first, then whoever has something unseen, then the rest. */
export const storyFeedSchema = paginatedSchema(storyGroupSchema);
export type StoryFeed = z.infer<typeof storyFeedSchema>;

/**
 * `POST /stories`: a picture (an own upload of kind `story`), words, or a picture with a line
 * under it. A ground is for words alone and is chosen for them when left out.
 */
export const createStorySchema = z
  .object({
    imageKey: z.optional(storyKeySchema),
    text: z.optional(
      z
        .string()
        .check(
          z.trim(),
          z.maxLength(STORY_TEXT_MAX_LENGTH, tooLong(STORY_TEXT_MAX_LENGTH, 'Your story')),
        ),
    ),
    background: z.optional(storyBackgroundSchema),
  })
  .check(
    z.refine((value) => value.imageKey !== undefined || (value.text ?? '').length > 0, {
      message: 'Add a picture or write something',
      path: ['text'],
    }),
    z.refine((value) => value.imageKey === undefined || value.background === undefined, {
      message: 'A picture needs no background',
      path: ['background'],
    }),
  );
export type CreateStoryInput = z.input<typeof createStorySchema>;
export type CreateStoryData = z.output<typeof createStorySchema>;
