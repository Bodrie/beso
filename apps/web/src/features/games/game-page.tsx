import { paceLabel } from '@beso/shared/games';
import { ChessKnightIcon, EyeIcon } from 'lucide-react';
import { Suspense, lazy } from 'react';
import { Link, useParams } from 'react-router';
import { EmptyState, ErrorState } from '@/components/empty-state';
import { Button, buttonVariants } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { acceptGame, refuseGame } from '@/lib/api/games';
import { isApiClientError } from '@/lib/api/client';
import { firstName } from '@/lib/names';
import { usePageTitle } from '@/lib/use-page-title';
import {
  VISIBILITY_LABELS,
  gameName,
  gameTitle,
  opponentOf,
  playerAt,
  statusLine,
} from './game-text';
import { useGame, useGameAction, useGamesLive } from './use-games';

// The board brings the rules of chess with it: loaded once there is a game to show.
const ChessTable = lazy(() => import('./chess-table'));

/**
 * `/games/:gameId` (ADR 0032): a game for its players and for whoever may watch it. The page
 * says what it is and where it stands, and offers the answer to an invitation; the board and
 * everything about playing is `ChessTable`. The socket has the game read again whenever it
 * changes.
 */
export function GamePage() {
  const { gameId = '' } = useParams();
  const query = useGame(gameId);
  useGamesLive(gameId);
  const game = query.data;
  usePageTitle(game ? `${gameName(game)}: ${gameTitle(game)}` : 'Game');
  const accept = useGameAction(acceptGame, { failed: 'Could not accept the invitation' });
  const refuse = useGameAction(refuseGame, { failed: 'Could not answer the invitation' });

  if (query.isPending) {
    return (
      <div className="space-y-4" aria-hidden="true">
        <Skeleton className="h-24 w-full rounded-xl" />
        <Skeleton className="aspect-square w-full max-w-xl rounded-xl" />
      </div>
    );
  }
  if (!game) {
    return isApiClientError(query.error) && query.error.status === 404 ? (
      <EmptyState
        icon={ChessKnightIcon}
        title="This game is not here"
        description="It may be between two members alone, or one of them has left BeSo."
        action={
          <Link to="/games" className={buttonVariants({ variant: 'outline' })}>
            All games
          </Link>
        }
      />
    ) : (
      <ErrorState message="Could not load the game." onRetry={() => void query.refetch()} />
    );
  }

  const opponent = opponentOf(game);
  const invitedMe =
    game.status === 'invited' &&
    game.mySeat !== null &&
    playerAt(game, game.mySeat).user.id !== game.createdById;
  const invitedByMe = game.status === 'invited' && game.mySeat !== null && !invitedMe;
  const answering = accept.isPending || refuse.isPending;

  return (
    <div className="space-y-4">
      <div className="bg-card space-y-2 rounded-xl border p-4">
        <div className="flex flex-wrap items-start gap-3">
          <div className="min-w-0 flex-1">
            <h1 className="text-xl font-bold">
              {gameName(game)}: {gameTitle(game)}
            </h1>
            <p className="text-muted-foreground text-sm">
              {paceLabel(game)} · {VISIBILITY_LABELS[game.visibility]} can watch
            </p>
          </div>
          {game.watchers > 0 ? (
            <p className="text-muted-foreground flex items-center gap-1.5 text-sm">
              <EyeIcon className="size-4" aria-hidden="true" />
              {game.watchers} watching
            </p>
          ) : null}
        </div>
        {/* Where the game stands, said again whenever it changes. */}
        <output className="block font-medium">{statusLine(game)}</output>
        {invitedMe && opponent ? (
          <div className="flex flex-wrap gap-2 pt-1">
            <Button disabled={answering} onClick={() => accept.mutate(game.id)}>
              Accept and play
            </Button>
            <Button variant="outline" disabled={answering} onClick={() => refuse.mutate(game.id)}>
              Decline
            </Button>
          </div>
        ) : null}
        {invitedByMe && opponent ? (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <p className="text-muted-foreground min-w-0 flex-1 text-sm">
              {firstName(opponent.user.name)} has not answered yet. The game starts when they
              accept.
            </p>
            <Button variant="outline" disabled={answering} onClick={() => refuse.mutate(game.id)}>
              Take the invitation back
            </Button>
          </div>
        ) : null}
      </div>

      <Suspense fallback={<Skeleton className="aspect-square w-full max-w-xl rounded-xl" />}>
        <ChessTable game={game} receivedAt={query.dataUpdatedAt} />
      </Suspense>
    </div>
  );
}
