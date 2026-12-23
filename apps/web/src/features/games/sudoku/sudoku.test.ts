import {
  DIFFICULTIES,
  PEERS,
  UNITS,
  clashes,
  countSolutions,
  formatClock,
  generate,
  solvableBySingles,
  solve,
} from './sudoku';

// A known puzzle with one solution, solvable by forced cells alone.
const PUZZLE = [
  5, 3, 0, 0, 7, 0, 0, 0, 0, 6, 0, 0, 1, 9, 5, 0, 0, 0, 0, 9, 8, 0, 0, 0, 0, 6, 0, 8, 0, 0, 0, 6, 0,
  0, 0, 3, 4, 0, 0, 8, 0, 3, 0, 0, 1, 7, 0, 0, 0, 2, 0, 0, 0, 6, 0, 6, 0, 0, 0, 0, 2, 8, 0, 0, 0, 0,
  4, 1, 9, 0, 0, 5, 0, 0, 0, 0, 8, 0, 0, 7, 9,
];

const isSolved = (grid: readonly number[]) =>
  UNITS.every((unit) => new Set(unit.map((cell) => grid[cell])).size === 9) &&
  grid.every((digit) => digit >= 1 && digit <= 9);

describe('sudoku', () => {
  it('knows its units and every cell’s twenty peers', () => {
    expect(UNITS).toHaveLength(27);
    expect(PEERS.every((peers) => peers.length === 20)).toBe(true);
    expect(PEERS[0]).toEqual(expect.arrayContaining([1, 8, 9, 72, 10, 20]));
    expect(PEERS[0]).not.toContain(30);
  });

  it('solves a puzzle and counts its solutions', () => {
    const solution = solve(PUZZLE);
    expect(solution && isSolved(solution)).toBe(true);
    expect(PUZZLE.every((digit, index) => digit === 0 || solution?.[index] === digit)).toBe(true);
    expect(countSolutions(PUZZLE)).toBe(1);
    expect(countSolutions(Array<number>(81).fill(0))).toBe(2);
    // A digit twice in a row has no solution at all.
    expect(countSolutions([5, 5, ...PUZZLE.slice(2)])).toBe(0);
    expect(solvableBySingles(PUZZLE)).toBe(true);
  });

  it.each(DIFFICULTIES)(
    'makes a %s puzzle with one solution, the same one for the same seed',
    (difficulty) => {
      const made = generate(difficulty, 20261223);
      expect(isSolved(made.solution)).toBe(true);
      expect(made.puzzle.every((digit, i) => digit === 0 || digit === made.solution[i])).toBe(true);
      expect(countSolutions(made.puzzle)).toBe(1);
      expect(solve(made.puzzle)).toEqual(made.solution);
      expect(generate(difficulty, 20261223).puzzle).toEqual(made.puzzle);
      expect(generate(difficulty, 7).puzzle).not.toEqual(made.puzzle);
      // Easy and medium fall to forced cells; hard and expert ask for more.
      expect(solvableBySingles(made.puzzle)).toBe(difficulty === 'easy' || difficulty === 'medium');
    },
  );

  it('has fewer clues the harder the level', () => {
    const clues = DIFFICULTIES.map(
      (difficulty) => generate(difficulty, 42).puzzle.filter((digit) => digit !== 0).length,
    );
    expect(clues).toEqual(clues.toSorted((a, b) => b - a));
    expect(clues[0]).toBeGreaterThanOrEqual(38);
  });

  it('finds the cells that clash in a row, a column or a box', () => {
    const values = Array<number>(81).fill(0);
    values[0] = 4;
    values[8] = 4; // same row
    values[20] = 7;
    values[10] = 7; // same box
    values[40] = 2;
    expect([...clashes(values)].toSorted((a, b) => a - b)).toEqual([0, 8, 10, 20]);
  });

  it('words a clock', () => {
    expect(formatClock(0)).toBe('0:00');
    expect(formatClock(247_900)).toBe('4:07');
    expect(formatClock(3_723_000)).toBe('1:02:03');
  });
});
