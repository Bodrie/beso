import type { UseInfiniteQueryResult } from '@tanstack/react-query';
import { GAME_INVITES_FROM, MESSAGES_FROM, type UserSummary } from '@beso/shared';
import { useId } from 'react';
import { Link } from 'react-router';
import { UserAvatar } from '@/components/user-avatar';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { useCurrentUser } from '@/features/auth/current-user';
import { Preference } from '@/features/settings/preference';
import { useUpdateSettings } from '@/features/settings/use-settings';
import { useFollowRequestCount, useSetPrivateAccount } from '@/features/users/use-follow-requests';
import { type Pages, flattenPages } from '@/lib/infinite';
import { useBlockedMembers, useMutedMembers, useUnblock, useUnmute } from './use-moderation';

type MemberListProps = {
  label: string;
  query: UseInfiniteQueryResult<Pages<UserSummary>>;
  action: string;
  onAction: (user: UserSummary) => void;
  pending: boolean;
  empty: string;
};

function MemberList({ label, query, action, onAction, pending, empty }: MemberListProps) {
  if (query.isPending) {
    return (
      <div className="space-y-2" aria-hidden="true">
        <Skeleton className="h-9 w-full" />
      </div>
    );
  }
  if (query.isError) {
    return <p className="text-destructive text-sm">Could not load this list.</p>;
  }
  const members = flattenPages(query.data);
  if (members.length === 0) return <p className="text-muted-foreground text-sm">{empty}</p>;
  return (
    <div className="space-y-2">
      <ul aria-label={label} className="divide-y rounded-lg border">
        {members.map((member) => (
          <li key={member.id} className="flex items-center gap-3 px-3 py-2">
            <UserAvatar user={member} size="sm" />
            <Link to={`/u/${member.username}`} className="min-w-0 flex-1 truncate text-sm">
              <span className="font-medium">{member.name}</span>{' '}
              <span className="text-muted-foreground">@{member.username}</span>
            </Link>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={pending}
              onClick={() => onAction(member)}
              aria-label={`${action} @${member.username}`}
            >
              {action}
            </Button>
          </li>
        ))}
      </ul>
      {query.hasNextPage ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          Show more
        </Button>
      ) : null}
    </div>
  );
}

const WHO_MAY_WRITE = {
  everyone: 'Everyone',
  following: 'People you follow',
  nobody: 'Nobody',
} as const;

/**
 * Settings → Privacy: whether the account is private (ADR 0025), who may write to the member
 * and what others see of them in chats (R23), whether others see their badges (F2), and whom
 * they blocked and muted, with the way back (ADR 0016).
 */
