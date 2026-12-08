import type { UserPublic } from '@beso/shared';
import { cn } from 'cn';
import { Button } from '@/components/ui/button';
import { useAnswerFollowRequest } from './use-follow-requests';

type FollowRequestAnswerProps = {
  user: Pick<UserPublic, 'id' | 'username' | 'name'>;
  className?: string;
  /** Called once the server took the yes: the row may offer to follow back. */
  onAccepted?: () => void;
};

/**
 * Accept and Decline for one request to follow (ADR 0025), wherever it shows: the list of
 * requests and the notification about it. Each button names whose request it answers.
 */
export function FollowRequestAnswer({ user, className, onAccepted }: FollowRequestAnswerProps) {
  const answer = useAnswerFollowRequest();
  return (
    <div className={cn('flex shrink-0 gap-2', className)}>
      <Button
        size="sm"
        disabled={answer.isPending}
        aria-label={`Accept ${user.name}`}
        onClick={() => answer.mutate({ user, accept: true }, { onSuccess: onAccepted })}
      >
        Accept
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={answer.isPending}
        aria-label={`Decline ${user.name}`}
        onClick={() => answer.mutate({ user, accept: false })}
      >
        Decline
      </Button>
    </div>
  );
}
