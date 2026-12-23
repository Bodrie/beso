/**
 * The rules and the puzzles of Sudoku, played alone in the browser (2026-12-23): no server is
 * asked, so everything here is plain functions over a grid of 81 numbers, row by row, 0 for an
 * empty cell. Candidates are bit masks (bit `d` set: digit `d` may go there).
 */

export const DIFFICULTIES = ['easy', 'medium', 'hard', 'expert'] as const;
export type Difficulty = (typeof DIFFICULTIES)[number];

export const DIFFICULTY_LABELS: Record<Difficulty, string> = {
  easy: 'Easy',
  medium: 'Medium',
  hard: 'Hard',
  expert: 'Expert',
};

/**
 * How a level is made: clues are taken away down to `clues` (fewer when the puzzle allows none
 * of them to go), and `singles` says whether filling in forced cells alone must solve it (easy
 * and medium) or must not (hard and expert, which ask for more than that).
 */
const LEVELS: Record<Difficulty, { clues: number; singles: boolean }> = {
  easy: { clues: 38, singles: true },
  medium: { clues: 31, singles: true },
  hard: { clues: 27, singles: false },
  expert: { clues: 22, singles: false },
};

export type Grid = number[];

export type Puzzle = { seed: number; difficulty: Difficulty; puzzle: Grid; solution: Grid };

const ALL = 0b11_1111_1110;

const rowOf = (index: number) => Math.floor(index / 9);
const columnOf = (index: number) => index % 9;
const boxOf = (index: number) => Math.floor(rowOf(index) / 3) * 3 + Math.floor(columnOf(index) / 3);

/** The 27 rows, columns and boxes, each as its 9 cells. */
export const UNITS: readonly (readonly number[])[] = [
  ...Array.from({ length: 9 }, (_, row) => Array.from({ length: 9 }, (__, c) => row * 9 + c)),
  ...Array.from({ length: 9 }, (_, column) => Array.from({ length: 9 }, (__, r) => r * 9 + column)),
  ...Array.from({ length: 9 }, (_, box) =>
    Array.from(
      { length: 9 },
      (__, i) => (Math.floor(box / 3) * 3 + Math.floor(i / 3)) * 9 + (box % 3) * 3 + (i % 3),
    ),
  ),
];

/** For each cell, the 20 others that share its row, column or box. */
export const PEERS: readonly (readonly number[])[] = Array.from({ length: 81 }, (_, index) => {
  const peers = new Set<number>();
  for (const unit of UNITS) if (unit.includes(index)) for (const cell of unit) peers.add(cell);
  peers.delete(index);
  return [...peers];
});

const bits = (mask: number) => {
  let count = 0;
  for (let rest = mask; rest; rest &= rest - 1) count += 1;
  return count;
};

/** The digits a mask allows, smallest first. */
export const digitsOf = (mask: number): number[] =>
  [1, 2, 3, 4, 5, 6, 7, 8, 9].filter((digit) => mask & (1 << digit));

/** A small seeded generator (mulberry32): the same seed is the same puzzle, in tests too. */
export function randomFrom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function shuffled<T>(items: readonly T[], random: () => number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    const [a, b] = [copy[i], copy[j]];
    if (a === undefined || b === undefined) continue;
    copy[i] = b;
    copy[j] = a;
  }
  return copy;
}

/**
 * Searches the grid's solutions, most constrained cell first, and stops at `limit`: one is
 * enough to fill a grid, two to know a puzzle is not unique. With `random` the digits are tried
 * in a random order, which is how a full grid is drawn.
 */
function search(
  grid: readonly number[],
  limit: number,
  random?: () => number,
): { count: number; solution: Grid | null } {
  const cells = [...grid];
  const rows = Array<number>(9).fill(0);
  const columns = Array<number>(9).fill(0);
  const boxes = Array<number>(9).fill(0);
  for (let index = 0; index < 81; index += 1) {
    const digit = cells[index] ?? 0;
    if (digit === 0) continue;
    const bit = 1 << digit;
    const [r, c, b] = [rowOf(index), columnOf(index), boxOf(index)];
    // A digit twice in a unit: no solution at all.
    if ((rows[r]! | columns[c]! | boxes[b]!) & bit) return { count: 0, solution: null };
    rows[r]! |= bit;
    columns[c]! |= bit;
    boxes[b]! |= bit;
  }
  let count = 0;
  let solution: Grid | null = null;

  const step = (): boolean => {
    let best = -1;
    let bestMask = 0;
    let bestCount = 10;
    for (let index = 0; index < 81; index += 1) {
      if (cells[index] !== 0) continue;
      const mask = ALL & ~(rows[rowOf(index)]! | columns[columnOf(index)]! | boxes[boxOf(index)]!);
      const n = bits(mask);
      if (n < bestCount) {
        best = index;
        bestMask = mask;
        bestCount = n;
        if (n <= 1) break;
      }
    }
    if (best === -1) {
      count += 1;
      solution ??= [...cells];
      return count >= limit;
    }
    if (bestCount === 0) return false;
    const digits = random ? shuffled(digitsOf(bestMask), random) : digitsOf(bestMask);
    const [r, c, b] = [rowOf(best), columnOf(best), boxOf(best)];
    for (const digit of digits) {
      const bit = 1 << digit;
      cells[best] = digit;
      rows[r]! |= bit;
      columns[c]! |= bit;
      boxes[b]! |= bit;
      const done = step();
      rows[r]! &= ~bit;
      columns[c]! &= ~bit;
      boxes[b]! &= ~bit;
      cells[best] = 0;
      if (done) return true;
    }
    return false;
  };

  step();
  return { count, solution };
}

