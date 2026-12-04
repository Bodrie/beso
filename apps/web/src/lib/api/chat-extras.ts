import {
  type Conversation,
  type ConversationList,
  conversationListSchema,
  conversationSchema,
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
