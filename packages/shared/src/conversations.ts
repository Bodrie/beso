import * as z from 'zod/mini';
import { reactionTypeSchema, setReactionSchema } from './comments.js';
import { apiErrorSchema } from './errors.js';
import { uuidSchema } from './common.js';
import { tooLong } from './messages.js';
import type { Activity } from './activities.js';
import type { GameRef, GameWatchAck, GameWatchers } from './games.js';
import type { PostLinkPayload } from './links.js';
import type { Notification } from './notifications.js';
import { cursorQuerySchema, paginatedSchema } from './pagination.js';
import {
  groupPictureKeySchema,
  messageImageKeySchema,
  storedImageSchema,
  voiceKeySchema,
  voicePeaksSchema,
} from './uploads.js';
import { userSummarySchema } from './users.js';

export const MESSAGE_MAX_LENGTH = 2000;
/** Pictures one message can carry (ADR 0009 amendment "several pictures"). */
export const MESSAGE_MAX_IMAGES = 10;
export const GROUP_TITLE_MAX_LENGTH = 60;
/** Members per group, the creator included. */
export const GROUP_MAX_MEMBERS = 50;

export const CONVERSATION_KINDS = ['direct', 'group'] as const;
export const conversationKindSchema = z.enum(CONVERSATION_KINDS);
export type ConversationKind = z.infer<typeof conversationKindSchema>;

/** Group admins rename, remove people and hand the role on; every member adds people and leaves. */
export const CONVERSATION_ROLES = ['admin', 'member'] as const;
export const conversationRoleSchema = z.enum(CONVERSATION_ROLES);
export type ConversationRole = z.infer<typeof conversationRoleSchema>;

export const MESSAGE_KINDS = ['user', 'system'] as const;
export const messageKindSchema = z.enum(MESSAGE_KINDS);
export type MessageKind = z.infer<typeof messageKindSchema>;

/**
 * What a system line is about: who joined, who left or was removed, the new name, who became
 * or stopped being an admin, that the group was created (ADR 0009 amendment 3), that the
 * group's picture changed or was removed (amendment "group pictures").
 */
export const SYSTEM_LINE_TYPES = [
  'members_added',
  'member_left',
  'member_removed',
  'renamed',
  'group_created',
  'admin_added',
  'admin_removed',
  'picture_changed',
  'picture_removed',
  // A message was pinned above the thread, or the pin was taken off (R24).
  'pinned',
  'unpinned',
] as const;
const personRefSchema = z.object({ id: z.uuid(), name: z.string() });
export const systemLineSchema = z.object({
  type: z.enum(SYSTEM_LINE_TYPES),
  /** Who did it, named as at the time (a client prefers the current name of someone still in). */
  actor: personRefSchema,
  /** The people concerned (added or removed); empty for a rename. */
  users: z.array(personRefSchema),
  /** The new title of a rename, null otherwise. */
  title: z.nullable(z.string()),
});
export type SystemLine = z.infer<typeof systemLineSchema>;

/**
 * One member's reaction. Messages carry the plain list, not a per-viewer summary: a push is the
 * same for every member, and each client works out counts and its own reaction from it.
 */
export const messageReactionSchema = z.object({ userId: z.uuid(), type: reactionTypeSchema });
export type MessageReaction = z.infer<typeof messageReactionSchema>;

/**
 * A post sent to the chat (ADR 0009 amendment 4): a reference only, because one push serves every
 * member and who may see the post differs between them. Each client loads it through
 * `GET /posts/:id`, which applies the viewer's blocks; `{ unavailable: true }` once it was deleted.
 */
export const sharedPostRefSchema = z.union([
  z.object({ unavailable: z.literal(true) }),
  z.object({ id: z.uuid() }),
]);
export type SharedPostRef = z.infer<typeof sharedPostRefSchema>;

/**
 * The story a message answers (ADR 0026), as it showed: both members of the direct chat could
 * read it, so the message carries it whole. `{ unavailable: true }` once its day is over or it
 * was taken down; a client holding a copy pushed earlier goes by `expiresAt`.
 */
export const storyRefSchema = z.union([
  z.object({ unavailable: z.literal(true) }),
  z.object({
    id: z.uuid(),
    image: z.nullable(storedImageSchema),
    text: z.nullable(z.string()),
    background: z.nullable(z.string()),
    expiresAt: z.iso.datetime(),
  }),
]);
export type StoryRef = z.infer<typeof storyRefSchema>;

