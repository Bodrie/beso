import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { FollowState, UserPublic } from '@beso/shared';
import { toast } from 'sonner';
import { useCurrentUser } from '@/features/auth/current-user';
import { updateMe } from '@/features/auth/use-me';
import { followUser, unfollowUser } from '@/lib/api/users';
import { holdQueries, resumeQueries, runningToggles } from '@/lib/optimistic';
import { queryKeys } from '@/lib/query-keys';
import { updateUserEverywhere, userQueryKeysShowing } from './user-cache';

/**
 * What the button showed when it was pressed: following, asked and waiting (a private account,
 * ADR 0025), or neither; and whether the account is private, which decides what a press starts.
 */
type ToggleFollowInput = {
  userId: string;
  following: boolean;
  requested?: boolean;
  isPrivate?: boolean;
};
const FOLLOW_KEY = ['users', 'follow'] as const;
const NEITHER: FollowState = { following: false, requested: false };

/** The user as I see them with my tie to them set to `tie`; unchanged if it already is. */
function withFollow(user: UserPublic, { following, requested }: FollowState): UserPublic {
  if (user.followedByMe === following && user.requestedByMe === requested) return user;
  const followers = Math.max(
    0,
    user.counts.followers + Number(following) - Number(user.followedByMe),
  );
  return {
    ...user,
    followedByMe: following,
    requestedByMe: requested,
    counts: { ...user.counts, followers },
  };
}

/**
 * Optimistic follow/unfollow: flags and counts flip at once. Only the two people involved are
 * touched (them and my own "following" count), so other follows in flight keep theirs. A press
 * on a private account's button asks instead; the server says which of the two it did, and its
 * word replaces the guess.
 */
export function useToggleFollow() {
  const queryClient = useQueryClient();
  const me = useCurrentUser();

  const adjustMyFollowing = (delta: number) => {
    if (delta === 0) return;
    const bump = <T extends { counts: UserPublic['counts'] }>(user: T): T => ({
      ...user,
      counts: { ...user.counts, following: Math.max(0, user.counts.following + delta) },
    });
    updateUserEverywhere(queryClient, me.id, bump);
    updateMe(queryClient, bump);
  };
  const apply = (userId: string, from: FollowState, to: FollowState) => {
    updateUserEverywhere(queryClient, userId, (user) => withFollow(user, to));
    adjustMyFollowing(Number(to.following) - Number(from.following));
  };

  return useMutation({
    mutationKey: FOLLOW_KEY,
    mutationFn: async ({ userId, following, requested }: ToggleFollowInput) => {
      if (!following && !requested) return followUser(userId);
      await unfollowUser(userId);
      return NEITHER;
    },
    onMutate: async ({ userId, following, requested = false, isPrivate = false }) => {
      const interrupted = await holdQueries(
        queryClient,
        userQueryKeysShowing(queryClient, [userId, me.id]),
      );
      const before = { following, requested };
      const guess =
        following || requested ? NEITHER : { following: !isPrivate, requested: isPrivate };
      apply(userId, before, guess);
      return { interrupted, before, guess };
    },
    onError: (_error, { userId }, context) => {
      const showing = userQueryKeysShowing(queryClient, [userId, me.id]);
      if (context) apply(userId, context.guess, context.before);
      for (const queryKey of showing) void queryClient.invalidateQueries({ queryKey, exact: true });
      toast.error('Could not update the follow');
    },
    onSuccess: (state, { userId, isPrivate }, context) => {
      // In case a list was refetched with the old state while the request was on its way, or
      // the account changed between private and open since the button was drawn.
      if (runningToggles(queryClient, FOLLOW_KEY, { userId }) === 1) {
        apply(userId, context.guess, state);
      }
      // The feed is made of followed people; the two lists involved may be open elsewhere.
      void queryClient.invalidateQueries({ queryKey: queryKeys.posts.feed });
      void queryClient.invalidateQueries({ queryKey: queryKeys.users.followers(userId) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.users.following(me.id) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.activities.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.users.known });
      // What a private account posts opens and closes with the follow, wherever it shows.
      if (isPrivate) void queryClient.invalidateQueries({ queryKey: queryKeys.posts.lists });
    },
    onSettled: (_result, _error, _input, context) =>
      resumeQueries(queryClient, context?.interrupted ?? []),
  });
}
