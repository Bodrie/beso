import { type Page, expect, test } from '@playwright/test';
import { ANONYMOUS, USERS, contextAs, registerAndConfirm } from './helpers.js';

// A throwaway member plays: the seeded members' own games are read by other specs.
test.use({ storageState: ANONYMOUS });

const boardOf = (page: Page) => page.getByRole('region', { name: /^Chess board/ });
/** A square by its name, whatever stands on it: "e4", or "e4, white pawn". */
const square = (page: Page, name: string) =>
  boardOf(page).getByRole('button', { name: new RegExp(`^${name}(,|$)`) });

test('two members play a live game of chess to mate while a third watches the moves arrive', async ({
  page,
  browser,
}) => {
  const member = await registerAndConfirm(page);
  const firstName = member.name.split(' ')[0] ?? member.name;

  // The invitation, from bob's profile: live, with white, for anyone to watch.
  await page.goto(`/u/${USERS.bob.username}`);
  await page.getByRole('button', { name: 'Profile options' }).click();
  await page.getByRole('menuitem', { name: 'Invite to a game' }).click();
  const dialog = page.getByRole('dialog', { name: 'Invite to a game of chess' });
  await expect(dialog.getByText(USERS.bob.name)).toBeVisible();
  await dialog.getByRole('radio', { name: '5 min', exact: true }).check();
  await dialog.getByRole('radio', { name: 'White' }).check();
  await dialog.getByRole('radio', { name: 'Everyone' }).check();
  await dialog.getByRole('button', { name: 'Send invitation' }).click();
  await expect(page).toHaveURL(/\/games\/[0-9a-f-]+$/);
  await expect(page.getByText('Waiting for Bob to answer')).toBeVisible();
  const address = page.url();

  // Bob finds it among his games, says yes, and sits down at the board with black.
  const bobContext = await contextAs(browser, 'bob');
  const bob = await bobContext.newPage();
  await bob.goto('/games');
  await bob
    .getByRole('region', { name: 'Invitations' })
    .getByRole('button', { name: `Accept ${member.name}’s invitation` })
    .click();
  await bob
    .getByRole('region', { name: 'Your games' })
    .getByRole('link', { name: new RegExp(member.name) })
    .click();
  await expect(bob.getByRole('region', { name: 'Chess board, black at the bottom' })).toBeVisible();
  // The member's page heard the yes without being touched.
  await expect(page.getByText('Your move', { exact: true })).toBeVisible();
  await expect(page.getByRole('timer', { name: 'White’s clock' })).toHaveText('5:00');

  // Carol has the address: the game is for everyone to watch, and the players see that she does.
  const carolContext = await contextAs(browser, 'carol');
  const carol = await carolContext.newPage();
  await carol.goto(address);
  await expect(
    carol.getByRole('region', { name: 'Chess board, white at the bottom' }),
  ).toBeVisible();
  await expect(carol.getByRole('textbox', { name: 'Your move, in notation' })).toHaveCount(0);
  await expect(page.getByText('1 watching')).toBeVisible();

  // The scholar's mate. The member presses squares, bob types; each waits for the other's move.
  const press = async (from: string, to: string) => {
    await square(page, from).click();
    await square(page, to).click();
  };
  const bobPlays = async (move: string) => {
    await bob.getByRole('textbox', { name: 'Your move, in notation' }).fill(move);
    await bob.getByRole('button', { name: 'Play' }).click();
  };
  await press('e2', 'e4');
  await expect(boardOf(bob).getByRole('button', { name: 'e4, white pawn' })).toBeVisible();
  await bobPlays('e5');
  await expect(boardOf(page).getByRole('button', { name: 'e5, black pawn' })).toBeVisible();
  await press('f1', 'c4');
  await expect(boardOf(bob).getByRole('button', { name: 'c4, white bishop' })).toBeVisible();
  await bobPlays('Nc6');
  await expect(boardOf(page).getByRole('button', { name: 'c6, black knight' })).toBeVisible();
  await press('d1', 'h5');
  await expect(boardOf(bob).getByRole('button', { name: 'h5, white queen' })).toBeVisible();
  // A move that is not one is refused where it was typed.
  await bobPlays('Ke8');
  await expect(bob.getByText('Ke8 cannot be played here')).toBeVisible();
  await bobPlays('Nf6');
  await expect(boardOf(page).getByRole('button', { name: 'f6, black knight' })).toBeVisible();
  await press('h5', 'f7');

  // Mate, for all three; carol has the whole record.
  await expect(page.getByText('You won by checkmate')).toBeVisible();
  await expect(bob.getByText(`${firstName} won by checkmate`)).toBeVisible();
  await expect(carol.getByText(`${firstName} won by checkmate`)).toBeVisible();
  await expect(boardOf(carol).getByRole('button', { name: 'f7, white queen' })).toBeVisible();
  await expect(carol.getByRole('table').getByRole('button')).toHaveText([
    'e4',
    'e5',
    'Bc4',
    'Nc6',
    'Qh5',
    'Nf6',
    'Qxf7#',
  ]);

  // Bob asks for another one; the member finds the invitation where the last game was.
  await bob.getByRole('button', { name: 'Offer a rematch' }).click();
  await expect(bob.getByText(`Waiting for ${firstName} to answer`)).toBeVisible();
  await page.getByRole('link', { name: 'Go to the rematch' }).click();
  await expect(page.getByText('Bob invited you')).toBeVisible();
  await page.getByRole('button', { name: 'Decline' }).click();
  await expect(page.getByText('The invitation was declined')).toBeVisible();

  await bobContext.close();
  await carolContext.close();
});
