import { expect, test } from '@playwright/test';
import { ANONYMOUS, PASSWORD, latestEmail, linkIn, registerAndConfirm, signIn } from './helpers.js';

test.use({ storageState: ANONYMOUS });

test('a member moves the account to a new address and sees this browser among the sessions', async ({
  page,
}) => {
  const member = await registerAndConfirm(page);
  const newEmail = member.email.replace('@', '+moved@');

  await page.goto('/settings');
  await expect(page.getByText(`Your address is ${member.email}.`)).toBeVisible();
  await page.getByLabel('New email address').fill(newEmail);
  await page.getByLabel('Your password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Send confirmation link' }).click();
  await expect(page.getByText('Waiting for confirmation', { exact: false })).toBeVisible();

  // The link goes to the new address; opening it moves the account there.
  const mail = await latestEmail(newEmail, /Confirm your new email/);
  await page.goto(linkIn(mail, '/confirm-email'));
  await expect(page.getByRole('heading', { name: 'Email address changed' })).toBeVisible();
  await page.getByRole('link', { name: 'Continue' }).click();
  await page.goto('/settings');
  await expect(page.getByText(`Your address is ${newEmail}.`)).toBeVisible();
  // The old address was told.
  await latestEmail(member.email, /was changed/);

  // This browser is in the sessions list and marked as such.
  const sessions = page.getByRole('list', { name: 'Sessions' });
  const mine = sessions.getByRole('listitem').filter({ hasText: 'This device' });
  await expect(mine).toHaveCount(1);
  // The Desktop Chrome device announces itself as Chrome on Windows.
  await expect(mine).toContainText(/Chrome on \w+/);
});

test('a device signed out from another one is on the sign-in page at once, without being touched', async ({
  page,
  browser,
}) => {
  // The desktop: a throwaway member, left on the feed.
  const member = await registerAndConfirm(page);

  // The phone: the same member in another browser, who signs the desktop out from the list.
  const phoneContext = await browser.newContext({ storageState: ANONYMOUS });
  const phone = await phoneContext.newPage();
  await signIn(phone, { email: member.email, password: PASSWORD });
  await phone.goto('/settings');
  const sessions = phone.getByRole('list', { name: 'Sessions' }).getByRole('listitem');
  await expect(sessions).toHaveCount(2);
  await sessions
    .filter({ hasNotText: 'This device' })
    .getByRole('button', { name: /^Sign out / })
    .click();
  await expect(phone.getByText('That device was signed out')).toBeVisible();
  await expect(sessions).toHaveCount(1);

  // Nobody did anything on the desktop: it shows the sign-in page, and a reload keeps it there
  // (its access token would have run for minutes more; ADR 0031).
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/login/);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();

  // The phone did the signing out and stays in.
  await phone.goto('/');
  await expect(phone.getByLabel('New post')).toBeVisible();
  await phoneContext.close();
});
