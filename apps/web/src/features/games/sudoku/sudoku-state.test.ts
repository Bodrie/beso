import { generate } from './sudoku';
import { type SudokuGame, newGame, placed, sudokuReducer } from './sudoku-state';

const start = () => newGame(generate('easy', 99));
const firstOpen = (game: SudokuGame) => game.puzzle.findIndex((digit) => digit === 0);
const run = (game: SudokuGame, ...actions: Parameters<typeof sudokuReducer>[1][]) =>
  actions.reduce(sudokuReducer, game);

describe('sudokuReducer', () => {
  it('writes a digit in an open cell, never in a given one, and a second press takes it out', () => {
    const game = start();
    const open = firstOpen(game);
    const given = game.puzzle.findIndex((digit) => digit !== 0);

    const written = run(game, { type: 'enter', index: open, digit: 4, note: false });
    expect(written.values[open]).toBe(4);
    expect(run(written, { type: 'enter', index: given, digit: 4, note: false }).values).toEqual(
      written.values,
    );
    expect(run(written, { type: 'enter', index: open, digit: 4, note: false }).values[open]).toBe(
      0,
    );
  });

  it('pencils notes into empty cells, and a written digit clears it from its peers', () => {
    const game = start();
    const open = firstOpen(game);
    const peer = game.puzzle.findIndex(
      (digit, index) =>
        digit === 0 && index !== open && Math.floor(index / 9) === Math.floor(open / 9),
    );
    const noted = run(
      game,
      { type: 'enter', index: peer, digit: 3, note: true },
      { type: 'enter', index: peer, digit: 5, note: true },
    );
    expect(noted.notes[peer]).toBe((1 << 3) | (1 << 5));

    const written = run(noted, { type: 'enter', index: open, digit: 3, note: false });
    expect(written.notes[peer]).toBe(1 << 5);
    // One undo puts back the digit's cell and the note it took away, together.
    const undone = run(written, { type: 'undo' });
    expect(undone.values[open]).toBe(0);
    expect(undone.notes[peer]).toBe((1 << 3) | (1 << 5));
  });

  it('erases a cell, and undo walks back move by move', () => {
    const game = start();
    const open = firstOpen(game);
    const moves = run(
      game,
      { type: 'enter', index: open, digit: 2, note: false },
      { type: 'enter', index: open, digit: 7, note: false },
      { type: 'erase', index: open },
    );
    expect(moves.values[open]).toBe(0);
    expect(run(moves, { type: 'undo' }).values[open]).toBe(7);
    expect(run(moves, { type: 'undo' }, { type: 'undo' }).values[open]).toBe(2);
    expect(run(moves, { type: 'undo' }, { type: 'undo' }, { type: 'undo' }).values[open]).toBe(0);
  });

  it('gives a hint where asked, or in the first open cell, and counts it', () => {
    const game = start();
    const open = firstOpen(game);
    const hinted = run(game, { type: 'hint', index: open });
    expect(hinted.values[open]).toBe(game.solution[open]);
    expect(hinted.hints).toBe(1);
    // Asked on a given cell: the first open one gets it.
    const given = game.puzzle.findIndex((digit) => digit !== 0);
    expect(run(game, { type: 'hint', index: given }).values[open]).toBe(game.solution[open]);
  });

  it('is solved once every cell holds its solution, and then stays as it is', () => {
    const game = start();
    const open = game.puzzle.flatMap((digit, index) => (digit === 0 ? [index] : []));
    const solved = open.reduce(
      (state, index) =>
        sudokuReducer(state, { type: 'enter', index, digit: game.solution[index]!, note: false }),
      run(game, { type: 'tick', ms: 61_000 }),
    );
    expect(solved.solved).toBe(true);
    expect(solved.elapsedMs).toBe(61_000);
    expect(placed(solved).slice(1)).toEqual(Array<number>(9).fill(9));
    expect(run(solved, { type: 'undo' }, { type: 'tick', ms: 5000 })).toBe(solved);
  });
});
