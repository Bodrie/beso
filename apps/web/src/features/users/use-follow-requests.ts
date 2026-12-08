import {
  infiniteQueryOptions,
  queryOptions,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import type { MeResponse, UnreadCount, UserPublic } from '@beso/shared';
import { toast } from 'sonner';
import { useCurrentUser } from '@/features/auth/current-user';
import { setMe, updateMe } from '@/features/auth/use-me';
import {
  acceptFollower,
  fetchFollowRequestCount,
  fetchFollowRequests,
  removeFollower,
  setPrivateAccount,
} from '@/lib/api/followers';
import { NO_CURSOR, type Pages, filterItems } from '@/lib/infinite';
import { queryKeys } from '@/lib/query-keys';
import { updateUserEverywhere } from './user-cache';

export const followRequestsQueryOptions = infiniteQueryOptions({
  queryKey: queryKeys.users.followRequests,
  queryFn: ({ pageParam, signal }) => fetchFollowRequests({ cursor: pageParam, signal }),
  initialPageParam: NO_CURSOR,
  getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  // A row answered on the last visit stays in the cache (the page keeps showing it); the next
  // visit starts from what the server holds.
  refetchOnMount: 'always',
});

/** Who asked to follow the viewer's private account and waits for the answer (ADR 0025). */
export function useFollowRequests() {
  return useInfiniteQuery(followRequestsQueryOptions);
}

export const followRequestCountQueryOptions = queryOptions({
  queryKey: queryKeys.users.followRequestCount,
  queryFn: ({ signal }) => fetchFollowRequestCount(signal),
});

/**
 * How many are waiting. Only a private account can have any (opening it lets everyone in), so
 * an open one does not ask.
 */
export function useFollowRequestCount(): number {
  const me = useCurrentUser();
  const { data } = useQuery({ ...followRequestCountQueryOptions, enabled: me.isPrivate });
  return me.isPrivate ? (data?.count ?? 0) : 0;
}

const oneMoreFollower = <T extends { counts: UserPublic['counts'] }>(mine: T): T => ({
  ...mine,
  counts: { ...mine.counts, followers: mine.counts.followers + 1 },
});

type Answer = { user: Pick<UserPublic, 'id' | 'username'>; accept: boolean };

/**
 * The viewer's yes or no to a request. Not optimistic: it cannot be undone from this side
 * (a yes lets them read, a no is silent), so the caches change once the server has done it.
 * A yes leaves the row in the list of requests, where the page offers to follow back; a no
 * takes it out.
 */
export function useAnswerFollowRequest() {
  const queryClient = useQueryClient();
  const me = useCurrentUser();
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.users.followRequestCount });
    // The request's notification became "started following you", or went.
    void queryClient.invalidateQueries({ queryKey: queryKeys.notifications.list });
  };
  return useMutation({
    mutationFn: ({ user, accept }: Answer) =>
      accept ? acceptFollower(user.id) : removeFollower(user.id),
    onSuccess: (_result, { user, accept }) => {
      queryClient.setQueryData<UnreadCount>(
        queryKeys.users.followRequestCount,
        (waiting) => waiting && { count: Math.max(0, waiting.count - 1) },
      );
      if (accept) {
        updateUserEverywhere(queryClient, user.id, (them) =>
          them.followsMe
            ? them
            : {
                ...them,
                followsMe: true,
                counts: { ...them.counts, following: them.counts.following + 1 },
              },
        );
        updateUserEverywhere(queryClient, me.id, oneMoreFollower);
        updateMe(queryClient, oneMoreFollower);
        void queryClient.invalidateQueries({ queryKey: queryKeys.users.followers(me.id) });
        void queryClient.invalidateQueries({ queryKey: queryKeys.users.following(user.id) });
        void queryClient.invalidateQueries({ queryKey: queryKeys.activities.all });
        toast.success(`@${user.username} follows you now`);
      } else {
        queryClient.setQueryData<Pages<UserPublic>>(
          queryKeys.users.followRequests,
          (data) => data && filterItems(data, (asking) => asking.id !== user.id),
        );
      }
      refresh();
    },
    onError: () => {
      // Most likely the request is no longer there: they took it back, or another tab answered.
      void queryClient.invalidateQueries({ queryKey: queryKeys.users.followRequests });
      refresh();
      toast.error('Could not answer the request');
    },
  });
}

/**
 * The private-account switch (ADR 0025): flips at once, the server's copy replaces it, a
 * failure puts it back. Opening the account lets in everyone who was waiting, so the lists
 * that showed them are read again.
 */
export function useSetPrivateAccount() {
  const queryClient = useQueryClient();
  const me = useCurrentUser();
  return useMutation({
    mutationFn: (isPrivate: boolean) => setPrivateAccount(isPrivate),
    onMutate: (isPrivate) => {
      const previous = queryClient.getQueryData<MeResponse | null>(queryKeys.me) ?? null;
      updateMe(queryClient, (user) => ({ ...user, isPrivate }));
      return { previous };
    },
    onSuccess: (answer, isPrivate) => {
      setMe(queryClient, answer);
      updateUserEverywhere(queryClient, me.id, (mine) => ({
        ...mine,
        isPrivate,
        counts: answer.user.counts,
      }));
      if (isPrivate) return;
      void queryClient.invalidateQueries({ queryKey: queryKeys.users.followRequests });
      void queryClient.invalidateQueries({ queryKey: queryKeys.users.followRequestCount });
      void queryClient.invalidateQueries({ queryKey: queryKeys.users.followers(me.id) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.notifications.list });
    },
    onError: (_error, _isPrivate, context) => {
      if (context?.previous !== undefined) setMe(queryClient, context.previous);
      toast.error('Could not save that setting');
    },
  });
}
