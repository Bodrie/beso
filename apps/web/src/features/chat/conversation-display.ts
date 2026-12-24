import {
  type Conversation,
  type ConversationMember,
  type Message,
  type MessageReaction,
  REPLY_EXCERPT_LENGTH,
  type ReactionSummary,
  type ReactionType,
  type ReplyRef,
  type SystemLine,
  type UserSummary,
} from '@beso/shared';
import { firstName } from '@/lib/names';

export function otherMembers(conversation: Conversation, meId: string): ConversationMember[] {
  return conversation.members.filter((member) => member.user.id !== meId);
}

/**
 * A direct conversation nobody else is in: the viewer's notes to themselves (ADR 0009 amendment
 * 2026-12-22). Every message in it is theirs, so it has no presence, no "Seen", nothing unread
 * and nothing to silence.
 */
export function isOwnNotes(conversation: Conversation, meId: string): boolean {
  return (
    conversation.kind === 'direct' &&
    conversation.members.length > 0 &&
    conversation.members.every((member) => member.user.id === meId)
  );
}

/** What the viewer's own notes say under their name, wherever a chat has a second line. */
export const OWN_NOTES_HINT = 'Notes to yourself';

/**
 * Who a direct conversation is with: the other person, or the viewer in their own notes; null
 * for groups.
 */
export function directPeer(conversation: Conversation, meId: string): UserSummary | null {
  if (conversation.kind !== 'direct') return null;
  const other = otherMembers(conversation, meId)[0];
  if (other) return other.user;
  return isOwnNotes(conversation, meId) ? (conversation.members[0]?.user ?? null) : null;
}

/** The viewer among other people: "Alice Anderson (you)". */
export const ownName = (name: string): string => `${name} (you)`;

/** A group's title, the other person's name, or the viewer's own with "(you)" for their notes. */
export function conversationName(conversation: Conversation, meId: string): string {
  if (conversation.kind === 'group') return conversation.title ?? 'Group';
  const peer = directPeer(conversation, meId);
  if (!peer) return 'Conversation';
  return isOwnNotes(conversation, meId) ? ownName(peer.name) : peer.name;
}

export function memberById(
  conversation: Conversation,
  userId: string,
): ConversationMember | undefined {
  return conversation.members.find((member) => member.user.id === userId);
}

/** "Bob is typing…", "Bob and Carol are typing…", "Bob, Carol and 2 others are typing…". */
export function typingText(names: readonly string[]): string | null {
  const [first, second] = names;
  if (first === undefined) return null;
  if (second === undefined) return `${first} is typing…`;
  if (names.length === 2) return `${first} and ${second} are typing…`;
  const rest = names.length - 2;
  return `${first}, ${second} and ${rest} ${rest === 1 ? 'other' : 'others'} are typing…`;
}

/** The others who have read something I sent at `createdAt` (ISO strings compare as text). */
export function readBy(
  conversation: Conversation,
  meId: string,
  createdAt: string,
): ConversationMember[] {
  return otherMembers(conversation, meId).filter(
    (member) => member.lastReadAt !== null && member.lastReadAt >= createdAt,
  );
}

/** "Seen" in a direct thread; "Seen by Bob", "Seen by everyone" in a group; null when nobody has. */
export function seenText(
  conversation: Conversation,
  meId: string,
  createdAt: string,
): string | null {
  const seen = readBy(conversation, meId, createdAt);
  if (seen.length === 0) return null;
  if (conversation.kind === 'direct') return 'Seen';
  if (seen.length === otherMembers(conversation, meId).length) return 'Seen by everyone';
  const names = seen.map((member) => firstName(member.user.name));
  const [first, second] = names;
  if (second === undefined) return `Seen by ${first}`;
  if (names.length === 2) return `Seen by ${first} and ${second}`;
  return `Seen by ${first}, ${second} and ${names.length - 2} more`;
}

export function isAdmin(conversation: Conversation, userId: string): boolean {
  return conversation.members.some(
    (member) => member.user.id === userId && member.role === 'admin',
  );
}

/** "Alice", "Alice and Bob", "Alice, Bob and 2 others". */
export function listNames(names: readonly string[]): string {
  const [first, second] = names;
  if (first === undefined) return 'someone';
  if (second === undefined) return first;
  if (names.length === 2) return `${first} and ${second}`;
  const rest = names.length - 2;
  return `${first}, ${second} and ${rest} ${rest === 1 ? 'other' : 'others'}`;
}

