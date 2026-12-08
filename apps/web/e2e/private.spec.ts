import { expect, test } from '@playwright/test';
import { ANONYMOUS, USERS, contextAs, registerAndConfirm } from './helpers.js';

// A throwaway member has the private account: one of the seeded members going private would
// close their posts to the other specs that read them at the same time.
test.use({ storageState: ANONYMOUS });

test('a private account answers who may follow it, and only they read its posts', async ({
  page,
  browser,
}) => {
  const member = await registerAndConfirm(page);
  const text = `For my followers ${Date.now()}`;
  await page.getByLabel('New post').fill(text);
  await page.getByRole('button', { name: 'Post', exact: true }).click();
  await expect(page.getByRole('article').filter({ hasText: text }).first()).toBeVisible();

  await page.goto('/settings');
  await page.getByRole('switch', { name: 'Private account' }).click();
  await expect(page.getByRole('link', { name: 'Follow requests' })).toBeVisible();

  // Carol finds the header and the reason there is nothing under it, and asks.
  const carol = await (await contextAs(browser, 'carol')).newPage();
  await carol.goto(`/u/${member.username}`);
  const profile = carol.getByRole('region', { name: new RegExp(member.name) });
  await expect(carol.getByRole('heading', { name: 'This account is private' })).toBeVisible();
  await expect(carol.getByRole('article')).toHaveCount(0);
  await profile.getByRole('button', { name: 'Follow', exact: true }).click();
  await expect(profile.getByRole('button', { name: 'Requested' })).toBeVisible();
  await expect(carol.getByText(/^You asked to follow/)).toBeVisible();
  // Asking opened nothing: not the profile, and not the search.
  await carol.reload();
  await expect(carol.getByRole('heading', { name: 'This account is private' })).toBeVisible();
  await expect(profile.getByRole('button', { name: 'Requested' })).toBeVisible();

  // The member finds the request among the notifications and on the way to the requests.
  await page.goto('/notifications');
  const notifications = page.getByRole('list', { name: 'Notifications' });
  const request = notifications.getByRole('listitem').filter({ hasText: 'asked to follow you' });
  await expect(request).toContainText(USERS.carol.name);
  await expect(page.getByRole('link', { name: /^Follow requests/ })).toContainText('1');
  await request.getByRole('button', { name: `Accept ${USERS.carol.name}` }).click();
  await expect(page.getByText(`@${USERS.carol.username} follows you now`)).toBeVisible();
  // The same line reads on as the follow it became.
  await expect(
    notifications.getByRole('listitem').filter({ hasText: 'started following you' }),
  ).toContainText(USERS.carol.name);
  await expect(page.getByRole('link', { name: /^Follow requests/ })).toHaveCount(0);

  // Carol's open tab hears the yes: the profile opens without a reload.
  const post = carol.getByRole('article').filter({ hasText: text });
  await expect(post).toBeVisible();
  await expect(post.getByText('Only followers can see this')).toBeAttached();
  await expect(post.getByRole('button', { name: /^Repost/ })).toHaveCount(0);
  await expect(profile.getByRole('button', { name: 'Following' })).toBeVisible();

  // Bob did not ask: the profile is closed to him and the post is in no search of his.
  const bob = await (await contextAs(browser, 'bob')).newPage();
  await bob.goto(`/u/${member.username}`);
  await expect(bob.getByRole('heading', { name: 'This account is private' })).toBeVisible();
  await bob.goto(`/search?q=${encodeURIComponent(`"${text}"`)}`);
  await expect(bob.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(bob.getByRole('article').filter({ hasText: text })).toHaveCount(0);
  await bob.context().close();

  // As it was for carol: unfollowing closes the account to her again.
  await profile.getByRole('button', { name: 'Following' }).click();
  await expect(carol.getByRole('heading', { name: 'This account is private' })).toBeVisible();
  await expect(carol.getByRole('article')).toHaveCount(0);
  await carol.context().close();
});

test('the seeded private account shows a stranger its header, and a follower its posts', async ({
  browser,
}) => {
  const alice = await (await contextAs(browser, 'alice')).newPage();
  await alice.goto(`/u/${USERS.dana.username}`);
  await expect(alice.getByRole('heading', { name: 'This account is private' })).toBeVisible();
  await expect(alice.getByRole('navigation', { name: 'Profile sections' })).toHaveCount(0);
  await alice.context().close();

  const bob = await (await contextAs(browser, 'bob')).newPage();
  await bob.goto(`/u/${USERS.dana.username}`);
  await expect(bob.getByRole('navigation', { name: 'Profile sections' })).toBeVisible();
  await expect(bob.getByRole('article').first()).toContainText('Only followers can see this');
  await bob.context().close();
});