/** How long the quoted start of a replied-to message is. */
export const REPLY_EXCERPT_LENGTH = 140;

/**
 * The message a reply answers, as a quote above the reply: who wrote it and how it began, as
 * of the read. A client that has the original loaded shows the original as it is now (edited,
 * deleted). `{ unavailable: true }` once the original left with its sender's account.
 */
export const replyRefSchema = z.union([
  z.object({ unavailable: z.literal(true) }),
  z.object({
    id: z.uuid(),
    senderId: z.uuid(),
    excerpt: z.string(),
    /** What it carried besides its text. */
    attachment: z.nullable(z.enum(['picture', 'post', 'voice'])),
    deleted: z.boolean(),
  }),
]);
export type ReplyRef = z.infer<typeof replyRefSchema>;

/**
 * A voice message as the bubble plays it (ADR 0009 amendment "voice messages"): the file, how
 * long it is (read from the file by the API) and the waveform the recorder measured.
 */
export const voiceNoteSchema = z.object({
  url: z.string(),
  durationMs: z.int().check(z.positive()),
  peaks: voicePeaksSchema,
});
export type VoiceNote = z.infer<typeof voiceNoteSchema>;

export const messageSchema = z.object({
  id: z.uuid(),
  conversationId: z.uuid(),
  senderId: z.uuid(),
  /** `system` lines are written by the server about membership changes and renames. */
  kind: messageKindSchema,
  /** Empty when the message is pictures, a post or a voice message only, a system line or deleted. */
  content: z.string(),
  /** In the order the sender attached them, at most `MESSAGE_MAX_IMAGES`; empty once deleted. */
  images: z.array(storedImageSchema),
  /** @deprecated The first of `images`, kept for tabs opened before a message took several. */
  image: z.nullable(storedImageSchema),
  /** A voice message; it carries no text, picture or post, and is null once deleted. */
  voice: z.nullable(voiceNoteSchema),
  /** A post sent along; null on most messages, and once the message is deleted. */
  sharedPost: z.nullable(sharedPostRefSchema),
  /** The message this one answers; null when it answers none, and once it is deleted. */
  replyTo: z.nullable(replyRefSchema),
  /** The story this one answers; null on most messages, once deleted, and from an older API. */
  story: z._default(z.nullable(storyRefSchema), null),
  /** @deprecated The first picture's URL, kept for tabs opened before D2 (they parse the old shape). */
  imageUrl: z.nullable(z.url()),
  /** Null until the sender edited the text; the previous texts are its revisions. */
  editedAt: z.nullable(z.iso.datetime()),
  /** Set once the sender deleted it: the row stays (ordering, read marks), its content is gone. */
  deletedAt: z.nullable(z.iso.datetime()),
  /** The subject of a system line; null on a user's message. */
  system: z.nullable(systemLineSchema),
  /** Empty on system lines and deleted messages. */
  reactions: z.array(messageReactionSchema),
  createdAt: z.iso.datetime(),
});
export type Message = z.infer<typeof messageSchema>;

export const messageListSchema = paginatedSchema(messageSchema);
export type MessageList = z.infer<typeof messageListSchema>;

/** The picture keys of a send input, whichever of the two fields carried them. */
export const messageImageKeysOf = (input: {
  imageKeys?: readonly string[];
  imageKey?: string;
}): readonly string[] => input.imageKeys ?? (input.imageKey === undefined ? [] : [input.imageKey]);

/**
 * Text, pictures, a post or any of them together; or a voice message on its own (it may still
 * answer another message); never none.
 */
