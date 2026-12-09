import { expect, test } from '@playwright/test';
import { ANONYMOUS, PASSWORD, registerAndConfirm } from './helpers.js';

test.describe('settings', () => {
  // A throwaway member: the flow ends in a sign-out, and a stored session of a seeded member
  // that is signed out is over for every other spec that uses it, at that moment (ADR 0031).
  test('change the password, stay signed in, then sign in again with the new one', async ({
    browser,
  }) => {
    const page = await (await browser.newContext({ storageState: ANONYMOUS })).newPage();
    const member = await registerAndConfirm(page);
    await page.getByRole('button', { name: /account menu/i }).click();
    await page.getByRole('menuitem', { name: 'Settings' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();

    await page.getByLabel('Current password').fill('wrong-one');
    await page.getByLabel('New password', { exact: true }).fill('Brand-new-pass-1');
    await page.getByLabel('Confirm new password').fill('Brand-new-pass-1');
    await page.getByRole('button', { name: 'Change password' }).click();
    await expect(page.getByText('Wrong password')).toBeVisible();

    await page.getByLabel('Current password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Change password' }).click();
    await expect(page.getByText(/Password changed/)).toBeVisible();

    // Still signed in here; a fresh sign-in needs the new password.
    await page
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'Home' })
      .click();
    await expect(page.getByLabel('New post')).toBeVisible();
    await page.getByRole('button', { name: /account menu/i }).click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/login$/);

    await page.getByLabel('Email').fill(member.email);
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByText('Invalid email or password')).toBeVisible();
    await page.getByLabel('Password', { exact: true }).fill('Brand-new-pass-1');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByLabel('New post')).toBeVisible();
    await page.context().close();
  });

  test('theme choice persists', async ({ page }) => {
    await page.goto('/settings');
    await page.getByRole('group', { name: 'Theme' }).getByRole('button', { name: 'Dark' }).click();
    await expect(page.locator('html')).toHaveClass(/dark/);
    await page.reload();
    await expect(page.locator('html')).toHaveClass(/dark/);
    await page
      .getByRole('group', { name: 'Theme' })
      .getByRole('button', { name: 'System' })
      .click();
  });
});
