import {
  type Conversation,
  type ConversationList,
  type Message,
  type MessageList,
  conversationListSchema,
  conversationSchema,
  messageListSchema,
  messageSchema,
} from '@beso/shared';
import { api } from './client';
import { type PageOptions, queryString } from './query';

/**
 * Chat requests only the lazy messages screens make (R22): a module of its own, because
 * `conversations.ts` rides on the first paint with the chat provider.
 */

/** The viewer's chats whose title or other members match `q`, newest activity first. */
export const searchConversations = (
  q: string,
  { cursor, signal }: PageOptions = {},
): Promise<ConversationList> =>
  api.get(`/conversations${queryString({ q, cursor })}`, conversationListSchema, { signal });

/** Silences a chat for the viewer alone, or ends that; the answer is the chat as they read it. */
export const setConversationMuted = (id: string, muted: boolean): Promise<Conversation> =>
  muted
    ? api.put(`/conversations/${id}/mute`, undefined, { schema: conversationSchema })
    : api.delete(`/conversations/${id}/mute`, { schema: conversationSchema });

/** Keeps a message in view above the thread, or takes the pin off (R24); the answer is the chat. */
export const pinMessage = (id: string, messageId: string): Promise<Conversation> =>
  api.put(`/conversations/${id}/messages/${messageId}/pin`, undefined, {
    schema: conversationSchema,
  });

export const unpinMessage = (id: string): Promise<Conversation> =>
  api.delete(`/conversations/${id}/pin`, { schema: conversationSchema });

/** One message by its id: the pinned one, when the thread has not loaded that far. */
export const fetchMessage = (
  id: string,
  messageId: string,
  signal?: AbortSignal,
): Promise<Message> =>
  api.get(`/conversations/${id}/messages/${messageId}`, messageSchema, { signal });

/** The messages of one chat whose text contains the words, newest first. */
export const searchMessages = (
  id: string,
  q: string,
  { cursor, signal }: PageOptions = {},
): Promise<MessageList> =>
  api.get(`/conversations/${id}/messages/search${queryString({ q, cursor })}`, messageListSchema, {
    signal,
  });

/**
 * Everything from `cursor` (where the loaded thread ends) back to that message, itself
 * included, in one answer: the page a thread appends to jump to a message it has not loaded.
 */
export const fetchMessagesThrough = (
  id: string,
  messageId: string,
  cursor: string | undefined,
): Promise<MessageList> =>
  api.get(
    `/conversations/${id}/messages${queryString({ cursor, through: messageId })}`,
    messageListSchema,
  );
