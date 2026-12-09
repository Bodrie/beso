import type { UserPublic } from '@beso/shared';
import dayjs from 'dayjs';
import {
  CalendarIcon,
  Link2Icon,
  LinkIcon,
  LockIcon,
  MapPinIcon,
  MessageCircleIcon,
} from 'lucide-react';
import { Suspense, lazy, useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { Lightbox } from '@/components/lightbox';
import { UserAvatar } from '@/components/user-avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useCurrentUser } from '@/features/auth/current-user';
import { ProfileActions } from '@/features/moderation/profile-actions';
import { useUnblock } from '@/features/moderation/use-moderation';
import { FollowButton } from '@/features/users/follow-button';
import { displayUrl } from '@/lib/format';
import { EditProfileDialog } from './edit-profile-dialog';
import { InviteButton } from '@/features/invites/invite-button';
import { BadgeStrip } from '@/features/achievements/badge-strip';
import { showing, useUserStories } from '@/features/stories/use-stories';
import { KnownFollowers } from './known-followers';

// Opened from the ring on the picture; no profile needs it to draw.
const StoryViewer = lazy(async () => ({
  default: (await import('@/features/stories/story-viewer')).StoryViewer,
}));

export function ProfileHeader({ user }: { user: UserPublic }) {
  const me = useCurrentUser();
  const isMe = user.id === me.id;
  const unblock = useUnblock();
  // Either side of a block gets the reduced profile: who it is, and the way back for the blocker.
  const acrossBlock = user.blocked || user.blockedMe;
  // A private account the viewer does not follow has no lists to open (ADR 0025).
  const closed = user.isPrivate && !user.followedByMe && !isMe;
  const [viewing, setViewing] = useState<'avatar' | 'cover' | null>(null);
  // The member's stories of the day (ADR 0026): a ring on the picture, which then opens them.
  const stories = useUserStories(user.id, !acrossBlock && !closed);
  const [story] = stories.data ? showing([stories.data]) : [];
  const [watching, setWatching] = useState(false);
  const viewed = viewing === 'avatar' ? user.avatarUrl : viewing === 'cover' ? user.coverUrl : null;
  const zoomable = 'cursor-zoom-in focus-visible:outline-ring focus-visible:outline-3';
  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/u/${user.username}`);
      toast.success('Link copied');
    } catch {
      toast.error('Could not copy the link');
    }
  };
  // Beside the avatar there is room for the buttons only on a wide card (`@md`, the card's own
  // width): on a phone they are a row of their own under the name and share its width, and the
  // row wraps before anything is cut off.
  const action = 'flex-1 @md:flex-none';
  const actions = isMe ? (
    <>
      <EditProfileDialog className={action} />
      <InviteButton className={action} />
    </>
  ) : user.blocked ? (
    <Button
      variant="outline"
      className={action}
      disabled={unblock.isPending}
      onClick={() => unblock.mutate(user)}
    >
      Unblock
    </Button>
  ) : acrossBlock ? null : (
    <>
      {/* Their own choice of who may write to them (R23); a chat already under way is in Messages. */}
      {user.canMessage ? (
        <Button asChild variant="outline" className={action}>
          <Link to={`/messages/with/${user.username}`}>
            <MessageCircleIcon /> Message
          </Link>
        </Button>
      ) : null}
      <FollowButton user={user} className={action} />
      <ProfileActions user={user} />
    </>
  );

  return (
    <section
      aria-labelledby="profile-name"
      className="bg-card @container overflow-hidden rounded-xl border shadow-sm"
    >
      <div className="bg-muted relative aspect-[3/1] max-h-56 w-full">
        {user.coverUrl ? (
          <button
            type="button"
            aria-label="Open cover picture"
            aria-haspopup="dialog"
            className={`block size-full focus-visible:-outline-offset-3 ${zoomable}`}
            onClick={() => setViewing('cover')}
          >
            <img src={user.coverUrl} alt="" className="size-full object-cover" />
          </button>
        ) : (
          <div className="from-primary/25 via-primary/10 to-accent size-full bg-linear-to-br" />
        )}
      </div>
      <div className="px-5 pb-5">
        <div className="grid grid-cols-[auto_minmax(0,1fr)] items-end gap-x-3">
          {story ? (
            <button
              type="button"
              aria-label={isMe ? 'Open your story' : `Open ${user.name}’s story`}
              aria-haspopup="dialog"
              data-seen={story.seen}
              // The story's ring (`.story-ring`) stands on a halo of the card, which keeps it off
              // the cover behind it. One ring at a time: the Collector's waits for the day.
              className="story-ring ring-card focus-visible:outline-ring -mt-12 cursor-pointer ring-[8px] [--story-ring-gap:3px] [--story-ring-width:3px] focus-visible:outline-3 focus-visible:outline-offset-[10px]"
              onClick={() => setWatching(true)}
            >
              <UserAvatar user={{ name: user.name, avatarUrl: user.avatarUrl }} size="xl" />
            </button>
          ) : user.avatarUrl ? (
            <button
              type="button"
              aria-label="Open profile picture"
              aria-haspopup="dialog"
              className={`-mt-12 rounded-full focus-visible:outline-offset-2 ${zoomable}`}
              onClick={() => setViewing('avatar')}
            >
              <UserAvatar user={user} size="xl" className="ring-card ring-4" />
            </button>
          ) : (
            <UserAvatar user={user} size="xl" className="ring-card -mt-12 ring-4" />
          )}

          <div className="col-span-2 row-start-2 mt-3 min-w-0">
            <h1 id="profile-name" className="text-xl leading-tight font-bold break-words">
              {user.name}
              {user.isPrivate ? (
                <>
                  {' '}
                  <LockIcon
                    className="text-muted-foreground inline size-4 align-baseline"
                    aria-hidden="true"
                  />
                  <span className="sr-only">(private account)</span>
                </>
              ) : null}
            </h1>
            <p className="text-muted-foreground mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
              @{user.username}
              {/* The profile's address (R20), one's own included: by the handle it costs the
                  row of buttons nothing on a phone. 24 px to press, none of it in the layout. */}
              <button
                type="button"
                aria-label="Copy link to profile"
                className="hover:text-foreground focus-visible:outline-ring -m-1 rounded-sm p-1 focus-visible:outline-2"
                onClick={() => void copyLink()}
              >
                <Link2Icon className="size-4" aria-hidden="true" />
              </button>
              {user.followsMe ? <Badge variant="secondary">Follows you</Badge> : null}
              {user.muted ? <Badge variant="outline">Muted</Badge> : null}
            </p>
          </div>

          {actions ? (
            <div className="col-span-2 mt-4 flex flex-wrap gap-2 @md:col-span-1 @md:col-start-2 @md:row-start-1 @md:mt-0 @md:justify-end @md:justify-self-end @md:pt-3">
              {actions}
            </div>
          ) : null}
        </div>

        {acrossBlock ? (
          <p className="text-muted-foreground mt-3 text-sm">
            {user.blocked
              ? 'You blocked this member. Neither of you sees the other’s posts or messages.'
              : 'This profile is not available.'}
          </p>
        ) : null}

        {user.bio ? (
          <p className="mt-3 text-[15px]/6 break-words whitespace-pre-wrap">{user.bio}</p>
        ) : null}

        {acrossBlock ? null : (
          <>
            <ul className="text-muted-foreground mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm">
              {user.city ? (
                <li className="flex items-center gap-1.5">
                  <MapPinIcon className="size-4" aria-hidden="true" />
                  {user.city}
                </li>
              ) : null}
              {user.website ? (
                <li className="flex items-center gap-1.5">
                  <LinkIcon className="size-4" aria-hidden="true" />
                  <a
                    href={user.website}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-primary hover:underline"
                  >
                    {displayUrl(user.website)}
                  </a>
                </li>
              ) : null}
              <li className="flex items-center gap-1.5">
                <CalendarIcon className="size-4" aria-hidden="true" />
                Joined {dayjs(user.createdAt).format('MMMM YYYY')}
              </li>
            </ul>

            <dl className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-sm">
              <div>
                <dt className="sr-only">Posts</dt>
                <dd>
                  <strong className="tabular-nums">{user.counts.posts}</strong>{' '}
                  <span className="text-muted-foreground">Posts</span>
                </dd>
              </div>
              {(['followers', 'following'] as const).map((list) => {
                const label = list === 'followers' ? 'Followers' : 'Following';
                const count = (
                  <>
                    <strong className="tabular-nums">{user.counts[list]}</strong>{' '}
                    <span className="text-muted-foreground">{label}</span>
                  </>
                );
                return (
                  <div key={list}>
                    <dt className="sr-only">{label}</dt>
                    <dd>
                      {closed ? (
                        count
                      ) : (
                        <Link to={list} className="hover:underline">
                          {count}
                        </Link>
                      )}
                    </dd>
                  </div>
                );
              })}
            </dl>
            {isMe ? null : <KnownFollowers userId={user.id} closed={closed} />}
            <BadgeStrip userId={user.id} featured={user.featuredBadges} />
          </>
        )}
      </div>
      {story && watching ? (
        <Suspense fallback={null}>
          <StoryViewer
            groups={[story]}
            startAt={story.user.id}
            onClose={() => setWatching(false)}
          />
        </Suspense>
      ) : null}
      <Lightbox
        images={viewed ? [{ url: viewed, width: null, height: null }] : []}
        index={viewed ? 0 : null}
        onIndexChange={(next) => {
          if (next === null) setViewing(null);
        }}
        title={
          viewing === 'cover' ? `Cover picture of ${user.name}` : `Profile picture of ${user.name}`
        }
        alt={user.name}
      />
    </section>
  );
}