/** How many solutions the grid has, counting no further than `limit`. */
export const countSolutions = (grid: readonly number[], limit = 2): number =>
  search(grid, limit).count;

/** The grid's solution, or null when it has none. */
export const solve = (grid: readonly number[]): Grid | null => search(grid, 1).solution;

/**
 * Whether filling in forced cells alone solves the grid: a cell with one candidate left (a naked
 * single) or a digit with one place left in a row, column or box (a hidden single). This is what
 * makes a puzzle easy; one that needs more is hard.
 */
export function solvableBySingles(grid: readonly number[]): boolean {
  const cells = [...grid];
  const candidates = (index: number) => {
    let used = 0;
    for (const peer of PEERS[index]!) used |= 1 << cells[peer]!;
    return ALL & ~used;
  };
  for (;;) {
    let progress = false;
    for (let index = 0; index < 81; index += 1) {
      if (cells[index] !== 0) continue;
      const mask = candidates(index);
      if (mask === 0) return false;
      if (bits(mask) === 1) {
        cells[index] = digitsOf(mask)[0]!;
        progress = true;
      }
    }
    for (const unit of UNITS) {
      for (let digit = 1; digit <= 9; digit += 1) {
        if (unit.some((cell) => cells[cell] === digit)) continue;
        const places = unit.filter((cell) => cells[cell] === 0 && candidates(cell) & (1 << digit));
        if (places.length === 1) {
          cells[places[0]!] = digit;
          progress = true;
        }
      }
    }
    if (cells.every((digit) => digit !== 0)) return true;
    if (!progress) return false;
  }
}

/**
 * A puzzle of the level, from the seed: a full grid drawn at random, then clues taken away one
 * by one in a random order, each only while the puzzle keeps one solution (and stays solvable by
 * forced cells, for easy and medium). Hard and expert must ask for more than forced cells; a
 * draw that does not is drawn again from the next seed, a few times at most.
 */
export function generate(difficulty: Difficulty, seed: number): Puzzle {
  const level = LEVELS[difficulty];
  let attempt = 0;
  for (;;) {
    const random = randomFrom(seed + attempt * 7919);
    const solution = search(Array<number>(81).fill(0), 1, random).solution;
    if (!solution) throw new Error('An empty grid always has a solution');
    const puzzle = [...solution];
    let clues = 81;
    for (const index of shuffled(
      Array.from({ length: 81 }, (_, i) => i),
      random,
    )) {
      if (clues <= level.clues) break;
      const digit = puzzle[index]!;
      puzzle[index] = 0;
      const keeps = countSolutions(puzzle) === 1 && (!level.singles || solvableBySingles(puzzle));
      if (keeps) clues -= 1;
      else puzzle[index] = digit;
    }
    attempt += 1;
    if (level.singles || !solvableBySingles(puzzle) || attempt >= 8) {
      return { seed, difficulty, puzzle, solution };
    }
  }
}

/** The cells whose digit is also elsewhere in one of their units: the clashes to show in red. */
export function clashes(values: readonly number[]): Set<number> {
  const found = new Set<number>();
  for (const unit of UNITS) {
    const seen = new Map<number, number>();
    for (const cell of unit) {
      const digit = values[cell] ?? 0;
      if (digit === 0) continue;
      const other = seen.get(digit);
      if (other === undefined) seen.set(digit, cell);
      else {
        found.add(other);
        found.add(cell);
      }
    }
  }
  return found;
}

const twoDigits = (n: number) => String(n).padStart(2, '0');

/** "4:07", or "1:02:03" past an hour. */
export function formatClock(ms: number): string {
  const total = Math.floor(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total / 60) % 60;
  const seconds = total % 60;
  return hours > 0
    ? `${hours}:${twoDigits(minutes)}:${twoDigits(seconds)}`
    : `${minutes}:${twoDigits(seconds)}`;
}