export const sendMessageSchema = z
  .object({
    content: z._default(
      z
        .string()
        .check(
          z.trim(),
          z.maxLength(MESSAGE_MAX_LENGTH, tooLong(MESSAGE_MAX_LENGTH, 'Your message')),
        ),
      '',
    ),
    /** The sender's own uploads of kind `message`, shown in this order. */
    imageKeys: z.optional(
      z.array(messageImageKeySchema).check(
        z.maxLength(
          MESSAGE_MAX_IMAGES,
          `A message can have at most ${MESSAGE_MAX_IMAGES} pictures`,
        ),
        z.refine((keys) => new Set(keys).size === keys.length, 'Each picture only once'),
      ),
    ),
    /** @deprecated One picture, the way tabs opened before `imageKeys` send it; `imageKeys` wins. */
    imageKey: z.optional(messageImageKeySchema),
    /** A post to send to the chat ("Send" on a post); the sender must be able to see it. */
    postId: z.optional(uuidSchema),
    /** The message this one answers, in the same conversation, not deleted, not a system line. */
    replyToId: z.optional(uuidSchema),
    /**
     * The story this message answers (ADR 0026): one of the other member's, still showing, in
     * the direct chat with them. Such a message is words (or an emoji) and nothing else.
     */
    storyId: z.optional(uuidSchema),
    /** A voice message: an upload made with `POST /uploads/voice`, alone. */
    voiceKey: z.optional(voiceKeySchema),
    /** The waveform the recorder measured; only with `voiceKey`. */
    voicePeaks: z.optional(voicePeaksSchema),
  })
  .check(
    z.refine(
      (value) =>
        value.content.length > 0 ||
        messageImageKeysOf(value).length > 0 ||
        value.postId !== undefined ||
        value.voiceKey !== undefined,
      { message: 'Write something or attach a picture', path: ['content'] },
    ),
    z.refine(
      (value) =>
        value.voiceKey === undefined ||
        (value.content.length === 0 &&
          messageImageKeysOf(value).length === 0 &&
          value.postId === undefined),
      { message: 'A voice message carries nothing else', path: ['voiceKey'] },
    ),
    z.refine((value) => value.voicePeaks === undefined || value.voiceKey !== undefined, {
      message: 'Only a voice message has a waveform',
      path: ['voicePeaks'],
    }),
    z.refine(
      (value) =>
        value.storyId === undefined ||
        (value.content.length > 0 &&
          messageImageKeysOf(value).length === 0 &&
          value.postId === undefined &&
          value.voiceKey === undefined),
      { message: 'An answer to a story is words alone', path: ['storyId'] },
    ),
  );
export type SendMessageInput = z.input<typeof sendMessageSchema>;
export type SendMessageData = z.output<typeof sendMessageSchema>;

/** The sender changes the text (the pictures stay); an unchanged text is a no-op. */
export const editMessageSchema = z.object({
  content: z
    .string()
    .check(
      z.trim(),
      z.minLength(1, 'Write something first'),
      z.maxLength(MESSAGE_MAX_LENGTH, tooLong(MESSAGE_MAX_LENGTH, 'Your message')),
    ),
});
export type EditMessageInput = z.input<typeof editMessageSchema>;
export type EditMessageData = z.output<typeof editMessageSchema>;

/** One reaction per member and message; `PUT` sets or switches it, `DELETE` removes it. */
export const messageReactionInputSchema = setReactionSchema;

export const messagesQuerySchema = cursorQuerySchema;
/** The list is keyset-paginated by activity (`lastMessageAt`, else `createdAt`), newest first. */
export const conversationsQuerySchema = cursorQuerySchema;
/** The longest search of one's chats (`GET /conversations?q=`, R22). */
export const CONVERSATION_SEARCH_MAX_LENGTH = 50;
/** The words looked for inside one chat (`GET /conversations/:id/messages/search`, R24). */
export const MESSAGE_SEARCH_MIN_LENGTH = 2;
export const MESSAGE_SEARCH_MAX_LENGTH = 100;
/** How far back one request reaches when a thread jumps to an old message (`?through=`). */
export const MESSAGES_THROUGH_MAX = 500;

/** Read state lives on the membership: everything up to `lastReadAt` has been seen. */
export const conversationMemberSchema = z.object({
  user: userSummarySchema,
  role: conversationRoleSchema,
  joinedAt: z.iso.datetime(),
  lastReadAt: z.nullable(z.iso.datetime()),
});
export type ConversationMember = z.infer<typeof conversationMemberSchema>;

/**
 * A direct conversation is the one thread between two people (no title); a group has a
 * title, maybe a picture, and any number of members. `members` always includes the viewer.
 */
