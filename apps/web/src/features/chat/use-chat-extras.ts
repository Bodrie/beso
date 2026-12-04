import {
  type QueryClient,
  infiniteQueryOptions,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { type Conversation, MESSAGE_SEARCH_MIN_LENGTH, type Message } from '@beso/shared';
import { toast } from 'sonner';
import { isApiClientError } from '@/lib/api/client';
import {
  fetchMessage,
  pinMessage,
  searchConversations,
  searchMessages,
  setConversationMuted,
  unpinMessage,
} from '@/lib/api/chat-extras';
import { NO_CURSOR, mapItems } from '@/lib/infinite';
import { queryKeys } from '@/lib/query-keys';
import type { ConversationPages } from './use-conversations';

/**
 * The chats matching a search (R22). A list of its own, not the live one: pushes keep
 * `queryKeys.conversations.list` current, a search is read when it is asked.
 */
export const conversationSearchQueryOptions = (q: string) =>
  infiniteQueryOptions({
    queryKey: queryKeys.conversations.search(q),
    queryFn: ({ pageParam, signal }) => searchConversations(q, { cursor: pageParam, signal }),
    initialPageParam: NO_CURSOR,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    staleTime: 0,
  });

export function useConversationSearch(q: string) {
  return useInfiniteQuery({ ...conversationSearchQueryOptions(q), enabled: q !== '' });
}

/**
 * The chat as the server just answered it replaces the cached copies: the detail, and the row
 * where it is listed (a direct chat without a message is not, and stays out).
 */
function takeConversation(queryClient: QueryClient, conversation: Conversation): void {
  queryClient.setQueryData(queryKeys.conversations.detail(conversation.id), conversation);
  queryClient.setQueryData<ConversationPages>(
    queryKeys.conversations.list,
    (pages) => pages && mapItems(pages, (row) => (row.id === conversation.id ? conversation : row)),
  );
}

/** Silences a chat for the viewer, or ends that (R22); the answer replaces the cached copies. */
export function useSetMuted() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, muted }: { id: string; muted: boolean }) => setConversationMuted(id, muted),
    onSuccess: (conversation) => {
      takeConversation(queryClient, conversation);
      void queryClient.invalidateQueries({ queryKey: queryKeys.conversations.searches });
      toast.success(
        conversation.muted
          ? 'Chat muted: no sound, bubble or notification from it'
          : 'Chat unmuted',
      );
    },
    onError: () => toast.error('Could not change the mute'),
  });
}

/**
 * Pins a message above the thread, or with `null` takes the pin off (R24). The line that says
 * so arrives like any message; the other members take the chat again on its push.
 */
export function usePin(conversationId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (messageId: string | null) =>
      messageId ? pinMessage(conversationId, messageId) : unpinMessage(conversationId),
    onSuccess: (conversation) => takeConversation(queryClient, conversation),
    onError: (error) =>
      toast.error(isApiClientError(error) ? error.message : 'Could not change the pin'),
  });
}

/**
 * The pinned message (R24): the thread's own copy when it has loaded that far, which pushes
 * keep current, and otherwise the message fetched alone.
 */
export function usePinnedMessage(
  conversationId: string,
  messageId: string | null,
  loaded: Message | undefined,
): Message | undefined {
  const { data } = useQuery({
    queryKey: queryKeys.conversations.message(conversationId, messageId ?? ''),
    queryFn: ({ signal }) => fetchMessage(conversationId, messageId ?? '', signal),
    enabled: messageId !== null && !loaded,
    staleTime: 60 * 1000,
  });
  return messageId === null ? undefined : (loaded ?? data);
}

/** The messages of one chat that contain the words (R24); asked from two letters on. */
export function useMessageSearch(conversationId: string, q: string) {
  return useInfiniteQuery({
    queryKey: queryKeys.conversations.messageSearch(conversationId, q),
    queryFn: ({ pageParam, signal }) =>
      searchMessages(conversationId, q, { cursor: pageParam, signal }),
    initialPageParam: NO_CURSOR,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    enabled: q.length >= MESSAGE_SEARCH_MIN_LENGTH,
    staleTime: 0,
  });
}
