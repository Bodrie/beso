import {
  type Conversation,
  type Message,
  REPLY_EXCERPT_LENGTH,
  type SystemLine,
  systemLineSchema,
} from '@beso/shared';
import type { Prisma } from '../generated/prisma/client.js';
import { storedImageSelect, toStoredImage } from '../uploads/uploads.mapper.js';
import { switchedOff, toUserSummary, userSummarySelect } from '../users/users.mapper.js';

export const messageSelect = {
  id: true,
  conversationId: true,
  senderId: true,
  kind: true,
  content: true,
  // In the sender's order, each with its size (the chat's `post_images`).
  images: { select: { upload: { select: storedImageSelect } }, orderBy: { position: 'asc' } },
  voiceKey: true,
  voice: { select: { key: true, durationMs: true } },
  voicePeaks: true,
  sharedPostId: true,
  sharesPost: true,
  isReply: true,
  citesStory: true,
  // The story as it is now (ADR 0026): on show, over, or taken down.
  story: {
    select: {
      id: true,
      text: true,
      background: true,
      expiresAt: true,
      clearedAt: true,
      image: { select: storedImageSelect },
    },
  },
  // The original as it is now: a reply read after an edit or a deletion quotes that.
  replyTo: {
    select: {
      id: true,
      senderId: true,
      content: true,
      voiceKey: true,
      sharesPost: true,
      deletedAt: true,
      _count: { select: { images: true } },
    },
  },
  editedAt: true,
  deletedAt: true,
  systemMeta: true,
  reactions: { select: { userId: true, type: true }, orderBy: { createdAt: 'asc' } },
  createdAt: true,
} satisfies Prisma.MessageSelect;

export type MessageRow = Prisma.MessageGetPayload<{ select: typeof messageSelect }>;

function quoted(content: string): string {
  const flat = content.replace(/\s+/g, ' ').trim();
  return flat.length > REPLY_EXCERPT_LENGTH ? `${flat.slice(0, REPLY_EXCERPT_LENGTH - 1)}…` : flat;
}

function replyOf(row: MessageRow): Message['replyTo'] {
  const original = row.replyTo;
  if (!original) return row.isReply ? { unavailable: true } : null;
  return {
    id: original.id,
    senderId: original.senderId,
    excerpt: quoted(original.content),
    attachment:
      original._count.images > 0
        ? 'picture'
        : original.voiceKey
          ? 'voice'
          : original.sharesPost
            ? 'post'
            : null,
    deleted: original.deletedAt !== null,
  };
}

/**
 * The story a message answers: as it shows while its day lasts, the frame once the day is over
 * (whether or not the job cleared it yet) or the story was taken down.
 */
function storyOf(row: MessageRow, assetsBase: string, now: Date): Message['story'] {
  const story = row.story;
  if (!story || story.clearedAt !== null || story.expiresAt <= now) {
    return row.citesStory ? { unavailable: true } : null;
  }
  return {
    id: story.id,
    image: story.image ? toStoredImage(story.image, assetsBase) : null,
    text: story.text,
    background: story.background,
    expiresAt: story.expiresAt.toISOString(),
  };
}

/** A system line whose stored subject no longer parses is shown as nothing rather than crashing a thread. */
function systemLineOf(row: MessageRow): SystemLine | null {
  if (row.kind !== 'system') return null;
  const parsed = systemLineSchema.safeParse(row.systemMeta);
  return parsed.success ? parsed.data : null;
}

/** The storage keys of a message's pictures, in order: what a deletion discards. */
export const imageKeysOf = (row: MessageRow): string[] =>
  row.images.map((image) => image.upload.key);

