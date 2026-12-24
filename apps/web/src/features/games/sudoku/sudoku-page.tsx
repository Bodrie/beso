import { cn } from 'cn';
import {
  ArrowLeftIcon,
  EraserIcon,
  LightbulbIcon,
  PencilIcon,
  TimerIcon,
  TrophyIcon,
  Undo2Icon,
} from 'lucide-react';
import { type Dispatch, useEffect, useId, useMemo, useReducer, useState } from 'react';
import { Link } from 'react-router';
import { Button } from '@/components/ui/button';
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
import { useCurrentUser } from '@/features/auth/current-user';
import { usePageTitle } from '@/lib/use-page-title';
import { DIFFICULTIES, DIFFICULTY_LABELS, type Difficulty, formatClock, generate } from './sudoku';
import { SudokuBoard } from './sudoku-board';
import {
  type SudokuAction,
  type SudokuGame,
  isGiven,
  newGame,
  placed,
  sudokuReducer,
} from './sudoku-state';
import { type BestTimes, loadSudoku, saveSudoku } from './sudoku-storage';

const freshSeed = () => crypto.getRandomValues(new Uint32Array(1))[0] ?? Date.now();

const startGame = (difficulty: Difficulty): SudokuGame =>
  newGame(generate(difficulty, freshSeed()));

const firstOpen = (game: SudokuGame) =>
  Math.max(
    0,
    game.values.findIndex((value) => value === 0),
  );

/** Adds the time between ticks while the game runs, and only while the page is in sight. */
function useClock(running: boolean, dispatch: Dispatch<SudokuAction>) {
  useEffect(() => {
    if (!running) return undefined;
    let last = performance.now();
    const id = window.setInterval(() => {
      const now = performance.now();
      if (document.visibilityState === 'visible') dispatch({ type: 'tick', ms: now - last });
      last = now;
    }, 1000);
    return () => window.clearInterval(id);
  }, [running, dispatch]);
}

/**
 * `/games/sudoku` (2026-12-23): Sudoku on one's own, entirely in the browser. A new puzzle for
 * every game at one of four levels, a timer that rests while the page is out of sight, pencil
 * notes, undo and hints; the game in progress and the best time of each level (without hints)
 * are kept on this device.
 */
