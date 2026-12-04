import type { UserPublic } from '@beso/shared';
import { Link } from 'react-router';
import { UserAvatar } from '@/components/user-avatar';
import { FollowButton } from './follow-button';

export function UserListItem({ user }: { user: UserPublic }) {
  const profile = `/u/${user.username}`;
  return (
    <li className="flex items-center gap-3 px-4 py-3">
      <Link to={profile} aria-hidden="true" tabIndex={-1}>
        <UserAvatar user={user} size="lg" />
      </Link>
      <div className="min-w-0 flex-1">
        <div className="flex">
          <Link to={profile} className="truncate font-semibold hover:underline">
            {user.name}
          </Link>
        </div>
        <p className="text-muted-foreground truncate text-sm">
          @{user.username}
          {user.bio ? <span className="text-foreground/80"> · {user.bio}</span> : null}
        </p>
      </div>
      {/* The follow in both directions lives in one place: beside the name the note cost a phone
          most of the name. Button and note are together as tall as the two lines of text, so
          every row keeps its height (the note hangs 2 px into the row's padding to stand clear of
          the button); the own row has neither and the column goes. Until the viewer follows
          back the button says it ("Follow back", R20), so the note is for mutual follows. */}
      <div className="flex shrink-0 flex-col items-center empty:hidden">
        <FollowButton user={user} size="sm" />
        {user.followsMe && user.followedByMe ? (
          <span className="text-muted-foreground mt-0.5 -mb-0.5 text-[11px] leading-3 font-medium">
            Follows you
          </span>
        ) : null}
      </div>
    </li>
  );
}
