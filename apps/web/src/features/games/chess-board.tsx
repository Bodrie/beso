import type { Seat } from '@beso/shared/games';
import { cn } from 'cn';
import {
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useRef,
  useState,
} from 'react';
import { defaultPieces } from 'react-chessboard';

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] as const;
const RANKS = ['8', '7', '6', '5', '4', '3', '2', '1'] as const;
const PIECE_NAMES: Record<string, string> = {
  p: 'pawn',
  n: 'knight',
  b: 'bishop',
  r: 'rook',
  q: 'queen',
  k: 'king',
};
/** A press that travels this far before it ends is a drag, not a tap. */
const DRAG_PX = 6;

/** What stands where, read from the first field of a FEN: `{ e1: 'wK', … }`. */
function piecesOf(position: string): Map<string, string> {
  const pieces = new Map<string, string>();
  for (const [row, rank] of (position.split(' ')[0] ?? '').split('/').entries()) {
    let column = 0;
    for (const symbol of rank) {
      const gap = Number(symbol);
      if (Number.isInteger(gap) && gap > 0) {
        column += gap;
      } else {
        const colour = symbol === symbol.toUpperCase() ? 'w' : 'b';
        pieces.set(`${FILES[column] ?? ''}${RANKS[row] ?? ''}`, `${colour}${symbol.toUpperCase()}`);
        column += 1;
      }
    }
  }
  return pieces;
}

/** "e2, white pawn", or the square alone when it is empty. */
const squareName = (square: string, piece: string | undefined): string =>
  piece
    ? `${square}, ${piece.startsWith('w') ? 'white' : 'black'} ${PIECE_NAMES[piece.charAt(1).toLowerCase()] ?? 'piece'}`
    : square;

type ChessBoardProps = {
  /** The position as a FEN. */
  position: string;
  /** Whose side is at the bottom. */
  orientation: Seat;
  /** The squares whose piece the viewer may move right now. */
  movable: ReadonlySet<string>;
  selected: string | null;
  /** Where the selected piece may go. */
  targets: readonly string[];
  lastMove: { from: string; to: string } | null;
  /** The square of a king in check. */
  checked: string | null;
  /** A square was pressed (a tap, a click, Enter or Space on it). */
  onSquare: (square: string) => void;
  /** A piece was carried from one square to another. */
  onCarry: (from: string, to: string) => void;
};

/**
 * A chess board anyone can use (ADR 0032): sixty-four buttons in reading order, each named by
 * its square and what stands on it, so a screen reader hears the position and the keyboard
 * plays (the arrows walk the board, Enter or Space picks a piece up and puts it down). A piece
 * can also be carried with a mouse, a finger or a pen. The board only shows and reports: what
 * is legal, and whose turn it is, is its owner's business. The drawings of the pieces are
 * react-chessboard's; its own board is not used, because it makes every piece a button without
 * a name.
 */