export const conversationSchema = z.object({
  id: z.uuid(),
  kind: conversationKindSchema,
  title: z.nullable(z.string()),
  /** A group's picture, set by its admins (an upload of kind `group`); null for a direct thread. */
  pictureUrl: z.nullable(z.string()),
  createdById: z.nullable(z.uuid()),
  createdAt: z.iso.datetime(),
  lastMessageAt: z.nullable(z.iso.datetime()),
  members: z.array(conversationMemberSchema),
  lastMessage: z.nullable(messageSchema),
  unreadCount: z.int().check(z.nonnegative()),
  /** The viewer silenced this chat (R22); nobody else's answer says so. */
  muted: z.boolean(),
  /** The one message kept in view above the thread (R24): any member's in a direct chat, an admin's in a group. */
  pinnedMessageId: z.nullable(z.uuid()),
});
export type Conversation = z.infer<typeof conversationSchema>;

export const conversationListSchema = paginatedSchema(conversationSchema);
export type ConversationList = z.infer<typeof conversationListSchema>;

const memberIdsSchema = z
  .array(uuidSchema)
  .check(
    z.minLength(1, 'Pick at least one person'),
    z.maxLength(GROUP_MAX_MEMBERS - 1, `A group can have at most ${GROUP_MAX_MEMBERS} members`),
  );

const groupTitleSchema = z
  .string()
  .check(
    z.trim(),
    z.minLength(1, 'Give the group a name'),
    z.maxLength(GROUP_TITLE_MAX_LENGTH, tooLong(GROUP_TITLE_MAX_LENGTH, 'The group name')),
  );

export const createGroupSchema = z.object({
  title: groupTitleSchema,
  /** The other members; the creator is added by the server (as its admin). */
  memberIds: memberIdsSchema,
});
export type CreateGroupInput = z.input<typeof createGroupSchema>;

export const addMembersSchema = z.object({ userIds: memberIdsSchema });
export type AddMembersInput = z.input<typeof addMembersSchema>;

/** Admins only. */
export const renameGroupSchema = z.object({ title: groupTitleSchema });
export type RenameGroupInput = z.input<typeof renameGroupSchema>;

/** Admins only: the group's picture, an upload made with `?kind=group`. */
export const setGroupPictureSchema = z.object({ pictureKey: groupPictureKeySchema });
export type SetGroupPictureInput = z.infer<typeof setGroupPictureSchema>;

/** Admins only; demoting the last admin is refused. */
export const setMemberRoleSchema = z.object({ role: conversationRoleSchema });
export type SetMemberRoleInput = z.infer<typeof setMemberRoleSchema>;

export const markReadResultSchema = z.object({ readAt: z.iso.datetime() });
export type MarkReadResult = z.infer<typeof markReadResultSchema>;

// --- socket.io contract ---------------------------------------------------

export const SOCKET_EVENTS = {
  /** server → client: the full list of online users (deduplicated per user). */
  presenceUpdate: 'presence:update',
  /** client → server with ack: SendMessagePayload → MessageAck. */
  messageSend: 'message:send',
  /** server → client (every member): a persisted Message (a system line included). */
  messageNew: 'message:new',
  /** server → client (every member): the Message as it is now, `deletedAt` set and content gone. */
  messageDeleted: 'message:deleted',
  /** server → client (every member): the Message as it is now after an edit or a reaction. */
  messageUpdated: 'message:updated',
  /** client → server with ack: MarkReadPayload → MarkReadAck. */
  messageRead: 'message:read',
  /** server → client (the other members): ConversationReadPayload – `userId` caught up. */
  conversationRead: 'conversation:read',
  /** server → client (every member): the conversation was created or its members changed; fetch it. */
  conversationUpdate: 'conversation:update',
  /** server → client (the member who left): forget this conversation. */
  conversationRemoved: 'conversation:removed',
  /** client → server, no ack: the sender started or stopped typing in `conversationId`. */
  typing: 'typing',
  /** server → client (the other members): TypingUpdate. */
  typingUpdate: 'typing:update',
  /** server → client (the recipient): a Notification that was just written (ADR 0015). */
  notificationNew: 'notification:new',
  /**
   * server → client (the actor's followers who may see it): an Activity that was just recorded
   * (C7). Undone likes and follows push nothing; they are gone at the next fetch.
   */
  activityNew: 'activity:new',
  /**
   * server → client (the author): PostLinkPayload, the card of a post's first link, read after
   * the post was saved (ADR 0024).
   */
  postLink: 'post:link',
  /**
   * server → client (the author and the followers who may open it): StoryNewPayload, a story
   * was just shared (ADR 0026); the rows that show that member's stories are read again.
   */
  storyNew: 'story:new',
  /** server → client: an ApiError raised by a handler outside the ack flow. */
  exception: 'exception',
} as const;

