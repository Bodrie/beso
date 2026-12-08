import type { UserPublic } from '@beso/shared';
import { useState } from 'react';
import { Link } from 'react-router';
import { useCurrentUser } from '@/features/auth/current-user';
import { usePageTitle } from '@/lib/use-page-title';
import { FollowButton } from './follow-button';
import { FollowRequestAnswer } from './follow-request-answer';
import { useFollowRequests } from './use-follow-requests';
import { UserList } from './user-list';

/**
 * What a row of the requests offers: the answer, and once it was a yes the follow button in
 * its place for the rest of the visit, so following back is one press.
 */
function RequestAction({ user }: { user: UserPublic }) {
  const [accepted, setAccepted] = useState(false);
  return accepted ? (
    <FollowButton user={user} size="sm" className="shrink-0" />
  ) : (
    // Two buttons beside a name leave a phone no name: there they are a row of their own.
    <FollowRequestAnswer
      user={user}
      className="basis-full sm:basis-auto [&>button]:flex-1 sm:[&>button]:flex-none"
      onAccepted={() => setAccepted(true)}
    />
  );
}

const requestAction = (user: UserPublic) => <RequestAction user={user} />;

/** Who asked to follow the viewer's private account (ADR 0025), with the answer beside each. */
export function FollowRequestsPage() {
  usePageTitle('Follow requests');
  const me = useCurrentUser();
  const requests = useFollowRequests();
  return (
    <div className="space-y-4">
      <div className="bg-card rounded-xl border p-4">
        <h1 className="text-xl font-bold">Follow requests</h1>
        <p className="text-muted-foreground text-sm">
          {me.isPrivate ? (
            'People who asked to follow you. Whoever you accept reads your posts; a no is not told.'
          ) : (
            <>
              Your account is open, so nobody has to ask. To choose who follows you, make it private
              in{' '}
              <Link to="/settings" className="text-primary hover:underline">
                Settings
              </Link>
              .
            </>
          )}
        </p>
      </div>
      <UserList
        query={requests}
        label="Follow requests"
        errorMessage="Could not load the requests."
        empty={{
          title: 'Nobody is waiting',
          description: 'When someone asks to follow you, you answer here.',
        }}
        action={requestAction}
      />
    </div>
  );
}
