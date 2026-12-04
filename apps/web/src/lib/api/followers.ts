import { type KnownFollowers, knownFollowersSchema } from '@beso/shared';
import { api } from './client';

/**
 * A profile's extras (R20), asked only by the lazy profile pages: a module of its own, so the
 * first paint does not carry it.
 */
export const fetchKnownFollowers = (
  userId: string,
  signal?: AbortSignal,
): Promise<KnownFollowers> =>
  api.get(`/users/${userId}/followers/known`, knownFollowersSchema, { signal });

/** Takes that member off the caller's followers; they are not told and may follow again. */
export const removeFollower = (userId: string): Promise<void> =>
  api.delete(`/users/${userId}/follower`);
