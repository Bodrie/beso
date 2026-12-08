import type { UserPublic } from '@beso/shared';
import { UserCheckIcon, UserPlusIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useCurrentUser } from '@/features/auth/current-user';
import { useToggleFollow } from './use-follow';

type FollowButtonProps = {
  user: Pick<UserPublic, 'id' | 'followedByMe' | 'followsMe' | 'isPrivate' | 'requestedByMe'>;
  size?: 'sm' | 'default';
  className?: string;
};

/**
 * Follow / Following toggle, "Follow back" to someone who follows the viewer (R20), and
 * "Requested" while a private account has not answered (ADR 0025): pressing that takes the
 * request back. Renders nothing for the viewer's own profile.
 */
export function FollowButton({ user, size = 'default', className }: FollowButtonProps) {
  const me = useCurrentUser();
  const toggle = useToggleFollow();
  if (user.id === me.id) return null;
  const following = user.followedByMe;
  const requested = !following && user.requestedByMe;
  return (
    <Button
      size={size}
      variant={following || requested ? 'outline' : 'default'}
      aria-pressed={following || requested}
      className={className}
      onClick={() =>
        toggle.mutate({ userId: user.id, following, requested, isPrivate: user.isPrivate })
      }
    >
      {following ? <UserCheckIcon /> : requested ? null : <UserPlusIcon />}
      {following
        ? 'Following'
        : requested
          ? 'Requested'
          : user.followsMe
            ? 'Follow back'
            : 'Follow'}
    </Button>
  );
}