export function toMessage(row: MessageRow, assetsBase: string, now = new Date()): Message {
  const images = row.images.map((image) => toStoredImage(image.upload, assetsBase));
  return {
    id: row.id,
    conversationId: row.conversationId,
    senderId: row.senderId,
    kind: row.kind,
    content: row.content,
    images,
    // The first picture twice more, for tabs opened before a message took several.
    image: images[0] ?? null,
    imageUrl: images[0]?.url ?? null,
    voice: row.voice
      ? {
          url: `${assetsBase}/${row.voice.key}`,
          durationMs: row.voice.durationMs ?? 1,
          peaks: row.voicePeaks,
        }
      : null,
    sharedPost: row.sharedPostId
      ? { id: row.sharedPostId }
      : row.sharesPost
        ? { unavailable: true }
        : null,
    replyTo: replyOf(row),
    story: storyOf(row, assetsBase, now),
    editedAt: row.editedAt ? row.editedAt.toISOString() : null,
    deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
    system: systemLineOf(row),
    reactions: row.reactions.map((reaction) => ({ userId: reaction.userId, type: reaction.type })),
    createdAt: row.createdAt.toISOString(),
  };
}

/** A conversation with its members and newest message; the unread count is added per viewer. */
export const conversationSelect = {
  id: true,
  kind: true,
  title: true,
  pictureKey: true,
  createdById: true,
  createdAt: true,
  lastMessageAt: true,
  pinnedMessageId: true,
  members: {
    select: {
      role: true,
      joinedAt: true,
      lastReadAt: true,
      muted: true,
      // The settings say whether a member shows "Seen" (R23); they never leave the mapper.
      user: { select: { ...userSummarySelect, settings: true } },
    },
    orderBy: [{ joinedAt: 'asc' }, { userId: 'asc' }],
  },
  messages: {
    select: messageSelect,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 1,
  },
} satisfies Prisma.ConversationSelect;

export type ConversationRow = Prisma.ConversationGetPayload<{ select: typeof conversationSelect }>;

export const memberIdsOf = (row: ConversationRow): string[] =>
  row.members.map((member) => member.user.id);

type MemberRow = ConversationRow['members'][number];
const showsSeen = (member: MemberRow): boolean => !switchedOff(member.user.settings, 'showSeen');

/**
 * Who may be shown `readerId`'s read mark (R23): the reader always (their other tabs), and,
 * unless the reader hides "Seen", the members who show theirs. It is mutual: whoever hides
 * their own mark is not shown the others'.
 */
export function seenAudience(row: ConversationRow, readerId: string): string[] {
  const readerShows = row.members.some(
    (member) => member.user.id === readerId && showsSeen(member),
  );
  return row.members
    .filter((member) => member.user.id === readerId || (readerShows && showsSeen(member)))
    .map((member) => member.user.id);
}

export const isAdminOf = (row: ConversationRow, userId: string): boolean =>
  row.members.some((member) => member.user.id === userId && member.role === 'admin');

/** As `viewerId` reads it: the unread count and the mute are theirs, the rest is everyone's. */
export function toConversation(
  row: ConversationRow,
  viewerId: string,
  unreadCount: number,
  assetsBase: string,
): Conversation {
  const latest = row.messages[0];
  // Besides their own, the viewer reads a mark only when both they and its owner show "Seen"
  // (R23): the rule of `seenAudience`, from the other end.
  const viewerShows = row.members.some(
    (member) => member.user.id === viewerId && showsSeen(member),
  );
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    pictureUrl: row.pictureKey ? `${assetsBase}/${row.pictureKey}` : null,
    createdById: row.createdById,
    createdAt: row.createdAt.toISOString(),
    lastMessageAt: row.lastMessageAt ? row.lastMessageAt.toISOString() : null,
    members: row.members.map((member) => ({
      user: toUserSummary(member.user, assetsBase),
      role: member.role,
      joinedAt: member.joinedAt.toISOString(),
      lastReadAt:
        member.lastReadAt && (member.user.id === viewerId || (viewerShows && showsSeen(member)))
          ? member.lastReadAt.toISOString()
          : null,
    })),
    lastMessage: latest ? toMessage(latest, assetsBase) : null,
    unreadCount,
    muted: row.members.some((member) => member.user.id === viewerId && member.muted),
    pinnedMessageId: row.pinnedMessageId,
  };
}

/**
 * The unique key of the direct conversation between two people, whichever order they come in;
 * a member's notes to themselves have their id twice.
 */
export const directKeyOf = (a: string, b: string): string => [a, b].toSorted().join(':');