/**
 * The sentence of a system line: "Alice added Bob", "Bob left", "You removed Carol",
 * "Alice renamed the group to “Trip”", "Alice changed the group picture". People still in the
 * conversation are called by their current name; the others by the name stored with the line.
 */
export function systemLineText(line: SystemLine, conversation: Conversation, meId: string): string {
  const nameOf = (person: { id: string; name: string }, subject: boolean): string => {
    if (person.id === meId) return subject ? 'You' : 'you';
    return memberById(conversation, person.id)?.user.name ?? person.name;
  };
  const actor = nameOf(line.actor, true);
  const people = listNames(line.users.map((person) => nameOf(person, false)));
  switch (line.type) {
    case 'members_added':
      return `${actor} added ${people}`;
    case 'member_left':
      return `${actor} left the group`;
    case 'member_removed':
      return `${actor} removed ${people}`;
    case 'renamed':
      return `${actor} renamed the group to “${line.title ?? ''}”`;
    case 'group_created':
      return `${actor} created the group`;
    case 'admin_added':
      return `${actor} made ${people} an admin`;
    case 'admin_removed':
      return `${actor} removed ${people} as admin`;
    case 'picture_changed':
      return `${actor} changed the group picture`;
    case 'picture_removed':
      return `${actor} removed the group picture`;
    case 'pinned':
      return `${actor} pinned a message`;
    case 'unpinned':
      return `${actor} unpinned a message`;
    default:
      return '';
  }
}

/** What a message reads as in a list row or a notification; never empty. */
export function messagePreview(message: Message, conversation: Conversation, meId: string): string {
  if (message.deletedAt) return 'Message deleted';
  if (message.kind === 'system') {
    return message.system ? systemLineText(message.system, conversation, meId) : '';
  }
  return message.content || attachmentWord(message);
}

/** The thing a message without text carries, for list rows and quotes: "Picture", "3 pictures". */
export function attachmentWord(message: Message): string {
  const pictures = message.images.length;
  if (pictures > 1) return `${pictures} pictures`;
  if (pictures === 1) return 'Picture';
  if (message.voice) return 'Voice message';
  return message.sharedPost ? 'Post' : 'Message';
}

/** ...and as what somebody sent, for alerts and announcements: "a picture", "3 pictures". */
export function attachmentPhrase(message: Message): string {
  const word = attachmentWord(message).toLowerCase();
  return message.images.length > 1 ? word : `a ${word}`;
}

/** Counts per type, the total and my own, from the plain list a message carries. */
export function reactionSummaryOf(
  reactions: readonly MessageReaction[],
  meId: string,
): ReactionSummary {
  const counts: Record<ReactionType, number> = { LIKE: 0, LOVE: 0, LAUGH: 0, WOW: 0, SAD: 0 };
  let mine: ReactionType | null = null;
  for (const reaction of reactions) {
    counts[reaction.type] += 1;
    if (reaction.userId === meId) mine = reaction.type;
  }
  return { counts, total: reactions.length, mine };
}

type QuotedMessage = Extract<ReplyRef, { id: string }>;

/**
 * The words of a reply's quote: the original as the thread has it now (an edit or a deletion
 * shows at once), else as the server read it.
 */
export function replyQuoteText(reply: QuotedMessage, loaded: Message | undefined): string {
  if (loaded) {
    if (loaded.deletedAt) return 'Message deleted';
    return loaded.content.replace(/\s+/g, ' ').trim() || attachmentWord(loaded);
  }
  if (reply.deleted) return 'Message deleted';
  if (reply.excerpt) return reply.excerpt;
  switch (reply.attachment) {
    case 'picture':
      return 'Picture';
    case 'voice':
      return 'Voice message';
    case 'post':
      return 'Post';
    default:
      return 'Message';
  }
}

/** The quote an optimistic reply carries until the server's copy takes its place. */
export function quoteOf(message: Message): QuotedMessage {
  const flat = message.content.replace(/\s+/g, ' ').trim();
  return {
    id: message.id,
    senderId: message.senderId,
    excerpt:
      flat.length > REPLY_EXCERPT_LENGTH ? `${flat.slice(0, REPLY_EXCERPT_LENGTH - 1)}…` : flat,
    attachment:
      message.images.length > 0
        ? 'picture'
        : message.voice
          ? 'voice'
          : message.sharedPost
            ? 'post'
            : null,
    deleted: message.deletedAt !== null,
  };
}