export function ChessBoard({
  position,
  orientation,
  movable,
  selected,
  targets,
  lastMove,
  checked,
  onSquare,
  onCarry,
}: ChessBoardProps) {
  const pieces = piecesOf(position);
  const files = orientation === 0 ? FILES : FILES.toReversed();
  const ranks = orientation === 0 ? RANKS : RANKS.toReversed();
  const squares = ranks.flatMap((rank) => files.map((file) => `${file}${rank}`));
  // One square is in the tab order at a time; the arrows move it.
  const [cursor, setCursor] = useState(orientation === 0 ? 'e2' : 'e7');
  // A press on a piece that may move: it becomes a carry once the pointer has travelled.
  const press = useRef<{ from: string; x: number; y: number; size: number; carrying: boolean }>(
    null,
  );
  const [pressing, setPressing] = useState(false);
  const [carried, setCarried] = useState<{
    from: string;
    x: number;
    y: number;
    size: number;
  } | null>(null);
  const afterCarry = useRef(false);
  const board = useRef<HTMLElement>(null);

  // The press ends wherever the pointer is let go, which may be far from where it began, so the
  // window is listened to while it lasts.
  useEffect(() => {
    if (!pressing) return undefined;
    const move = (event: PointerEvent) => {
      const current = press.current;
      if (!current) return;
      const travelled = Math.hypot(event.clientX - current.x, event.clientY - current.y);
      if (!current.carrying && travelled < DRAG_PX) return;
      current.carrying = true;
      setCarried({ from: current.from, x: event.clientX, y: event.clientY, size: current.size });
    };
    const stop = () => {
      press.current = null;
      setPressing(false);
      setCarried(null);
    };
    const end = (event: PointerEvent) => {
      const current = press.current;
      stop();
      if (!current?.carrying) return;
      // A click that follows the release belongs to the carry, not to the square under it.
      afterCarry.current = true;
      setTimeout(() => {
        afterCarry.current = false;
      }, 0);
      const under = document.elementFromPoint(event.clientX, event.clientY);
      const to = under?.closest<HTMLElement>('[data-square]')?.dataset.square;
      if (to && to !== current.from && board.current?.contains(under)) onCarry(current.from, to);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', stop);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', stop);
    };
  }, [pressing, onCarry]);

  const onPointerDown = (square: string) => (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (!movable.has(square) || (event.pointerType === 'mouse' && event.button !== 0)) return;
    press.current = {
      from: square,
      x: event.clientX,
      y: event.clientY,
      size: event.currentTarget.clientWidth,
      carrying: false,
    };
    setPressing(true);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const step: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    };
    const by = step[event.key];
    if (!by) return;
    const index = squares.indexOf(cursor);
    const column = (index % 8) + by[0];
    const row = Math.floor(index / 8) + by[1];
    if (column < 0 || column > 7 || row < 0 || row > 7) return;
    event.preventDefault();
    const next = squares[row * 8 + column];
    if (!next) return;
    setCursor(next);
    board.current?.querySelector<HTMLElement>(`[data-square="${next}"]`)?.focus();
  };

  const carriedPiece = carried ? pieces.get(carried.from) : undefined;

  return (
    <section
      ref={board}
      aria-label={`Chess board, ${orientation === 0 ? 'white' : 'black'} at the bottom`}
      className="border-border relative grid aspect-square w-full grid-cols-8 overflow-hidden rounded-lg border select-none"
    >
      {squares.map((square, index) => {
        const piece = pieces.get(square);
        const light = (Math.floor(index / 8) + (index % 8)) % 2 === 0;
        const target = targets.includes(square);
        const marked = lastMove?.from === square || lastMove?.to === square;
        const draw = piece ? defaultPieces[piece] : undefined;
        return (
          <button
            key={square}
            type="button"
            data-square={square}
            data-target={target || undefined}
            aria-label={squareName(square, piece)}
            aria-pressed={selected === square ? true : undefined}
            tabIndex={cursor === square ? 0 : -1}
            onFocus={() => setCursor(square)}
            onClick={() => {
              if (afterCarry.current) return;
              onSquare(square);
            }}
            onPointerDown={onPointerDown(square)}
            onKeyDown={onKeyDown}
            className={cn(
              'focus-visible:outline-ring relative aspect-square focus-visible:z-10 focus-visible:outline-3 focus-visible:-outline-offset-3',
              light ? 'bg-chess-light' : 'bg-chess-dark',
              movable.has(square) && 'cursor-grab touch-none',
            )}
          >
            {/* What the square is marked with lies between its colour and its piece. */}
            {marked || selected === square || checked === square ? (
              <span
                aria-hidden="true"
                className={cn(
                  'absolute inset-0',
                  checked === square
                    ? 'bg-chess-check'
                    : selected === square
                      ? 'bg-chess-selected'
                      : 'bg-chess-last',
                )}
              />
            ) : null}
            {draw ? (
              <span
                aria-hidden="true"
                className={cn(
                  'absolute inset-0 [&>svg]:size-full',
                  carried?.from === square && 'opacity-30',
                )}
              >
                {draw()}
              </span>
            ) : null}
            {target ? (
              <span
                aria-hidden="true"
                className={cn(
                  'absolute inset-0 m-auto rounded-full',
                  piece ? 'border-chess-target size-[86%] border-4' : 'bg-chess-target size-[30%]',
                )}
              />
            ) : null}
            {/* The coordinates are drawn, not written: as text they would be the button's visible
                words, which its name ("a8, black rook") does not read as (WCAG 2.5.3). */}
            {index % 8 === 0 ? (
              <span
                aria-hidden="true"
                data-coordinate={square.charAt(1)}
                className={cn(
                  'absolute top-0.5 left-1 text-[0.625rem] leading-none font-semibold before:content-[attr(data-coordinate)]',
                  light ? 'text-chess-dark' : 'text-chess-light',
                )}
              />
            ) : null}
            {index >= 56 ? (
              <span
                aria-hidden="true"
                data-coordinate={square.charAt(0)}
                className={cn(
                  'absolute right-1 bottom-0.5 text-[0.625rem] leading-none font-semibold before:content-[attr(data-coordinate)]',
                  light ? 'text-chess-dark' : 'text-chess-light',
                )}
              />
            ) : null}
          </button>
        );
      })}
      {carried && carriedPiece ? (
        <span
          aria-hidden="true"
          className="pointer-events-none fixed z-50 [&>svg]:size-full"
          style={{
            width: carried.size,
            height: carried.size,
            left: carried.x - carried.size / 2,
            top: carried.y - carried.size / 2,
          }}
        >
          {defaultPieces[carriedPiece]?.()}
        </span>
      ) : null}
    </section>
  );
}
