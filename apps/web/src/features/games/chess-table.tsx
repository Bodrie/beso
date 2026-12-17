import { CHESS_START, chessPgn, chessRules, chessSteps, chessView } from '@beso/shared/chess';
import { type Game, type Seat, clockAt, otherSeat } from '@beso/shared/games';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { cn } from 'cn';
import {
  ChevronFirstIcon,
  ChevronLastIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  DownloadIcon,
  FlagIcon,
  HandshakeIcon,
  RepeatIcon,
  RotateCcwIcon,
} from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useId, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { UserAvatar } from '@/components/user-avatar';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button, buttonVariants } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { isApiClientError } from '@/lib/api/client';
import {
  askRematch,
  claimTimeout,
  clearDraw,
  offerDraw,
  playMove,
  resignGame,
} from '@/lib/api/games';
import { saveTextFile } from '@/lib/download';
import { formatTimeLeft } from '@/lib/format';
import { firstName } from '@/lib/names';
import { queryKeys } from '@/lib/query-keys';
import { ChessBoard } from './chess-board';
import { SEAT_NAMES, formatClock, opponentOf, playerAt } from './game-text';
import { receiveGame, useGameAction } from './use-games';

const PROMOTIONS = [
  { piece: 'q', label: 'Queen' },
  { piece: 'r', label: 'Rook' },
  { piece: 'b', label: 'Bishop' },
  { piece: 'n', label: 'Knight' },
] as const;
const COUNTS_FROM_MOVES = 2;

/**
 * The time on a live clock, counted down in the browser from what the server keeps: `offset`
 * is how far this device's clock is from the server's, so a clock that is wrong here still
 * shows the right time. Ticks only while it is this seat's clock that runs.
 */
function useClock(game: Game, seat: Seat, offset: number): number | null {
  const { clocks, turn, status } = game;
  const running = status === 'active' && turn === seat && clocks?.runningSince != null;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return undefined;
    // At once (the state may be from long before this clock started), then four times a second.
    const first = setTimeout(() => setNow(Date.now()), 0);
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [running]);
  if (!clocks) return null;
  return clockAt(clocks, seat, status === 'active' ? turn : null, now + offset);
}

function PlayerBar({ game, seat, offset }: { game: Game; seat: Seat; offset: number }) {
  const player = playerAt(game, seat);
  const left = useClock(game, seat, offset);
  const toMove = game.status === 'active' && game.turn === seat;
  return (
    <div className="flex items-center gap-3">
      <Link
        to={`/u/${player.user.username}`}
        className="focus-visible:outline-ring flex min-w-0 flex-1 items-center gap-2 rounded-md focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        <UserAvatar user={player.user} size="md" />
        <span className="min-w-0">
          <span className="block truncate text-sm font-semibold">{player.user.name}</span>
          <span className="text-muted-foreground block text-xs">
            {SEAT_NAMES[seat]}
            {game.mySeat === seat ? ' · you' : ''}
          </span>
        </span>
      </Link>
      {left === null ? null : (
        <span
          role="timer"
          aria-label={`${SEAT_NAMES[seat]}’s clock`}
          className={cn(
            'rounded-md px-2.5 py-1 font-mono text-lg tabular-nums',
            toMove ? 'bg-primary text-primary-foreground' : 'bg-muted text-foreground',
          )}
        >
          {formatClock(left)}
        </span>
      )}
    </div>
  );
}

type ChessTableProps = {
  game: Game;
  /** When this copy of the game arrived, by this device's clock. */
  receivedAt: number;
};

/**
 * A game of chess as its page shows it (ADR 0032): the two players with their clocks, the
 * board, a field for a move typed in notation, the record as a table that can be walked back
 * through, and what a player may do about the game (a draw, a resignation, a rematch). The
 * rules are the same ones the server referees with: a move is judged here first, shown at
 * once, then sent; what the server answers is what stays.
 */
