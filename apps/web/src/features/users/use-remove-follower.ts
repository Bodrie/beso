import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { UserPublic } from '@beso/shared';
import { toast } from 'sonner';
import { useCurrentUser } from '@/features/auth/current-user';
import { updateMe } from '@/features/auth/use-me';
import { removeFollower } from '@/lib/api/followers';
import { queryKeys } from '@/lib/query-keys';
import { updateUserEverywhere } from './user-cache';

const oneFewer = <T extends { counts: UserPublic['counts'] }>(mine: T): T => ({
  ...mine,
  counts: { ...mine.counts, followers: Math.max(0, mine.counts.followers - 1) },
});

/**
 * Takes someone off the viewer's followers (R20). Not optimistic: it follows a confirmation and
 * cannot be undone from this side, so the caches change once the server has done it.
 */
export function useRemoveFollower() {
  const queryClient = useQueryClient();
  const me = useCurrentUser();
  return useMutation({
    mutationFn: (user: Pick<UserPublic, 'id' | 'username'>) => removeFollower(user.id),
    onSuccess: (_result, user) => {
      updateUserEverywhere(queryClient, user.id, (them) =>
        them.followsMe
          ? {
              ...them,
              followsMe: false,
              counts: { ...them.counts, following: Math.max(0, them.counts.following - 1) },
            }
          : them,
      );
      updateUserEverywhere(queryClient, me.id, oneFewer);
      updateMe(queryClient, oneFewer);
      void queryClient.invalidateQueries({ queryKey: queryKeys.users.followers(me.id) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.users.following(user.id) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.activities.all });
      toast.success(`@${user.username} no longer follows you`);
    },
    onError: () => toast.error('Could not remove the follower'),
  });
}
