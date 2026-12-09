import * as z from 'zod/mini';
import { uuidSchema } from './common.js';
import { tooLong } from './messages.js';
import { cursorQuerySchema, paginatedSchema } from './pagination.js';
import { userSummarySchema } from './users.js';

export const COMMENT_MAX_LENGTH = 500;

// --- reactions --------------------------------------------------------------
/** Mirrors the database enum; one reaction per member and comment. */
export const REACTION_TYPES = ['LIKE', 'LOVE', 'LAUGH', 'WOW', 'SAD'] as const;
export const reactionTypeSchema = z.enum(REACTION_TYPES);
export type ReactionType = z.infer<typeof reactionTypeSchema>;

/** Display data for every reaction, in the order pickers show them. */
export const REACTIONS: ReadonlyArray<{ type: ReactionType; emoji: string; label: string }> = [
  { type: 'LIKE', emoji: '👍', label: 'Like' },
  { type: 'LOVE', emoji: '❤️', label: 'Love' },
  { type: 'LAUGH', emoji: '😂', label: 'Haha' },
  { type: 'WOW', emoji: '😮', label: 'Wow' },
  { type: 'SAD', emoji: '😢', label: 'Sad' },
];

/** Per-type counts (every type present, possibly 0), the total and the viewer's own reaction. */
export const reactionSummarySchema = z.object({
  counts: z.record(reactionTypeSchema, z.int().check(z.nonnegative())),
  total: z.int().check(z.nonnegative()),
  mine: z.nullable(reactionTypeSchema),
});
export type ReactionSummary = z.infer<typeof reactionSummarySchema>;

export const setReactionSchema = z.object({ type: reactionTypeSchema });
export type SetReactionInput = z.infer<typeof setReactionSchema>;

// --- revisions ----------------------------------------------------------------
/** A previous version of a post or comment; `editedAt` is when it was replaced. */
export const revisionSchema = z.object({
  id: z.uuid(),
  content: z.string(),
  editedAt: z.iso.datetime(),
});
export type Revision = z.infer<typeof revisionSchema>;
export const revisionListSchema = paginatedSchema(revisionSchema);
export type RevisionList = z.infer<typeof revisionListSchema>;

// --- comments ------------------------------------------------------------------
/**
 * Replies are comments one level down (C2): `parentId` names the top-level comment they sit
 * under, `replyCount` is how many a top-level comment has (always 0 on a reply). The post's
 * `commentCount` counts both.
 */
export const commentSchema = z.object({
  id: z.uuid(),
  postId: z.uuid(),
  parentId: z.nullable(z.uuid()),
  content: z.string(),
  author: userSummarySchema,
  /** Null until the first edit. */
  editedAt: z.nullable(z.iso.datetime()),
  reactions: reactionSummarySchema,
  /** Members the text mentions (`@username`), resolved when the comment was saved or edited. */
  mentions: z.array(userSummarySchema),
  replyCount: z.int().check(z.nonnegative()),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type Comment = z.infer<typeof commentSchema>;

export const commentListSchema = paginatedSchema(commentSchema);
export type CommentList = z.infer<typeof commentListSchema>;

const commentContentSchema = z
  .string()
  .check(
    z.trim(),
    z.minLength(1, 'Write something first'),
    z.maxLength(COMMENT_MAX_LENGTH, tooLong(COMMENT_MAX_LENGTH, 'Your comment')),
  );

/** `parentId` makes it a reply to that comment (a reply to a reply lands under the same parent). */
export const createCommentSchema = z.object({
  content: commentContentSchema,
  parentId: z.optional(uuidSchema),
});
export type CreateCommentInput = z.input<typeof createCommentSchema>;
export type CreateCommentData = z.output<typeof createCommentSchema>;

export const updateCommentSchema = z.object({ content: commentContentSchema });
export type UpdateCommentInput = z.input<typeof updateCommentSchema>;
export type UpdateCommentData = z.output<typeof updateCommentSchema>;

/** Replies read like a thread: oldest first, no sort options. */
export const repliesQuerySchema = cursorQuerySchema;
export type RepliesQuery = z.output<typeof repliesQuerySchema>;

export const COMMENT_SORTS = ['newest', 'top'] as const;
export const commentSortSchema = z.enum(COMMENT_SORTS);
export type CommentSort = z.infer<typeof commentSortSchema>;

/** `top` = most reactions first (ties: newest first). */
export const commentsQuerySchema = z.extend(cursorQuerySchema, {
  sort: z._default(commentSortSchema, 'newest'),
});
export type CommentsQuery = z.output<typeof commentsQuerySchema>;
