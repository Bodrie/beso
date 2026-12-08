import { useQuery } from '@tanstack/react-query';
import { KNOWN_FOLLOWERS_SHOWN, type UserSummary } from '@beso/shared';
import { Fragment } from 'react';
import { Link } from 'react-router';
import { UserAvatar } from '@/components/user-avatar';
import { UserLink } from '@/components/user-link';
import { fetchKnownFollowers } from '@/lib/api/followers';
import { queryKeys } from '@/lib/query-keys';

/** "A", "A and B", "A, B and C": the last pair joined by "and". */
function names(users: UserSummary[], more: boolean) {
  return users.map((user, index) => (
    <Fragment key={user.id}>
      {index === 0 ? '' : !more && index === users.length - 1 ? ' and ' : ', '}
      <UserLink user={user} className="text-foreground" />
    </Fragment>
  ));
}

/**
 * "Followed by Bob Brown, Carol Clark and 3 others you follow" on someone's profile (R20): the
 * people the viewer follows among that member's followers. Up to three are named; past that two,
 * and the rest is a number leading to the followers (plain where the list is closed to the
 * viewer, a private account they do not follow). Nothing when there is nobody.
 */
export function KnownFollowers({ userId, closed = false }: { userId: string; closed?: boolean }) {
  const { data } = useQuery({
    queryKey: queryKeys.users.knownFollowers(userId),
    queryFn: ({ signal }) => fetchKnownFollowers(userId, signal),
  });
  if (!data || data.total === 0) return null;
  const named = data.total <= KNOWN_FOLLOWERS_SHOWN ? data.items : data.items.slice(0, 2);
  const others = data.total - named.length;

  return (
    <p className="text-muted-foreground mt-3 flex items-center gap-2 text-sm">
      <span className="flex shrink-0 -space-x-2" aria-hidden="true">
        {data.items.map((user) => (
          <UserAvatar key={user.id} user={user} size="sm" className="ring-card size-6 ring-2" />
        ))}
      </span>
      <span className="min-w-0">
        Followed by {names(named, others > 0)}
        {others > 0 ? (
          <>
            {' and '}
            {closed ? (
              `${others} ${others === 1 ? 'other' : 'others'}`
            ) : (
              <Link to="followers" className="text-foreground font-semibold hover:underline">
                {others} {others === 1 ? 'other' : 'others'}
              </Link>
            )}{' '}
            you follow
          </>
        ) : (
          ', who you follow'
        )}
      </span>
    </p>
  );
}
