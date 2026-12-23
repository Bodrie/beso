import { type GameSummary, paceLabel } from '@beso/shared/games';
import { ChessKnightIcon, ChevronRightIcon, EyeIcon, Grid3x3Icon } from 'lucide-react';
import { Suspense, lazy, useState } from 'react';
import { Link } from 'react-router';
import { EmptyState, ErrorState } from '@/components/empty-state';
import { UserAvatar } from '@/components/user-avatar';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { acceptGame, refuseGame } from '@/lib/api/games';
import { formatRelativeTime, formatTimeLeft } from '@/lib/format';
import { flattenPages } from '@/lib/infinite';
import { useInfiniteScroll } from '@/lib/use-infinite-scroll';
import { usePageTitle } from '@/lib/use-page-title';
import { gameName, opponentOf, statusLine } from './game-text';
import {
  useFinishedGames,
  useGameAction,
  useGamesLive,
  useOpenGames,
  useWatchableGames,
} from './use-games';

// Opened by a press: not needed to draw the lists.
const ChallengeDialog = lazy(() => import('./challenge-dialog'));

/** The two players' pictures, white's in front. */
function Pair({ game }: { game: GameSummary }) {
  const [white, black] = game.players;
  return (
    <span className="flex shrink-0 -space-x-2" aria-hidden="true">
      <UserAvatar user={white.user} size="md" className="ring-card ring-2" />
      <UserAvatar user={black.user} size="md" className="ring-card ring-2" />
    </span>
  );
}

/**
 * One game in a list: who plays, at what pace, where it stands. The whole row leads to the
 * game; what can be answered right here (an invitation) has its buttons beside the link.
 */
