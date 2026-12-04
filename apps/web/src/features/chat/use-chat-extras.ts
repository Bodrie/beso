import {
  infiniteQueryOptions,
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query';
import { toast } from 'sonner';
import { searchConversations, setConversationMuted } from '@/lib/api/chat-extras';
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

/** Silences a chat for the viewer, or ends that (R22); the answer replaces the cached copies. */
export function useSetMuted() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, muted }: { id: string; muted: boolean }) => setConversationMuted(id, muted),
    onSuccess: (conversation) => {
      queryClient.setQueryData(queryKeys.conversations.detail(conversation.id), conversation);
      // Only where it is listed: a direct chat without a message is not, and stays out.
      queryClient.setQueryData<ConversationPages>(
        queryKeys.conversations.list,
        (pages) =>
          pages && mapItems(pages, (row) => (row.id === conversation.id ? conversation : row)),
      );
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
