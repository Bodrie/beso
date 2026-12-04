import { type PostList, type UserList, postListSchema, userListSchema } from '@beso/shared';
import { api } from './client';
import { type PageOptions, queryString } from './query';

/**
 * Who liked a post, who reposted it and the posts that quote it (R19). A module of its own:
 * only the lazy pages under `/p/:postId/` ask, so the first paint does not carry it.
 */
export const fetchPostLikes = (
  postId: string,
  { cursor, signal }: PageOptions,
): Promise<UserList> =>
  api.get(`/posts/${postId}/likes${queryString({ cursor })}`, userListSchema, { signal });

export const fetchPostReposts = (
  postId: string,
  { cursor, signal }: PageOptions,
): Promise<UserList> =>
  api.get(`/posts/${postId}/reposts${queryString({ cursor })}`, userListSchema, { signal });

export const fetchPostQuotes = (
  postId: string,
  { cursor, signal }: PageOptions,
): Promise<PostList> =>
  api.get(`/posts/${postId}/quotes${queryString({ cursor })}`, postListSchema, { signal });
