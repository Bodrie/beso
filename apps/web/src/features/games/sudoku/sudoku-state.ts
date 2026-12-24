import { type Difficulty, type Grid, PEERS, type Puzzle } from './sudoku';

/** One cell as it was before a move, so the move can be taken back. */
type Before = { index: number; value: number; notes: number };

/**
 * A game in progress: the puzzle and its solution, what the player wrote (`values`, 0 for empty;
 * `notes`, a mask of pencilled digits per cell), and what it took (`elapsedMs`, `hints`).
 * `history` holds each move's cells as they were, newest last.
 */
export type SudokuGame = {
  seed: number;
  difficulty: Difficulty;
  puzzle: Grid;
  solution: Grid;
  values: Grid;
  notes: number[];
  hints: number;
  elapsedMs: number;
  solved: boolean;
  history: Before[][];
};

export type SudokuAction =
  | { type: 'enter'; index: number; digit: number; note: boolean }
  | { type: 'erase'; index: number }
  | { type: 'undo' }
  | { type: 'hint'; index: number | null }
  | { type: 'tick'; ms: number }
  | { type: 'start'; game: SudokuGame };

/** Moves kept for undo; older ones fall away. */
const HISTORY_KEPT = 300;

export function newGame(puzzle: Puzzle): SudokuGame {
  return {
    ...puzzle,
    values: [...puzzle.puzzle],
    notes: Array<number>(81).fill(0),
    hints: 0,
    elapsedMs: 0,
    solved: false,
    history: [],
  };
}

export const isGiven = (game: SudokuGame, index: number) => game.puzzle[index] !== 0;

/** How many of each digit are on the board (index 1–9), for the number pad. */
export function placed(game: SudokuGame): number[] {
  const counts = Array<number>(10).fill(0);
  for (const digit of game.values) counts[digit] = (counts[digit] ?? 0) + 1;
  return counts;
}

/**
 * Writes `digit` into a cell and takes it out of the notes of the cell's peers, recording every
 * cell it changes as one move; the game is solved once every cell holds its solution.
 */
function place(game: SudokuGame, index: number, digit: number, hint: boolean): SudokuGame {
  const values = [...game.values];
  const notes = [...game.notes];
  const before: Before[] = [{ index, value: values[index]!, notes: notes[index]! }];
  values[index] = digit;
  notes[index] = 0;
  if (digit !== 0) {
    const bit = 1 << digit;
    for (const peer of PEERS[index]!) {
      if (notes[peer]! & bit) {
        before.push({ index: peer, value: values[peer]!, notes: notes[peer]! });
        notes[peer]! &= ~bit;
      }
    }
  }
  return {
    ...game,
    values,
    notes,
    hints: game.hints + (hint ? 1 : 0),
    solved: values.every((value, i) => value === game.solution[i]),
    history: [...game.history, before].slice(-HISTORY_KEPT),
  };
}

export function sudokuReducer(game: SudokuGame, action: SudokuAction): SudokuGame {
  if (action.type === 'start') return action.game;
  // A solved game is a record: nothing changes it but a new one.
  if (game.solved) return game;
  switch (action.type) {
    case 'tick':
      return { ...game, elapsedMs: game.elapsedMs + action.ms };
    case 'enter': {
      const { index, digit } = action;
      if (isGiven(game, index) || digit < 1 || digit > 9) return game;
      if (action.note) {
        // Notes go into empty cells only; a written digit hides them.
        if (game.values[index] !== 0) return game;
        const notes = [...game.notes];
        notes[index] = notes[index]! ^ (1 << digit);
        return {
          ...game,
          notes,
          history: [...game.history, [{ index, value: 0, notes: game.notes[index]! }]].slice(
            -HISTORY_KEPT,
          ),
        };
      }
      // The same digit again takes it out, as a second press of a key does.
      return place(game, index, game.values[index] === digit ? 0 : digit, false);
    }
    case 'erase': {
      const { index } = action;
      if (isGiven(game, index) || (game.values[index] === 0 && game.notes[index] === 0)) {
        return game;
      }
      const values = [...game.values];
      const notes = [...game.notes];
      values[index] = 0;
      notes[index] = 0;
      return {
        ...game,
        values,
        notes,
        history: [
          ...game.history,
          [{ index, value: game.values[index]!, notes: game.notes[index]! }],
        ].slice(-HISTORY_KEPT),
      };
    }
    case 'undo': {
      const last = game.history.at(-1);
      if (!last) return game;
      const values = [...game.values];
      const notes = [...game.notes];
      for (const cell of last) {
        values[cell.index] = cell.value;
        notes[cell.index] = cell.notes;
      }
      return { ...game, values, notes, history: game.history.slice(0, -1) };
    }
    case 'hint': {
      // The chosen cell when it is open or wrong, otherwise the first cell that is.
      const open = (i: number) => !isGiven(game, i) && game.values[i] !== game.solution[i];
      const index =
        action.index !== null && open(action.index)
          ? action.index
          : game.values.findIndex((_, i) => open(i));
      if (index === -1) return game;
      return place(game, index, game.solution[index]!, true);
    }
    default:
      return game;
  }
}
