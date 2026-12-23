import * as z from 'zod/mini';
import { DIFFICULTIES, type Difficulty } from './sudoku';
import type { SudokuGame } from './sudoku-state';

/**
 * The game in progress and the best times stay on the device (a convenience like the recent
 * emoji, not an account preference): one entry, owned by the member who played, so another
 * member signing in on this browser starts afresh. What is read back is checked, never trusted.
 */
const KEY = 'beso.sudoku';

export type BestTimes = Partial<Record<Difficulty, number>>;

const cells = (max: number) =>
  z.array(z.int().check(z.minimum(0), z.maximum(max))).check(z.minLength(81), z.maxLength(81));
const grid = cells(9);

const gameSchema = z.object({
  seed: z.number(),
  difficulty: z.enum(DIFFICULTIES),
  puzzle: grid,
  solution: grid,
  values: grid,
  notes: cells(0b11_1111_1110),
  hints: z.int().check(z.nonnegative()),
  elapsedMs: z.number().check(z.nonnegative()),
  solved: z.boolean(),
  history: z.array(
    z.array(
      z.object({
        index: z.int().check(z.minimum(0), z.maximum(80)),
        value: z.int().check(z.minimum(0), z.maximum(9)),
        notes: z.int().check(z.nonnegative()),
      }),
    ),
  ),
});

const time = z.optional(z.number().check(z.positive()));
const storedSchema = z.object({
  userId: z.string(),
  game: z.nullable(gameSchema),
  best: z.object({ easy: time, medium: time, hard: time, expert: time }),
});

export function loadSudoku(userId: string): { game: SudokuGame | null; best: BestTimes } {
  try {
    const parsed = storedSchema.safeParse(JSON.parse(localStorage.getItem(KEY) ?? 'null'));
    if (parsed.success && parsed.data.userId === userId) {
      return { game: parsed.data.game, best: parsed.data.best };
    }
  } catch {
    // Unreadable or not JSON: a fresh start, as for a first visit.
  }
  return { game: null, best: {} };
}

export function saveSudoku(userId: string, game: SudokuGame, best: BestTimes): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ userId, game, best }));
  } catch {
    // Storage full or switched off: the game goes on, it is just not kept.
  }
}
