import { infiniteQueryOptions, useInfiniteQuery } from '@tanstack/react-query';
import { fetchPostLikes, fetchPostQuotes, fetchPostReposts } from '@/lib/api/post-people';
import { NO_CURSOR } from '@/lib/infinite';
import { queryKeys } from '@/lib/query-keys';

export const postLikesQueryOptions = (postId: string) =>
  infiniteQueryOptions({
    queryKey: queryKeys.users.postLikes(postId),
    queryFn: ({ pageParam, signal }) => fetchPostLikes(postId, { cursor: pageParam, signal }),
    initialPageParam: NO_CURSOR,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });

export const postRepostsQueryOptions = (postId: string) =>
  infiniteQueryOptions({
    queryKey: queryKeys.users.postReposts(postId),
    queryFn: ({ pageParam, signal }) => fetchPostReposts(postId, { cursor: pageParam, signal }),
    initialPageParam: NO_CURSOR,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });

export const postQuotesQueryOptions = (postId: string) =>
  infiniteQueryOptions({
    queryKey: queryKeys.posts.quotes(postId),
    queryFn: ({ pageParam, signal }) => fetchPostQuotes(postId, { cursor: pageParam, signal }),
    initialPageParam: NO_CURSOR,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });

export function usePostLikes(postId: string) {
  return useInfiniteQuery(postLikesQueryOptions(postId));
}

export function usePostReposts(postId: string) {
  return useInfiniteQuery(postRepostsQueryOptions(postId));
}

export function usePostQuotes(postId: string) {
  return useInfiniteQuery(postQuotesQueryOptions(postId));
}
