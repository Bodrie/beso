import { type Page, expect, test } from '@playwright/test';
import { ANONYMOUS, PASSWORD, registerAndConfirm } from './helpers.js';

test.use({ storageState: ANONYMOUS });

/**
 * A device with a passkey authenticator, as Chromium's devtools provide one: it makes and uses
 * real credentials, verifies its "user" and answers the browser's prompt at once.
 */
async function withAuthenticator(page: Page): Promise<void> {
  const devtools = await page.context().newCDPSession(page);
  await devtools.send('WebAuthn.enable');
  await devtools.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
}

test('a passkey is added in Settings and then signs the member in with no password', async ({
  page,
}) => {
  await withAuthenticator(page);
  const member = await registerAndConfirm(page);

  await page.goto('/settings');
  const card = page.locator('[data-slot="card"]').filter({
    has: page.getByRole('heading', { level: 2, name: 'Passkeys' }),
  });
  await expect(card.getByText('You have no passkey yet.')).toBeVisible();
  await card.getByRole('button', { name: 'Add a passkey' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a passkey' });
  await dialog.getByLabel('Name').fill('This laptop');

  // The password comes first: a wrong one never reaches the device.
  await dialog.getByLabel('Your password').fill('Not-my-password-1');
  await dialog.getByRole('button', { name: 'Add passkey' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Wrong password');
  await dialog.getByLabel('Your password').fill(PASSWORD);
  await dialog.getByRole('button', { name: 'Add passkey' }).click();
  await expect(page.getByText('“This laptop” can sign you in now')).toBeVisible();
  const list = card.getByRole('list', { name: 'Your passkeys' });
  await expect(list.getByText('This laptop')).toBeVisible();
  await expect(list.getByText(/not used yet/)).toBeVisible();

  // Signed out, the passkey alone is the way back in.
  await page.getByRole('button', { name: /account menu/i }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await page.getByRole('button', { name: 'Sign in with a passkey' }).click();
  await expect(page.getByLabel('New post')).toBeVisible();
  await page.getByRole('button', { name: /account menu/i }).click();
  await expect(page.getByRole('menu')).toContainText(member.name);
  await page.keyboard.press('Escape');

  // Settings shows that it was used, and removing it closes that way in.
  await page.goto('/settings');
  await expect(list.getByText(/last used/)).toBeVisible();
  await list.getByRole('button', { name: 'Remove This laptop' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click();
  await expect(card.getByText('You have no passkey yet.')).toBeVisible();
  await page.getByRole('button', { name: /account menu/i }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await page.getByRole('button', { name: 'Sign in with a passkey' }).click();
  await expect(page.getByRole('alert')).toHaveText(
    'That passkey did not sign you in. Try again, or use your password.',
  );
});