export function PrivacyCard() {
  const me = useCurrentUser();
  const update = useUpdateSettings();
  const setPrivate = useSetPrivateAccount();
  const waiting = useFollowRequestCount();
  const privateId = useId();
  const badgesId = useId();
  const ringId = useId();
  const whoId = useId();
  const gamesId = useId();
  const onlineId = useId();
  const seenId = useId();
  const blocked = useBlockedMembers();
  const muted = useMutedMembers();
  const unblock = useUnblock();
  const unmute = useUnmute();
  return (
    <Card>
      <CardHeader>
        <CardTitle asChild>
          <h2>Privacy</h2>
        </CardTitle>
        <CardDescription>
          Who reads your posts, who may write to you and what others see of you. Blocked members
          cannot see you, nor you them; muted members simply leave your feeds.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="space-y-2">
          <Preference
            id={privateId}
            label="Private account"
            description="Only followers you accept see your posts, your badges and who follows you. The followers you have now stay; switching it off lets in everyone who is waiting."
            checked={me.isPrivate}
            disabled={setPrivate.isPending}
            onCheckedChange={(checked) => setPrivate.mutate(checked)}
          />
          {me.isPrivate ? (
            <p className="text-sm">
              <Link to="/follow-requests" className="text-primary font-medium hover:underline">
                Follow requests
              </Link>
              <span className="text-muted-foreground">
                {waiting === 0 ? ': nobody is waiting' : `: ${waiting} waiting`}
              </span>
            </p>
          ) : null}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={whoId}>Who can start a chat with you</Label>
          <select
            id={whoId}
            value={me.settings.messagesFrom}
            disabled={update.isPending}
            aria-describedby={`${whoId}-help`}
            onChange={(event) => {
              const messagesFrom = MESSAGES_FROM.find((value) => value === event.target.value);
              if (messagesFrom) update.mutate({ messagesFrom });
            }}
            className="border-input dark:bg-input/30 focus-visible:border-ring focus-visible:ring-ring/50 h-9 w-full rounded-md border bg-transparent px-3 text-base shadow-xs outline-none focus-visible:ring-[3px] disabled:opacity-50 md:pointer-fine:text-sm"
          >
            {MESSAGES_FROM.map((value) => (
              <option key={value} value={value}>
                {WHO_MAY_WRITE[value]}
              </option>
            ))}
          </select>
          <p id={`${whoId}-help`} className="text-muted-foreground text-sm">
            It also decides who can add you to a group. Chats you already have go on, and you can
            always write first.
          </p>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={gamesId}>Who can invite you to a game</Label>
          <select
            id={gamesId}
            value={me.settings.gameInvites}
            disabled={update.isPending}
            aria-describedby={`${gamesId}-help`}
            onChange={(event) => {
              const gameInvites = GAME_INVITES_FROM.find((value) => value === event.target.value);
              if (gameInvites) update.mutate({ gameInvites });
            }}
            className="border-input dark:bg-input/30 focus-visible:border-ring focus-visible:ring-ring/50 h-9 w-full rounded-md border bg-transparent px-3 text-base shadow-xs outline-none focus-visible:ring-[3px] disabled:opacity-50 md:pointer-fine:text-sm"
          >
            {GAME_INVITES_FROM.map((value) => (
              <option key={value} value={value}>
                {WHO_MAY_WRITE[value]}
              </option>
            ))}
          </select>
          <p id={`${gamesId}-help`} className="text-muted-foreground text-sm">
            Games you are playing go on, and you can always invite someone yourself.
          </p>
        </div>
        <Preference
          id={onlineId}
          label="Show when I am online"
          description="Off, you are in nobody's list of who is online, and you do not see who else is."
          checked={me.settings.showOnline}
          onCheckedChange={(checked) => update.mutate({ showOnline: checked })}
        />
        <Preference
          id={seenId}
          label="Show when I have read messages"
          description="Off, nobody sees “Seen” under what they sent you, and you do not see it under yours."
          checked={me.settings.showSeen}
          onCheckedChange={(checked) => update.mutate({ showSeen: checked })}
        />
        <Preference
          id={badgesId}
          label="Show my badges on my profile"
          description="Off, your badges are yours alone: others see none of them on your profile."
          checked={me.settings.showAchievements}
          onCheckedChange={(checked) => update.mutate({ showAchievements: checked })}
        />
        <Preference
          id={ringId}
          label="Show my badge ring"
          description="A bronze, silver, gold or platinum ring around your picture, everywhere it shows, once you collect 10, 25, 50 or 75 badges."
          checked={me.settings.showRing}
          disabled={!me.settings.showAchievements}
          onCheckedChange={(checked) => update.mutate({ showRing: checked })}
        />
        <section className="space-y-2">
          <h3 className="text-sm font-semibold">Blocked</h3>
          <MemberList
            label="Blocked members"
            query={blocked}
            action="Unblock"
            onAction={(member) => unblock.mutate(member)}
            pending={unblock.isPending}
            empty="You have not blocked anyone."
          />
        </section>
        <section className="space-y-2">
          <h3 className="text-sm font-semibold">Muted</h3>
          <MemberList
            label="Muted members"
            query={muted}
            action="Unmute"
            onAction={(member) => unmute.mutate(member)}
            pending={unmute.isPending}
            empty="You have not muted anyone."
          />
        </section>
      </CardContent>
    </Card>
  );
}
