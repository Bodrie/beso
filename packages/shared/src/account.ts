import * as z from 'zod/mini';
import { currentPasswordSchema } from './auth.js';
import { reactionTypeSchema } from './comments.js';
import { UPLOAD_KINDS } from './uploads.js';
import { userPrivateSchema } from './users.js';

/** `DELETE /users/me`: the password confirms it is the owner asking. */
export const deleteAccountSchema = z.object({
  password: currentPasswordSchema(),
});
export type DeleteAccountInput = z.input<typeof deleteAccountSchema>;
export type DeleteAccountData = z.output<typeof deleteAccountSchema>;

const revisionEntrySchema = z.object({ content: z.string(), editedAt: z.iso.datetime() });
const followEntrySchema = z.object({
  userId: z.uuid(),
  username: z.string(),
  since: z.iso.datetime(),
});

/**
 * `GET /users/me/export`: everything the account holds, as JSON. Pictures are referenced by
 * URL (they are public files); other people's content is not included, only the member's
 * own words and actions.
 */
export const accountExportSchema = z.object({
  exportedAt: z.iso.datetime(),
  user: userPrivateSchema,
  posts: z.array(
    z.object({
      id: z.uuid(),
      content: z.string(),
      imageUrls: z.array(z.string()),
      hashtags: z.array(z.string()),
      /** The badge the post shared, if any (ADR 0021, "Rewards"). */
      achievementKey: z.nullable(z.string()),
      /** The poll the post asked (F3) with the options' totals. */
      poll: z.nullable(
        z.object({
          closesAt: z.iso.datetime(),
          options: z.array(z.object({ text: z.string(), votes: z.int().check(z.nonnegative()) })),
        }),
      ),
      createdAt: z.iso.datetime(),
      editedAt: z.nullable(z.iso.datetime()),
      revisions: z.array(revisionEntrySchema),
    }),
  ),
  comments: z.array(
    z.object({
      id: z.uuid(),
      postId: z.uuid(),
      parentId: z.nullable(z.uuid()),
      content: z.string(),
      createdAt: z.iso.datetime(),
      editedAt: z.nullable(z.iso.datetime()),
      revisions: z.array(revisionEntrySchema),
    }),
  ),
  likes: z.array(z.object({ postId: z.uuid(), createdAt: z.iso.datetime() })),
  bookmarks: z.array(z.object({ postId: z.uuid(), createdAt: z.iso.datetime() })),
  /** Plain reposts; quotes are among `posts`. */
  reposts: z.array(z.object({ postId: z.uuid(), createdAt: z.iso.datetime() })),
  reactions: z.array(
    z.object({ commentId: z.uuid(), type: reactionTypeSchema, createdAt: z.iso.datetime() }),
  ),
  /** The member's votes in others' polls (F3): which post, which option. */
  pollVotes: z.array(
    z.object({ postId: z.uuid(), option: z.string(), createdAt: z.iso.datetime() }),
  ),
  following: z.array(followEntrySchema),
  followers: z.array(followEntrySchema),
  /**
   * Requests to follow a private account that still wait (ADR 0025): the ones the member sent,
   * and the ones they have not answered. `since` is when the request was made.
   */
  followRequests: z.object({
    sent: z.array(followEntrySchema),
    received: z.array(followEntrySchema),
  }),
  /**
   * The member's stories (ADR 0026): what one shows while its day lasts; afterwards only that
   * there was one and when, which is all that is kept. And the stories of others they opened,
   * for as long as those show.
   */
  stories: z.array(
    z.object({
      id: z.uuid(),
      text: z.nullable(z.string()),
      imageUrl: z.nullable(z.string()),
      createdAt: z.iso.datetime(),
      expiresAt: z.iso.datetime(),
    }),
  ),
  storyViews: z.array(z.object({ storyId: z.uuid(), viewedAt: z.iso.datetime() })),
  /**
   * The games the member played or was invited to (ADR 0032): against whom, in which seat (0
   * moves first), how it stands or ended, and the record in the game's own notation.
   */
  games: z.array(
    z.object({
      id: z.uuid(),
      type: z.string(),
      status: z.string(),
      opponent: z.string(),
      seat: z.int(),
      outcome: z.nullable(z.enum(['won', 'lost', 'drawn'])),
      endReason: z.nullable(z.string()),
      moves: z.array(z.string()),
      createdAt: z.iso.datetime(),
      finishedAt: z.nullable(z.iso.datetime()),
    }),
  ),
  /**
   * The member's passkeys (ADR 0027) as Settings lists them. The keys themselves are not in
   * here: the private half never left the member's device, and the public half is of no use
   * to anyone else.
   */
  passkeys: z.array(
    z.object({
      name: z.string(),
      createdAt: z.iso.datetime(),
      lastUsedAt: z.nullable(z.iso.datetime()),
    }),
  ),
  /**
   * The Google account connected for signing in (ADR 0028): the address Google gave when it
   * was connected, and when that was. Null without one.
   */
  google: z.nullable(z.object({ email: z.string(), connectedAt: z.iso.datetime() })),
  /** The member's invite link code (if one was ever made) and whose invite they joined with. */
  invite: z.object({
    code: z.nullable(z.string()),
    invitedBy: z.nullable(z.object({ userId: z.uuid(), username: z.string() })),
  }),
  /** Earned badges (F2), oldest first. */
  achievements: z.array(
    z.object({ key: z.string(), title: z.string(), earnedAt: z.iso.datetime() }),
  ),
  messages: z.array(
    z.object({
      id: z.uuid(),
      conversationId: z.uuid(),
      conversationTitle: z.nullable(z.string()),
      content: z.string(),
      imageUrls: z.array(z.string()),
      /** The file of a voice message (ADR 0009 amendment "voice messages"). */
      voiceUrl: z.nullable(z.string()),
      /** A post sent along (ADR 0009 amendment 4); null once that post is gone. */
      sharedPostId: z.nullable(z.uuid()),
      /** The message it answered, if any (null as well once that one is erased). */
      replyToId: z.nullable(z.uuid()),
      createdAt: z.iso.datetime(),
      editedAt: z.nullable(z.iso.datetime()),
      revisions: z.array(revisionEntrySchema),
    }),
  ),
  messageReactions: z.array(
    z.object({ messageId: z.uuid(), type: reactionTypeSchema, createdAt: z.iso.datetime() }),
  ),
  uploads: z.array(
    z.object({
      key: z.string(),
      kind: z.enum(UPLOAD_KINDS),
      url: z.string(),
      createdAt: z.iso.datetime(),
    }),
  ),
});
export type AccountExport = z.infer<typeof accountExportSchema>;