function GameRow({ game }: { game: GameSummary }) {
  const opponent = opponentOf(game);
  const invitedMe =
    game.status === 'invited' && game.createdById !== game.players[game.mySeat ?? 0].user.id;
  const accept = useGameAction(acceptGame, { failed: 'Could not accept the invitation' });
  const refuse = useGameAction(refuseGame, { failed: 'Could not answer the invitation' });
  const names = opponent
    ? opponent.user.name
    : `${game.players[0].user.name} vs ${game.players[1].user.name}`;
  const myMove = game.status === 'active' && game.mySeat !== null && game.turn === game.mySeat;
  const when =
    game.status === 'active' && game.mode === 'correspondence' && game.deadlineAt
      ? formatTimeLeft(game.deadlineAt)
      : game.status === 'finished' && game.finishedAt
        ? formatRelativeTime(game.finishedAt)
        : null;

  return (
    <li className="flex flex-wrap items-center gap-3 px-4 py-3">
      <Link
        to={`/games/${game.id}`}
        className="focus-visible:outline-ring flex min-w-0 flex-1 items-center gap-3 rounded-md focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        <Pair game={game} />
        <span className="min-w-0">
          <span className="block truncate text-sm font-semibold">{names}</span>
          <span className="text-muted-foreground block truncate text-xs">
            {gameName(game)} · {paceLabel(game)}
            {when ? ` · ${when}` : ''}
          </span>
          <span
            className={
              myMove
                ? 'text-primary block text-sm font-medium'
                : 'text-muted-foreground block text-sm'
            }
          >
            {statusLine(game)}
          </span>
        </span>
      </Link>
      {game.status === 'invited' && opponent ? (
        <span className="flex gap-2">
          {invitedMe ? (
            <Button
              size="sm"
              disabled={accept.isPending || refuse.isPending}
              aria-label={`Accept ${opponent.user.name}’s invitation`}
              onClick={() => accept.mutate(game.id)}
            >
              Accept
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            disabled={accept.isPending || refuse.isPending}
            aria-label={
              invitedMe
                ? `Decline ${opponent.user.name}’s invitation`
                : `Take back the invitation to ${opponent.user.name}`
            }
            onClick={() => refuse.mutate(game.id)}
          >
            {invitedMe ? 'Decline' : 'Take back'}
          </Button>
        </span>
      ) : null}
    </li>
  );
}

function Section({ title, games }: { title: string; games: GameSummary[] }) {
  if (games.length === 0) return null;
  return (
    <section aria-label={title} className="bg-card rounded-xl border">
      <h2 className="border-b px-4 py-3 text-sm font-semibold">{title}</h2>
      <ul className="divide-y">
        {games.map((game) => (
          <GameRow key={game.id} game={game} />
        ))}
      </ul>
    </section>
  );
}

/** Whose move it is decides the order: what waits for the viewer comes first. */
const mineFirst = (a: GameSummary, b: GameSummary): number =>
  Number(b.turn === b.mySeat) - Number(a.turn === a.mySeat);

/**
 * `/games` (ADR 0032): the invitations that wait, the games the member is playing with "your
 * move" first, games of others to watch, and what was played. Kept current by the socket.
 */
export function GamesPage() {
  usePageTitle('Games');
  useGamesLive();
  const open = useOpenGames();
  const watch = useWatchableGames();
  const finished = useFinishedGames();
  const [inviting, setInviting] = useState(false);
  const sentinelRef = useInfiniteScroll({
    enabled: finished.hasNextPage && !finished.isFetchingNextPage,
    onReachEnd: () => void finished.fetchNextPage(),
  });

  const mine = open.data?.items ?? [];
  const invitations = mine.filter((game) => game.status === 'invited');
  const playing = mine.filter((game) => game.status === 'active').toSorted(mineFirst);
  const watchable = watch.data?.items ?? [];
  const played = flattenPages(finished.data);
  const nothing =
    mine.length === 0 && watchable.length === 0 && played.length === 0 && !finished.isPending;

  return (
    <div className="space-y-4">
      <div className="bg-card flex flex-wrap items-center gap-3 rounded-xl border p-4">
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-bold">Games</h1>
          <p className="text-muted-foreground text-sm">
            Chess with the people here: a move when you have a moment, or live with a clock.
          </p>
        </div>
        <Button onClick={() => setInviting(true)}>
          <ChessKnightIcon aria-hidden="true" /> Invite someone
        </Button>
      </div>

      {/* Played alone, in the browser: always there, whatever the chess lists hold. */}
      <Link
        to="/games/sudoku"
        className="bg-card hover:bg-accent/50 focus-visible:outline-ring flex items-center gap-3 rounded-xl border p-4 focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        <Grid3x3Icon className="text-primary size-8 shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1">
          <span className="block font-semibold">Sudoku</span>
          <span className="text-muted-foreground block text-sm">
            On your own: four levels, a new puzzle every game.
          </span>
        </span>
        <ChevronRightIcon className="text-muted-foreground size-5 shrink-0" aria-hidden="true" />
      </Link>

      {open.isPending ? (
        <div className="space-y-2" aria-hidden="true">
          <Skeleton className="h-20 w-full rounded-xl" />
          <Skeleton className="h-20 w-full rounded-xl" />
        </div>
      ) : open.isError ? (
        <ErrorState message="Could not load your games." onRetry={() => void open.refetch()} />
      ) : nothing ? (
        <EmptyState
          icon={ChessKnightIcon}
          title="No games yet"
          description="Invite someone to a game of chess. They answer when they see it, and you play at the pace you chose."
        />
      ) : (
        <>
          <Section title="Invitations" games={invitations} />
          <Section title="Your games" games={playing} />
          {watchable.length > 0 ? (
            <section aria-label="Games to watch" className="bg-card rounded-xl border">
              <h2 className="flex items-center gap-2 border-b px-4 py-3 text-sm font-semibold">
                <EyeIcon className="text-muted-foreground size-4" aria-hidden="true" />
                Games to watch
              </h2>
              <ul className="divide-y">
                {watchable.map((game) => (
                  <GameRow key={game.id} game={game} />
                ))}
              </ul>
            </section>
          ) : null}
          <Section title="Finished" games={played} />
          <div ref={sentinelRef} aria-hidden="true" />
        </>
      )}

      {inviting ? (
        <Suspense fallback={null}>
          <ChallengeDialog open onOpenChange={setInviting} />
        </Suspense>
      ) : null}
    </div>
  );
}
