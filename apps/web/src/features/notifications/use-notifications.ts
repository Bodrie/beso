import {
  type QueryClient,
  infiniteQueryOptions,
  queryOptions,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import {
  NOTIFICATION_OTHERS_NAMED,
  type Notification,
  type UnreadCount,
  notificationGroupKey,
} from '@beso/shared';
import {
  fetchNotifications,
  fetchUnreadNotifications,
  markAllNotificationsRead,
} from '@/lib/api/notifications';
import { NO_CURSOR, type Pages, filterItems, flattenPages, prependItem } from '@/lib/infinite';
import { queryKeys } from '@/lib/query-keys';

export const notificationsQueryOptions = infiniteQueryOptions({
  queryKey: queryKeys.notifications.list,
  queryFn: ({ pageParam, signal }) => fetchNotifications({ cursor: pageParam, signal }),
  initialPageParam: NO_CURSOR,
  getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
});

export function useNotifications() {
  return useInfiniteQuery(notificationsQueryOptions);
}

export const unreadNotificationsQueryOptions = queryOptions({
  queryKey: queryKeys.notifications.unread,
  queryFn: ({ signal }) => fetchUnreadNotifications(signal),
  staleTime: 60 * 1000,
  // Off app-wide (app/query-client.ts); the bell needs it, since another tab may have read.
  refetchOnWindowFocus: true,
});

/** The bell's number. Pushes raise it; a tab regaining focus refetches (another tab may have read). */
export function useUnreadNotifications(): number {
  const { data } = useQuery(unreadNotificationsQueryOptions);
  return data?.count ?? 0;
}

/**
 * A push from the server: the item tops the loaded list and the bell goes up by one. It takes
 * the place of the item it folds into (R25): an older copy of itself (a repeated event
 * refreshes the row and keeps its id), or the item about the same thing by other people, whose
 * names move one place back. The bell stays as it is when that item was still unread.
 */
export function receiveNotification(queryClient: QueryClient, notification: Notification): void {
  // A new badge changes the member's badges, the checklist and the profile strip.
  if (notification.type === 'ACHIEVEMENT_EARNED') {
    void queryClient.invalidateQueries({ queryKey: queryKeys.achievements.all });
  }
  // A private account asked, or answered (ADR 0025): who waits, who follows whom, and, once
  // the viewer was let in, the posts that opened to them.
  if (notification.type === 'FOLLOW_REQUESTED' || notification.type === 'FOLLOW_ACCEPTED') {
    void queryClient.invalidateQueries({ queryKey: queryKeys.users.all });
    if (notification.type === 'FOLLOW_ACCEPTED') {
      void queryClient.invalidateQueries({ queryKey: queryKeys.posts.lists });
    }
  }
  const pages = queryClient.getQueryData<Pages<Notification>>(queryKeys.notifications.list);
  const key = notificationGroupKey(notification);
  const previous =
    pages &&
    flattenPages(pages).find(
      (item) => item.id === notification.id || notificationGroupKey(item) === key,
    );
  if (pages) {
    const actorId = notification.actor?.id;
    const before = previous?.actor && previous.actor.id !== actorId ? [previous.actor] : [];
    const named = [...before, ...(previous?.otherActors ?? [])].filter(
      (person) => person.id !== actorId,
    );
    queryClient.setQueryData<Pages<Notification>>(
      queryKeys.notifications.list,
      prependItem(
        filterItems(pages, (item) => item !== previous),
        {
          ...notification,
          // One more person, unless they were in it already (named, or the one in front).
          others:
            (previous?.others ?? 0) +
            (before.length > 0 && !previous?.otherActors.some((person) => person.id === actorId)
              ? 1
              : 0),
          otherActors: named.slice(0, NOTIFICATION_OTHERS_NAMED),
        },
      ),
    );
  }
  if (previous?.readAt === null) return;
  const unread = queryClient.getQueryData<UnreadCount>(queryKeys.notifications.unread);
  if (unread) {
    queryClient.setQueryData<UnreadCount>(queryKeys.notifications.unread, {
      count: unread.count + 1,
    });
  } else {
    void queryClient.invalidateQueries({ queryKey: queryKeys.notifications.unread });
  }
}

/**
 * Everything up to now is read; the bell drops at once. The loaded list keeps the rows as
 * they were fetched, so the ones that were new stay marked until the next visit.
 */
export function useMarkAllNotificationsRead() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: markAllNotificationsRead,
    onMutate: () => {
      queryClient.setQueryData<UnreadCount>(queryKeys.notifications.unread, { count: 0 });
    },
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.notifications.unread });
    },
  });
}
