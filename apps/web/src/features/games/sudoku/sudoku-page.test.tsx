import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { alice, bob } from '@/test/fixtures';
import { signedInAs } from '@/test/msw/handlers';
import { renderApp } from '@/test/render';
import { generate } from './sudoku';
import { newGame } from './sudoku-state';

const grid = () => screen.findByRole('region', { name: 'Sudoku grid' });
const emptyCells = (board: HTMLElement) =>
  within(board).getAllByRole('button', { name: /, empty/ });

/** A saved game for `userId` with every open cell but the first filled in correctly. */
function saveNearlySolved(userId: string) {
  const game = newGame(generate('easy', 5));
  const open = game.puzzle.flatMap((digit, index) => (digit === 0 ? [index] : []));
  const [last, ...rest] = open;
  for (const index of rest) game.values[index] = game.solution[index]!;
  game.elapsedMs = 125_000;
  localStorage.setItem('beso.sudoku', JSON.stringify({ userId, game, best: {} }));
  return { index: last!, digit: game.solution[last!]! };
}

afterEach(() => localStorage.clear());

describe('Sudoku', () => {
  it('is on the games page and opens a new puzzle with 81 cells', async () => {
    signedInAs(alice);
    const user = userEvent.setup();
    renderApp('/games');

    await user.click(await screen.findByRole('link', { name: /Sudoku/ }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Sudoku' })).toBeInTheDocument();
    const board = await grid();
    expect(within(board).getAllByRole('button')).toHaveLength(81);
    expect(within(board).getAllByRole('button', { name: /, given/ }).length).toBeGreaterThanOrEqual(
      38,
    );
    expect(document.title).toBe('Sudoku · BeSo');
  });

  it('writes, clears and takes back digits from the keyboard and the buttons', async () => {
    signedInAs(alice);
    const user = userEvent.setup();
    renderApp('/games/sudoku');
    const board = await grid();
    const cell = emptyCells(board)[0]!;
    const place = cell.getAttribute('aria-label')!.replace(/, empty.*/, '');

    await user.click(cell);
    await user.keyboard('5');
    expect(within(board).getByRole('button', { name: new RegExp(`^${place}, 5`) })).toHaveFocus();
    await user.keyboard('{Backspace}');
    expect(within(board).getByRole('button', { name: `${place}, empty` })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(
      within(board).getByRole('button', { name: new RegExp(`^${place}, 5`) }),
    ).toBeInTheDocument();

    // Notes: the switch, then a digit from the pad goes in pencil.
    await user.click(within(board).getByRole('button', { name: new RegExp(`^${place}, 5`) }));
    await user.click(screen.getByRole('button', { name: 'Erase' }));
    await user.click(screen.getByRole('button', { name: 'Notes' }));
    expect(screen.getByRole('button', { name: 'Notes' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('button', { name: /^3, \d left$/ }));
    expect(
      within(board).getByRole('button', { name: `${place}, empty, notes 3` }),
    ).toBeInTheDocument();
  });

  it('says it is solved when the last digit goes in, and keeps the best time', async () => {
    signedInAs(alice);
    const last = saveNearlySolved(alice.id);
    const user = userEvent.setup();
    renderApp('/games/sudoku');
    const board = await grid();
    const cell = within(board).getByRole('button', {
      name: `Row ${Math.floor(last.index / 9) + 1}, column ${(last.index % 9) + 1}, empty`,
    });

    await user.click(cell);
    await user.keyboard(String(last.digit));
    expect(await screen.findByText('Solved in 2:05 (Easy)')).toBeInTheDocument();
    expect(screen.getByText('Your best time at this level.')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Solved in 2:05');
    await waitFor(() =>
      expect(JSON.parse(localStorage.getItem('beso.sudoku') ?? '{}').best).toEqual({
        easy: 125_000,
      }),
    );
    // A solved grid takes nothing more.
    expect(screen.getByRole('button', { name: 'Hint' })).toBeDisabled();
  });

  it('never opens the game another member left on this browser', async () => {
    saveNearlySolved(bob.id);
    signedInAs(alice);
    renderApp('/games/sudoku');
    const board = await grid();
    expect(emptyCells(board).length).toBeGreaterThan(1);
  });

  it('asks before a new game throws away one under way', async () => {
    signedInAs(alice);
    const user = userEvent.setup();
    renderApp('/games/sudoku');
    const board = await grid();
    await user.click(emptyCells(board)[0]!);
    await user.keyboard('1');

    await user.selectOptions(screen.getByLabelText('Level'), 'hard');
    await user.click(screen.getByRole('button', { name: 'New game' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Start a new game?' });
    await user.click(within(dialog).getByRole('button', { name: 'New game' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(screen.getByText('Hard', { selector: 'span' })).toBeInTheDocument();
    expect(within(await grid()).getAllByRole('button', { name: /, given/ }).length).toBeLessThan(
      30,
    );
  });
});