export default function ChessTable({ game, receivedAt }: ChessTableProps) {
  const queryClient = useQueryClient();
  const moveFieldId = useId();
  const moveErrorId = useId();
  const notations = useMemo(() => game.moves.map((move) => move.notation), [game.moves]);
  const steps = useMemo(() => chessSteps(notations), [notations]);
  const view = useMemo(() => chessView(game.position), [game.position]);
  /** How many moves the board shows while looking back; null is the game as it stands. */
  const [looking, setLooking] = useState<number | null>(null);
  const [flipped, setFlipped] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [promoting, setPromoting] = useState<{ from: string; to: string } | null>(null);
  const [typed, setTyped] = useState('');
  const [typedError, setTypedError] = useState<string | null>(null);
  const [resigning, setResigning] = useState(false);

  const { mySeat } = game;
  const playing = game.status === 'active' && mySeat !== null;
  const shown = Math.min(looking ?? game.moveCount, steps.length);
  const position = shown === 0 ? CHESS_START : (steps[shown - 1]?.position ?? game.position);
  const lastStep = shown > 0 ? steps[shown - 1] : undefined;
  const canMove = playing && game.turn === mySeat && looking === null;
  const opponent = opponentOf(game);
  const offset = game.clocks ? Date.parse(game.clocks.asOf) - receivedAt : 0;
  const bottom: Seat = (mySeat === 1) !== flipped ? 1 : 0;

  const play = useMutation({
    mutationFn: ({ ply, move }: { ply: number; move: string }) => playMove(game.id, ply, move),
    onSuccess: (next) => receiveGame(queryClient, next),
    onError: (error) => {
      toast.error(
        isApiClientError(error) ? (error.fields.move ?? error.message) : 'Could not play the move',
      );
      // What was shown at once is taken back by reading the game as it is.
      void queryClient.invalidateQueries({ queryKey: queryKeys.games.detail(game.id) });
    },
  });

  /**
   * Plays a move given by its squares or in notation. Judged here first, so a move that cannot
   * be played never leaves and its reason comes back; one that can is on the board at once.
   */
  const attempt = (move: string): string | null => {
    if (!canMove || mySeat === null) return 'It is not your move';
    const played = chessRules.play({ position: game.position, moves: notations }, move, mySeat);
    if (!played.ok) return played.error;
    queryClient.setQueryData<Game>(
      queryKeys.games.detail(game.id),
      (current) =>
        current && {
          ...current,
          position: played.position,
          moveCount: current.moveCount + 1,
          turn: played.end ? null : otherSeat(mySeat),
          status: played.end ? 'finished' : current.status,
          result: played.end,
          drawOfferedBy: current.drawOfferedBy === mySeat ? mySeat : null,
          moves: [
            ...current.moves,
            {
              ply: current.moveCount,
              seat: mySeat,
              notation: played.notation,
              spentMs: null,
              at: new Date().toISOString(),
            },
          ],
        },
    );
    play.mutate({ ply: game.moveCount, move });
    setSelected(null);
    return null;
  };

  /** A move by its two squares; a pawn reaching the last rank first asks which piece. */
  const carry = (from: string, to: string) => {
    setSelected(null);
    if (!canMove || !view.targets.get(from)?.includes(to)) return;
    if (view.promotions.has(`${from}${to}`)) {
      setPromoting({ from, to });
      return;
    }
    const refused = attempt(`${from}${to}`);
    if (refused) toast.error(refused);
  };
  const onSquare = (square: string) => {
    if (!canMove) return;
    if (selected && selected !== square && view.targets.get(selected)?.includes(square)) {
      carry(selected, square);
      return;
    }
    setSelected(selected !== square && view.targets.has(square) ? square : null);
  };

  const submitTyped = (event: FormEvent) => {
    event.preventDefault();
    const move = typed.trim();
    if (move.length === 0) return;
    const refused = attempt(move);
    setTypedError(refused);
    if (!refused) setTyped('');
  };

  // The clock of the player to move ran out: a player says so, and the server's times decide.
  const claim = useGameAction(claimTimeout, { failed: 'Could not settle the clock' });
  const { mutate: claimNow } = claim;
  const { deadlineAt, id: gameId } = game;
  useEffect(() => {
    if (!playing || deadlineAt === null) return undefined;
    const wait = Date.parse(deadlineAt) - (Date.now() + offset);
    const timer = setTimeout(() => claimNow(gameId), Math.max(0, wait) + 400);
    return () => clearTimeout(timer);
  }, [playing, deadlineAt, offset, gameId, claimNow]);

  const resign = useGameAction(resignGame, { failed: 'Could not resign' });
  const draw = useGameAction(offerDraw, { failed: 'Could not offer a draw' });
  const noDraw = useGameAction(clearDraw, { failed: 'Could not answer the offer' });
  const navigate = useNavigate();
  // The rematch is a game of its own: asking for it leads to its page.
  const rematch = useGameAction(askRematch, {
    failed: 'Could not offer a rematch',
    onDone: (next) => void navigate(`/games/${next.id}`),
  });

  const savePgn = useCallback(() => {
    saveTextFile(
      `beso-chess-${game.id.slice(0, 8)}.pgn`,
      chessPgn({
        white: game.players[0].user.name,
        black: game.players[1].user.name,
        startedAt: game.startedAt,
        moves: game.moves,
        result: game.result,
        site: `${window.location.origin}/games/${game.id}`,
      }),
      'application/x-chess-pgn',
    );
  }, [game]);

  const movable = useMemo(
    () => new Set<string>(canMove ? view.targets.keys() : []),
    [canMove, view.targets],
  );
  const targets = selected ? (view.targets.get(selected) ?? []) : [];
  const lastWords = lastStep
    ? `${SEAT_NAMES[(shown - 1) % 2 === 0 ? 0 : 1]} played ${lastStep.san}`
    : 'No move yet';
  const walk = (to: number) => setLooking(to >= game.moveCount ? null : Math.max(0, to));
  const rows = Array.from({ length: Math.ceil(steps.length / 2) }, (_, index) => index);
  const early = game.moveCount < COUNTS_FROM_MOVES;

  return (
    <div className="space-y-4">
      {/* The board is as wide as the column lets it, up to a size a hand can still cross. */}
      <div className="bg-card rounded-xl border p-3 sm:p-4">
        <div className="mx-auto max-w-[34rem] space-y-3">
          <PlayerBar game={game} seat={otherSeat(bottom)} offset={offset} />
          <ChessBoard
            position={position}
            orientation={bottom}
            movable={movable}
            selected={selected}
            targets={targets}
            lastMove={lastStep ? { from: lastStep.from, to: lastStep.to } : null}
            checked={looking === null ? view.checked : null}
            onSquare={onSquare}
            onCarry={carry}
          />
          <PlayerBar game={game} seat={bottom} offset={offset} />
          {/* What just happened on the board, for whoever does not see it. */}
          <output className="sr-only">
            {lastWords}
            {looking === null && view.check && game.status === 'active' ? ', check' : ''}
          </output>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => setFlipped((value) => !value)}>
              <RotateCcwIcon aria-hidden="true" /> Turn the board
            </Button>
            {game.moves.length > 0 ? (
              <Button variant="outline" size="sm" onClick={savePgn}>
                <DownloadIcon aria-hidden="true" /> Download PGN
              </Button>
            ) : null}
            {game.clocks && game.status === 'active' && game.clocks.runningSince === null ? (
              <p className="text-muted-foreground text-xs">
                A clock starts once its player has made a first move.
              </p>
            ) : null}
            {game.mode === 'correspondence' && game.status === 'active' && game.deadlineAt ? (
              <p className="text-muted-foreground text-xs">
                {formatTimeLeft(game.deadlineAt)} for this move
              </p>
            ) : null}
          </div>
        </div>
      </div>

      <div className="space-y-4">
        {playing ? (
          <div className="bg-card space-y-3 rounded-xl border p-4">
            <form className="space-y-1.5" onSubmit={submitTyped}>
              <Label htmlFor={moveFieldId}>Your move, in notation</Label>
              <div className="flex gap-2">
                <Input
                  id={moveFieldId}
                  value={typed}
                  placeholder="Nf3"
                  autoComplete="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  maxLength={12}
                  disabled={!canMove}
                  aria-invalid={typedError ? true : undefined}
                  aria-describedby={moveErrorId}
                  onChange={(event) => {
                    setTyped(event.target.value);
                    setTypedError(null);
                  }}
                />
                <Button type="submit" disabled={!canMove || typed.trim().length === 0}>
                  Play
                </Button>
              </div>
              <p id={moveErrorId} className="text-xs">
                {typedError ? (
                  <span className="text-destructive">{typedError}</span>
                ) : (
                  <span className="text-muted-foreground">
                    {canMove
                      ? 'Or move a piece on the board. For example e4, Nf3, exd5 or O-O.'
                      : looking === null
                        ? `Waiting for ${opponent ? firstName(opponent.user.name) : 'the other player'}.`
                        : 'Go back to the game to move.'}
                  </span>
                )}
              </p>
            </form>

            {game.drawOfferedBy !== null && game.drawOfferedBy !== mySeat && opponent ? (
              <div className="bg-accent text-accent-foreground flex flex-wrap items-center gap-2 rounded-lg p-3 text-sm">
                <span className="min-w-0 flex-1">
                  {firstName(opponent.user.name)} offers a draw.
                </span>
                <Button size="sm" disabled={draw.isPending} onClick={() => draw.mutate(game.id)}>
                  Accept the draw
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={noDraw.isPending}
                  onClick={() => noDraw.mutate(game.id)}
                >
                  Decline
                </Button>
              </div>
            ) : null}
            <div className="flex flex-wrap gap-2">
              {game.drawOfferedBy === mySeat ? (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={noDraw.isPending}
                  onClick={() => noDraw.mutate(game.id)}
                >
                  <HandshakeIcon aria-hidden="true" /> Take back the draw offer
                </Button>
              ) : game.drawOfferedBy === null ? (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={early || draw.isPending}
                  onClick={() => draw.mutate(game.id)}
                >
                  <HandshakeIcon aria-hidden="true" /> Offer a draw
                </Button>
              ) : null}
              <Button variant="outline" size="sm" onClick={() => setResigning(true)}>
                <FlagIcon aria-hidden="true" /> {early ? 'Call it off' : 'Resign'}
              </Button>
            </div>
          </div>
        ) : null}

        {game.status === 'finished' && mySeat !== null ? (
          <div className="bg-card flex flex-wrap items-center gap-2 rounded-xl border p-4">
            {game.rematchId ? (
              <Link to={`/games/${game.rematchId}`} className={buttonVariants({ size: 'sm' })}>
                <RepeatIcon aria-hidden="true" /> Go to the rematch
              </Link>
            ) : (
              <Button
                size="sm"
                disabled={rematch.isPending}
                onClick={() => rematch.mutate(game.id)}
              >
                <RepeatIcon aria-hidden="true" /> Offer a rematch
              </Button>
            )}
            <p className="text-muted-foreground text-xs">The colours are swapped.</p>
          </div>
        ) : null}

        <div className="bg-card rounded-xl border">
          <div className="flex items-center gap-1 border-b px-3 py-2">
            <h2 className="min-w-0 flex-1 text-sm font-semibold">Moves</h2>
            <Button
              variant="ghost"
              size="icon"
              aria-label="First position"
              disabled={shown === 0}
              onClick={() => walk(0)}
            >
              <ChevronFirstIcon aria-hidden="true" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label="Previous move"
              disabled={shown === 0}
              onClick={() => walk(shown - 1)}
            >
              <ChevronLeftIcon aria-hidden="true" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label="Next move"
              disabled={looking === null}
              onClick={() => walk(shown + 1)}
            >
              <ChevronRightIcon aria-hidden="true" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label="Latest position"
              disabled={looking === null}
              onClick={() => setLooking(null)}
            >
              <ChevronLastIcon aria-hidden="true" />
            </Button>
          </div>
          {steps.length === 0 ? (
            <p className="text-muted-foreground px-4 py-6 text-center text-sm">No move yet.</p>
          ) : (
            <section
              aria-label="Moves"
              // Scrollable, so it must be reachable from the keyboard.
              tabIndex={0}
              className="max-h-80 overflow-y-auto"
            >
              <table className="w-full text-sm">
                <thead className="sr-only">
                  <tr>
                    <th scope="col">Move</th>
                    <th scope="col">White</th>
                    <th scope="col">Black</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row} className="even:bg-muted/40">
                      <th
                        scope="row"
                        className="text-muted-foreground w-10 px-3 py-1 text-right font-normal"
                      >
                        {row + 1}.
                      </th>
                      {[row * 2, row * 2 + 1].map((ply) => {
                        const step = steps[ply];
                        return (
                          <td key={ply} className="px-1 py-0.5">
                            {step ? (
                              <button
                                type="button"
                                aria-current={shown === ply + 1 ? 'step' : undefined}
                                onClick={() => walk(ply + 1)}
                                className="hover:bg-accent focus-visible:outline-ring aria-[current=step]:bg-primary aria-[current=step]:text-primary-foreground rounded px-2 py-0.5 font-mono focus-visible:outline-2"
                              >
                                {step.san}
                              </button>
                            ) : null}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}
          {looking === null ? null : (
            <div className="flex flex-wrap items-center gap-2 border-t px-3 py-2 text-sm">
              <span className="text-muted-foreground min-w-0 flex-1">
                Looking back: {shown === 0 ? 'the start' : `after move ${Math.ceil(shown / 2)}`}.
              </span>
              <Button size="sm" variant="outline" onClick={() => setLooking(null)}>
                Back to the game
              </Button>
            </div>
          )}
        </div>
      </div>

      <Dialog
        open={promoting !== null}
        onOpenChange={(open) => (open ? undefined : setPromoting(null))}
      >
        <DialogContent className="sm:max-w-xs">
          <DialogHeader>
            <DialogTitle>Promote the pawn</DialogTitle>
            <DialogDescription>Which piece should it become?</DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-2">
            {PROMOTIONS.map((option) => (
              <Button
                key={option.piece}
                variant="outline"
                onClick={() => {
                  const move = promoting ? `${promoting.from}${promoting.to}${option.piece}` : '';
                  setPromoting(null);
                  const refused = attempt(move);
                  if (refused) toast.error(refused);
                }}
              >
                {option.label}
              </Button>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      <AlertDialog open={resigning} onOpenChange={setResigning}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {early ? 'Call this game off?' : 'Resign this game?'}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {early
                ? 'It has not really begun, so it will not count for either of you.'
                : `${opponent ? firstName(opponent.user.name) : 'The other player'} wins the game.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep playing</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: 'destructive' })}
              onClick={() => resign.mutate(game.id)}
            >
              {early ? 'Call it off' : 'Resign'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
