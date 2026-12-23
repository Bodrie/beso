import { cn } from 'cn';
import { type KeyboardEvent, useMemo, useRef } from 'react';
import { PEERS, clashes, digitsOf } from './sudoku';
import { type SudokuGame, isGiven } from './sudoku-state';

type SudokuBoardProps = {
  game: SudokuGame;
  selected: number;
  onSelect: (index: number) => void;
  onDigit: (digit: number) => void;
  onErase: () => void;
  onUndo: () => void;
  onToggleNotes: () => void;
};

/** The cells, row by row: their places never change, so each is its own key. */
const CELLS = Array.from({ length: 81 }, (_, index) => index);

const STEP: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/** "Row 2, column 7, 5, given" or "Row 1, column 1, empty, notes 2 8": what a cell says. */
function cellName(game: SudokuGame, index: number, clash: boolean): string {
  const value = game.values[index] ?? 0;
  const notes = value === 0 ? digitsOf(game.notes[index] ?? 0) : [];
  return [
    `Row ${Math.floor(index / 9) + 1}, column ${(index % 9) + 1}`,
    value === 0 ? 'empty' : String(value),
    isGiven(game, index) ? 'given' : null,
    clash ? 'clashes' : null,
    notes.length > 0 ? `notes ${notes.join(' ')}` : null,
  ]
    .filter(Boolean)
    .join(', ');
}

/**
 * The 9×9 grid (2026-12-23), built as the chess board is: one button per cell, named for what
 * it holds, one of them in the tab order and the arrow keys to walk. On a cell, 1–9 write a
 * digit, Backspace, Delete or 0 clear it, N switches notes and Ctrl+Z takes back a move. The
 * chosen cell's row, column and box are tinted, as is every cell with its digit; a digit that
 * repeats in a unit is red. Notes are drawn, not written: as text they would be words of the
 * button that its name does not read as (WCAG 2.5.3), so they are generated content.
 */
export function SudokuBoard({
  game,
  selected,
  onSelect,
  onDigit,
  onErase,
  onUndo,
  onToggleNotes,
}: SudokuBoardProps) {
  const board = useRef<HTMLElement>(null);
  const clashing = useMemo(() => clashes(game.values), [game.values]);
  const near = new Set(PEERS[selected]);
  const chosenDigit = game.values[selected] ?? 0;

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const by = STEP[event.key];
    if (by) {
      const column = (selected % 9) + by[0];
      const row = Math.floor(selected / 9) + by[1];
      if (column < 0 || column > 8 || row < 0 || row > 8) return;
      event.preventDefault();
      const next = row * 9 + column;
      onSelect(next);
      board.current?.querySelector<HTMLElement>(`[data-cell="${next}"]`)?.focus();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      onUndo();
    } else if (/^[1-9]$/.test(event.key) && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      onDigit(Number(event.key));
    } else if (event.key === 'Backspace' || event.key === 'Delete' || event.key === '0') {
      event.preventDefault();
      onErase();
    } else if (event.key === 'n' || event.key === 'N') {
      event.preventDefault();
      onToggleNotes();
    }
  };

  return (
    <section
      ref={board}
      aria-label="Sudoku grid"
      className="border-foreground/70 bg-card grid aspect-square w-full grid-cols-9 overflow-hidden rounded-lg border-2 select-none"
    >
      {CELLS.map((index) => {
        const value = game.values[index] ?? 0;
        const row = Math.floor(index / 9);
        const column = index % 9;
        const given = isGiven(game, index);
        const clash = clashing.has(index);
        const notes = value === 0 ? (game.notes[index] ?? 0) : 0;
        return (
          <button
            key={index}
            type="button"
            data-cell={index}
            aria-label={cellName(game, index, clash)}
            tabIndex={selected === index ? 0 : -1}
            onFocus={() => onSelect(index)}
            onClick={() => onSelect(index)}
            onKeyDown={onKeyDown}
            className={cn(
              'focus-visible:outline-ring relative flex aspect-square items-center justify-center text-xl tabular-nums focus-visible:z-10 focus-visible:outline-3 focus-visible:-outline-offset-3 sm:text-2xl',
              // Thin lines between cells, the thick ones around each box.
              column < 8 && 'border-border border-r',
              row < 8 && 'border-border border-b',
              (column === 2 || column === 5) && 'border-r-foreground/70 border-r-2',
              (row === 2 || row === 5) && 'border-b-foreground/70 border-b-2',
              selected === index
                ? 'bg-primary/30'
                : chosenDigit !== 0 && value === chosenDigit
                  ? 'bg-primary/20'
                  : near.has(index)
                    ? 'bg-muted'
                    : null,
              clash && !given && 'bg-destructive/15',
              given ? 'text-foreground font-semibold' : 'text-primary',
              clash && 'text-destructive',
            )}
          >
            {value !== 0 ? value : null}
            {notes !== 0 ? (
              <span
                aria-hidden="true"
                className="text-muted-foreground absolute inset-0.5 grid grid-cols-3 grid-rows-3 text-[0.6rem] leading-none sm:text-xs"
              >
                {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((digit) => (
                  <span
                    key={digit}
                    data-note={notes & (1 << digit) ? digit : undefined}
                    className="flex items-center justify-center before:content-[attr(data-note)]"
                  />
                ))}
              </span>
            ) : null}
          </button>
        );
      })}
    </section>
  );
}