/** `story:new`: whose story it is. The story itself is read with the row, as that viewer sees it. */
export const storyNewPayloadSchema = z.object({ userId: z.uuid() });
export type StoryNewPayload = z.infer<typeof storyNewPayloadSchema>;

export const presenceUpdateSchema = z.array(userSummarySchema);
export type PresenceUpdate = z.infer<typeof presenceUpdateSchema>;

export const sendMessagePayloadSchema = z.extend(sendMessageSchema, { conversationId: uuidSchema });
export type SendMessagePayload = z.input<typeof sendMessagePayloadSchema>;

export const markReadPayloadSchema = z.object({ conversationId: uuidSchema });
export type MarkReadPayload = z.infer<typeof markReadPayloadSchema>;

export const messageAckSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), message: messageSchema }),
  z.object({ ok: z.literal(false), error: apiErrorSchema }),
]);
export type MessageAck = z.infer<typeof messageAckSchema>;

export const markReadAckSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), readAt: z.iso.datetime() }),
  z.object({ ok: z.literal(false), error: apiErrorSchema }),
]);
export type MarkReadAck = z.infer<typeof markReadAckSchema>;

export const typingPayloadSchema = z.object({ conversationId: uuidSchema, typing: z.boolean() });
export type TypingPayload = z.infer<typeof typingPayloadSchema>;

/** Ephemeral: never stored, so a client treats a stale `typing: true` as over after a few seconds. */
export const typingUpdateSchema = z.object({
  conversationId: z.uuid(),
  userId: z.uuid(),
  typing: z.boolean(),
});
export type TypingUpdate = z.infer<typeof typingUpdateSchema>;

export const conversationReadPayloadSchema = z.object({
  conversationId: z.uuid(),
  userId: z.uuid(),
  readAt: z.iso.datetime(),
});
export type ConversationReadPayload = z.infer<typeof conversationReadPayloadSchema>;

export const conversationRefSchema = z.object({ conversationId: z.uuid() });
export type ConversationRef = z.infer<typeof conversationRefSchema>;

/** Typed event maps for socket.io on both ends. */
export type ServerToClientEvents = {
  [SOCKET_EVENTS.presenceUpdate]: (users: PresenceUpdate) => void;
  [SOCKET_EVENTS.messageNew]: (message: Message) => void;
  [SOCKET_EVENTS.messageDeleted]: (message: Message) => void;
  [SOCKET_EVENTS.messageUpdated]: (message: Message) => void;
  [SOCKET_EVENTS.conversationRead]: (payload: ConversationReadPayload) => void;
  [SOCKET_EVENTS.conversationUpdate]: (payload: ConversationRef) => void;
  [SOCKET_EVENTS.conversationRemoved]: (payload: ConversationRef) => void;
  [SOCKET_EVENTS.typingUpdate]: (payload: TypingUpdate) => void;
  [SOCKET_EVENTS.notificationNew]: (notification: Notification) => void;
  [SOCKET_EVENTS.activityNew]: (activity: Activity) => void;
  [SOCKET_EVENTS.postLink]: (payload: PostLinkPayload) => void;
  [SOCKET_EVENTS.storyNew]: (payload: StoryNewPayload) => void;
  // Games (ADR 0032): the names and the shapes are `@beso/shared/games`' (`GAME_SOCKET_EVENTS`),
  // typed here by their literals so the socket's type knows them at no cost to the first paint.
  'game:update': (payload: GameRef) => void;
  'game:watchers': (payload: GameWatchers) => void;
  [SOCKET_EVENTS.exception]: (error: z.infer<typeof apiErrorSchema>) => void;
};

export type ClientToServerEvents = {
  [SOCKET_EVENTS.messageSend]: (
    payload: SendMessagePayload,
    ack: (result: MessageAck) => void,
  ) => void;
  [SOCKET_EVENTS.messageRead]: (
    payload: MarkReadPayload,
    ack: (result: MarkReadAck) => void,
  ) => void;
  [SOCKET_EVENTS.typing]: (payload: TypingPayload) => void;
  'game:watch': (payload: GameRef, ack: (result: GameWatchAck) => void) => void;
  'game:unwatch': (payload: GameRef) => void;
};
