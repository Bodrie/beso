import { expect, test } from '@playwright/test';
import { USERS, contextAs, openHome } from './helpers.js';

test('a like by another member rings the bell and leads to the post', async ({ page, browser }) => {
  await openHome(page);
  // Opening the page reads whatever the seed left; the bell is quiet afterwards. The page says
  // so to the server once its list is in: wait for that, or leaving at once would lose it.
  const allRead = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/v1/notifications/read') &&
      response.request().method() === 'POST',
  );
  await page.goto('/notifications');
  await expect(page.getByRole('heading', { name: 'Notifications' })).toBeVisible();
  await allRead;
  const banner = page.getByRole('banner');
  await expect(banner.getByRole('link', { name: 'Notifications', exact: true })).toBeVisible();

  const text = `Ring my bell ${Date.now()}`;
  await page.goto('/');
  await page.getByLabel('New post').fill(text);
  await page.getByRole('button', { name: 'Post', exact: true }).click();
  await expect(page.getByRole('article').filter({ hasText: text }).first()).toBeVisible();

  const bob = await (await contextAs(browser, 'bob')).newPage();
  await bob.goto(`/u/${USERS.alice.username}`);
  const bobsView = bob.getByRole('article').filter({ hasText: text }).first();
  await expect(bobsView).toBeVisible();
  const like = bobsView.getByRole('button', { name: /^Like/ });
  await like.click();
  await expect(like).toHaveAttribute('aria-pressed', 'true');

  // Alice's open tab hears about it over the socket.
  const bell = banner.getByRole('link', { name: 'Notifications, 1 unread' });
  await expect(bell).toBeVisible();
  await bell.click();
  const item = page
    .getByRole('list', { name: 'Notifications' })
    .getByRole('listitem')
    .filter({ hasText: 'liked your post' })
    .first();
  await expect(item).toContainText(USERS.bob.name);

  // Carol likes it too: still one line for the post, the last to like in front (R25).
  const carol = await (await contextAs(browser, 'carol')).newPage();
  await carol.goto(`/u/${USERS.alice.username}`);
  const carolsView = carol.getByRole('article').filter({ hasText: text }).first();
  await carolsView.getByRole('button', { name: /^Like/ }).click();
  const line = page
    .getByRole('list', { name: 'Notifications' })
    .getByRole('listitem')
    .filter({ hasText: text });
  const both = `${USERS.carol.name} and ${USERS.bob.name} liked your post`;
  await expect(line).toContainText(both);
  await expect(line).toHaveCount(1);
  // The same from the server's own grouping, after a reload.
  await page.reload();
  await expect(line).toContainText(both);
  await expect(line).toHaveCount(1);
  await carol.context().close();
  await item.getByRole('link', { name: text }).click();
  await expect(page).toHaveURL(/\/p\//);
  await expect(page.getByRole('article').filter({ hasText: text })).toBeVisible();

  // Clean up: the post goes, and its notification with it.
  await page.getByRole('button', { name: 'Post options' }).click();
  await page.getByRole('menuitem', { name: 'Delete post' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByRole('article').filter({ hasText: text })).toHaveCount(0);
  await bob.context().close();
});