export function SudokuPage() {
  usePageTitle('Sudoku');
  const me = useCurrentUser();
  const [stored] = useState(() => loadSudoku(me.id));
  const [game, dispatch] = useReducer(sudokuReducer, undefined, () =>
    stored.game ? stored.game : startGame('easy'),
  );
  const [best, setBest] = useState<BestTimes>(stored.best);
  const [selected, setSelected] = useState(() => firstOpen(game));
  const [noting, setNoting] = useState(false);
  const [level, setLevel] = useState<Difficulty>(game.difficulty);
  const [confirming, setConfirming] = useState(false);
  const levelId = useId();

  useClock(!game.solved, dispatch);
  // A solve without hints may be the level's best: worked out here, kept with the next game.
  const record = best[game.difficulty];
  const newBest =
    game.solved && game.hints === 0 && (record === undefined || game.elapsedMs <= record);
  const bestNow = useMemo(
    () => (newBest ? { ...best, [game.difficulty]: game.elapsedMs } : best),
    [newBest, best, game.difficulty, game.elapsedMs],
  );
  useEffect(() => saveSudoku(me.id, game, bestNow), [me.id, game, bestNow]);

  const begin = (difficulty: Difficulty) => {
    setBest(bestNow);
    const next = startGame(difficulty);
    dispatch({ type: 'start', game: next });
    setSelected(firstOpen(next));
    setNoting(false);
  };
  // A game under way is only thrown away when the player says so.
  const askToBegin = () => {
    if (!game.solved && game.history.length > 0) setConfirming(true);
    else begin(level);
  };

  const enter = (digit: number) =>
    dispatch({ type: 'enter', index: selected, digit, note: noting });
  const counts = placed(game);
  const chosenOpen = !isGiven(game, selected) && !game.solved;

  return (
    <div className="space-y-4">
      <div className="bg-card flex flex-wrap items-center gap-3 rounded-xl border p-4">
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-bold">Sudoku</h1>
          <p className="text-muted-foreground text-sm">
            Fill the grid so every row, column and box holds 1 to 9 once.
          </p>
        </div>
        <Button asChild variant="ghost" size="sm">
          <Link to="/games">
            <ArrowLeftIcon aria-hidden="true" /> Games
          </Link>
        </Button>
      </div>

      <div className="bg-card space-y-4 rounded-xl border p-4">
        <div className="flex flex-wrap items-end gap-2">
          <div className="space-y-1.5">
            <label htmlFor={levelId} className="text-sm font-medium">
              Level
            </label>
            <select
              id={levelId}
              value={level}
              onChange={(event) =>
                setLevel(DIFFICULTIES.find((value) => value === event.target.value) ?? 'easy')
              }
              className="border-input dark:bg-input/30 focus-visible:border-ring focus-visible:ring-ring/50 block h-9 rounded-md border bg-transparent px-3 text-base shadow-xs outline-none focus-visible:ring-[3px] md:pointer-fine:text-sm"
            >
              {DIFFICULTIES.map((value) => (
                <option key={value} value={value}>
                  {DIFFICULTY_LABELS[value]}
                </option>
              ))}
            </select>
          </div>
          <Button onClick={askToBegin}>New game</Button>
          <p className="text-muted-foreground ml-auto flex items-center gap-3 text-sm tabular-nums">
            <span>{DIFFICULTY_LABELS[game.difficulty]}</span>
            <span className="flex items-center gap-1">
              <TimerIcon className="size-4" aria-hidden="true" />
              <span className="sr-only">Time </span>
              {formatClock(game.elapsedMs)}
            </span>
            {game.hints > 0 ? (
              <span>{game.hints === 1 ? '1 hint' : `${game.hints} hints`}</span>
            ) : null}
          </p>
        </div>

        {/* Said once when the last digit goes in; the card below stays for the eye. */}
        <output className="sr-only">
          {game.solved ? `Solved in ${formatClock(game.elapsedMs)}` : ''}
        </output>
        {game.solved ? (
          <div className="bg-primary/10 flex flex-wrap items-center gap-3 rounded-lg p-3">
            <TrophyIcon className="text-primary size-6 shrink-0" aria-hidden="true" />
            <div className="min-w-0 flex-1 text-sm">
              <p className="font-semibold">
                Solved in {formatClock(game.elapsedMs)} ({DIFFICULTY_LABELS[game.difficulty]})
              </p>
              <p className="text-muted-foreground">
                {game.hints > 0
                  ? `With ${game.hints === 1 ? '1 hint' : `${game.hints} hints`}: best times count games without.`
                  : newBest
                    ? 'Your best time at this level.'
                    : record !== undefined
                      ? `Your best at this level: ${formatClock(record)}.`
                      : null}
              </p>
            </div>
            <Button onClick={() => begin(level)}>Play again</Button>
          </div>
        ) : null}

        <div className="mx-auto w-full max-w-md space-y-3">
          <SudokuBoard
            game={game}
            selected={selected}
            onSelect={setSelected}
            onDigit={enter}
            onErase={() => dispatch({ type: 'erase', index: selected })}
            onUndo={() => dispatch({ type: 'undo' })}
            onToggleNotes={() => setNoting((on) => !on)}
          />

          <fieldset className="grid min-w-0 grid-cols-9 gap-1">
            <legend className="sr-only">Digits</legend>
            {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((digit) => {
              const left = 9 - (counts[digit] ?? 0);
              return (
                <Button
                  key={digit}
                  variant="outline"
                  className="h-12 flex-col gap-0 px-0 text-lg tabular-nums"
                  disabled={!chosenOpen || (left <= 0 && !noting)}
                  aria-label={`${digit}, ${left} left`}
                  onClick={() => enter(digit)}
                >
                  {digit}
                  {/* How many are still to place: drawn, the name says it in words. */}
                  <span
                    aria-hidden="true"
                    data-left={left > 0 ? left : undefined}
                    className="text-muted-foreground text-[0.625rem] leading-none before:content-[attr(data-left)]"
                  />
                </Button>
              );
            })}
          </fieldset>

          <div className="grid grid-cols-4 gap-2">
            <Button
              variant="outline"
              disabled={game.solved || game.history.length === 0}
              onClick={() => dispatch({ type: 'undo' })}
            >
              <Undo2Icon aria-hidden="true" /> Undo
            </Button>
            <Button
              variant="outline"
              disabled={!chosenOpen}
              onClick={() => dispatch({ type: 'erase', index: selected })}
            >
              <EraserIcon aria-hidden="true" /> Erase
            </Button>
            <Button
              variant="outline"
              aria-pressed={noting}
              disabled={game.solved}
              className={cn(noting && 'bg-primary/15 text-primary border-primary/40')}
              onClick={() => setNoting((on) => !on)}
            >
              <PencilIcon aria-hidden="true" /> Notes
            </Button>
            <Button
              variant="outline"
              disabled={game.solved}
              onClick={() => dispatch({ type: 'hint', index: selected })}
            >
              <LightbulbIcon aria-hidden="true" /> Hint
            </Button>
          </div>
          <p className="text-muted-foreground text-center text-xs">
            On a keyboard: arrows to move, 1–9 to write, Backspace to clear, N for notes.
          </p>
        </div>
      </div>

      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Start a new game?</AlertDialogTitle>
            <AlertDialogDescription>
              This puzzle and its time are not kept once a new one starts.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep playing</AlertDialogCancel>
            <AlertDialogAction onClick={() => begin(level)}>New game</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
