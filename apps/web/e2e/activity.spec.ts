import { type Locator, expect, test } from '@playwright/test';
import { USERS, contextAs, openHome } from './helpers.js';

test('what a followed member does reaches the open Activity page, the sidebar and the feed live', async ({
  page,
  browser,
}) => {
  // Alice makes sure she follows bob (the seed's follows are random).
  await openHome(page);
  await page.goto(`/u/${USERS.bob.username}`);
  const header = page.getByRole('region', { name: USERS.bob.name });
  await expect(header.getByRole('heading', { level: 1, name: USERS.bob.name })).toBeVisible();
  const following = header.getByRole('button', { name: 'Following' });
  const followedBefore = await following.isVisible();
  if (!followedBefore) await header.getByRole('button', { name: /^Follow( back)?$/ }).click();
  await expect(following).toBeVisible();

  // A push only reaches a socket that is there, so wait for the page's own.
  const socketOpened = page.waitForEvent('websocket');
  await page.goto('/activity');
  await socketOpened;
  const list = page.getByRole('list', { name: 'Activity', exact: true });
  await expect(list).toBeVisible();

  const text = `Live activity ${Date.now()}`;
  const bob = await (await contextAs(browser, 'bob')).newPage();
  await bob.goto('/');
  await bob.getByLabel('New post').fill(text);
  await bob.getByRole('button', { name: 'Post', exact: true }).click();
  const bobsPost = bob.getByRole('article').filter({ hasText: text }).first();
  await expect(bobsPost).toBeVisible();

  // No reload: the page and the sidebar card both show it.
  await expect(list.getByRole('listitem').first()).toContainText(text);
  await expect(
    page.getByRole('list', { name: 'Latest activity' }).getByRole('listitem').first(),
  ).toContainText(text);

  // The home feed does not move under the reader (R21): what bob posts next is offered, and
  // read on request.
  const socketReopened = page.waitForEvent('websocket');
  await page.goto('/');
  await socketReopened;
  const feed = page.getByRole('feed', { name: 'Posts' });
  await expect(feed.getByRole('article').first()).toBeVisible();
  await expect(page.getByRole('status', { name: 'Feed updates' })).toBeAttached();
  const second = `Fresh in the feed ${Date.now()}`;
  await bob.getByLabel('New post').fill(second);
  await bob.getByRole('button', { name: 'Post', exact: true }).click();
  const bobsSecond = bob.getByRole('article').filter({ hasText: second }).first();
  await expect(bobsSecond).toBeVisible();
  const offer = page.getByRole('button', { name: 'New posts' });
  await expect(offer).toBeVisible();
  await expect(feed.getByRole('article').filter({ hasText: second })).toHaveCount(0);
  await offer.click();
  await expect(feed.getByRole('article').filter({ hasText: second })).toBeVisible();
  await expect(offer).toHaveCount(0);

  // Clean up: the posts go, and their activity with them.
  const remove = async (post: Locator, words: string) => {
    await post.getByRole('button', { name: 'Post options' }).click();
    await bob.getByRole('menuitem', { name: 'Delete post' }).click();
    await bob.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
    await expect(bob.getByRole('article').filter({ hasText: words })).toHaveCount(0);
  };
  await remove(bobsSecond, second);
  await remove(bobsPost, text);
  await bob.context().close();
  if (!followedBefore) {
    await page.goto(`/u/${USERS.bob.username}`);
    await header.getByRole('button', { name: 'Following' }).click();
    await expect(header.getByRole('button', { name: /^Follow( back)?$/ })).toBeVisible();
  }
});
