import {
  type KnownFollowers,
  type MeResponse,
  type UnreadCount,
  type UserList,
  knownFollowersSchema,
  meResponseSchema,
  unreadCountSchema,
  userListSchema,
} from '@beso/shared';
import { api } from './client';
import { type PageOptions, queryString } from './query';

/**
 * A profile's extras (R20), asked only by the lazy profile pages: a module of its own, so the
 * first paint does not carry it.
 */
export const fetchKnownFollowers = (
  userId: string,
  signal?: AbortSignal,
): Promise<KnownFollowers> =>
  api.get(`/users/${userId}/followers/known`, knownFollowersSchema, { signal });

/**
 * Takes that member off the caller's followers, or says no to their request to follow
 * (ADR 0025); they are not told and may follow, or ask, again.
 */
export const removeFollower = (userId: string): Promise<void> =>
  api.delete(`/users/${userId}/follower`);

/** Lets that member follow the caller: the yes to their request. */
export const acceptFollower = (userId: string): Promise<void> =>
  api.put(`/users/${userId}/follower`);

/** Who asked to follow the caller's private account and waits for the answer. */
export const fetchFollowRequests = ({ cursor, signal }: PageOptions): Promise<UserList> =>
  api.get(`/users/me/follow-requests${queryString({ cursor })}`, userListSchema, { signal });

export const fetchFollowRequestCount = (signal?: AbortSignal): Promise<UnreadCount> =>
  api.get('/users/me/follow-requests/count', unreadCountSchema, { signal });

/** Makes the caller's account private, or open to everyone again. */
export const setPrivateAccount = (isPrivate: boolean): Promise<MeResponse> =>
  isPrivate
    ? api.put('/users/me/private', undefined, { schema: meResponseSchema })
    : api.delete('/users/me/private', { schema: meResponseSchema });
