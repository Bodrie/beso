import { expect, test } from '@playwright/test';
import { ANONYMOUS, USERS, contextAs, openHome, registerAndConfirm } from './helpers.js';

test.describe('between members', () => {
  test('a follow shows up for both sides and the post author moderates comments', async ({
    page,
    browser,
  }) => {
    const bob = await (await contextAs(browser, 'bob')).newPage();

    // Bob makes sure he follows alice.
    await bob.goto(`/u/${USERS.alice.username}`);
    const header = bob.getByRole('region', { name: USERS.alice.name });
    await expect(header.getByRole('heading', { level: 1, name: USERS.alice.name })).toBeVisible();
    const following = header.getByRole('button', { name: 'Following' });
    if (!(await following.isVisible())) {
      await header.getByRole('button', { name: /^Follow( back)?$/ }).click();
    }
    await expect(following).toBeVisible();

    // Alice sees Bob among her followers and the badge on his profile.
    await openHome(page);
    await page.goto(`/u/${USERS.alice.username}/followers`);
    await expect(
      page.getByRole('list', { name: 'Followers' }).getByRole('link', { name: USERS.bob.name }),
    ).toBeVisible();
    await page.goto(`/u/${USERS.bob.username}`);
    await expect(
      page.getByRole('region', { name: USERS.bob.name }).getByText('Follows you'),
    ).toBeVisible();

    // Alice posts; Bob (a follower) sees it in his feed and comments; alice removes the comment.
    const text = `Moderation check ${Date.now()}`;
    await page.goto('/');
    await page.getByLabel('New post').fill(text);
    await page.getByRole('button', { name: 'Post', exact: true }).click();
    const alicePost = page.getByRole('article').filter({ hasText: text }).first();
    await expect(alicePost).toBeVisible();

    await bob.goto('/');
    const bobPost = bob.getByRole('article').filter({ hasText: text }).first();
    await expect(bobPost).toBeVisible();
    await bobPost.getByRole('button', { name: /^Comments/ }).click();
    await bobPost.getByLabel('Write a comment').fill('Bob was here');
    await bobPost.getByRole('button', { name: 'Send comment' }).click();
    await expect(bobPost.getByText('Bob was here')).toBeVisible();

    await alicePost.getByRole('button', { name: /^Comments/ }).click();
    await expect(alicePost.getByText('Bob was here')).toBeVisible();
    await alicePost.getByRole('button', { name: 'Comment options' }).click();
    await page.getByRole('menuitem', { name: 'Delete comment' }).click();
    await expect(alicePost.getByText('Bob was here')).toBeHidden();
    await expect(alicePost.getByRole('button', { name: /^Comments/ })).toContainText('0');

    // Clean up the post so other specs see the seeded feed.
    await alicePost.getByRole('button', { name: 'Post options' }).click();
    await page.getByRole('menuitem', { name: 'Delete post' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
    await expect(page.getByRole('article').filter({ hasText: text })).toHaveCount(0);
    await bob.context().close();
  });

  test('a follower is offered "Follow back", is removed without a block and may follow again', async ({
    page,
    browser,
  }) => {
    // A newcomer follows alice and bob; bob makes sure he follows alice.
    const context = await browser.newContext({ storageState: ANONYMOUS });
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const theirs = await context.newPage();
    const member = await registerAndConfirm(theirs);
    const bob = await (await contextAs(browser, 'bob')).newPage();
    await bob.goto(`/u/${USERS.alice.username}`);
    const asBob = bob.getByRole('region', { name: USERS.alice.name });
    await expect(asBob.getByRole('heading', { level: 1 })).toBeVisible();
    if (!(await asBob.getByRole('button', { name: 'Following' }).isVisible())) {
      await asBob.getByRole('button', { name: /^Follow( back)?$/ }).click();
    }
    await expect(asBob.getByRole('button', { name: 'Following' })).toBeVisible();
    await bob.context().close();

    await theirs.goto(`/u/${USERS.bob.username}`);
    const bobs = theirs.getByRole('region', { name: USERS.bob.name });
    await bobs.getByRole('button', { name: 'Follow', exact: true }).click();
    await expect(bobs.getByRole('button', { name: 'Following' })).toBeVisible();
    await theirs.goto(`/u/${USERS.alice.username}`);
    const alices = theirs.getByRole('region', { name: USERS.alice.name });
    await alices.getByRole('button', { name: 'Follow', exact: true }).click();
    await expect(alices.getByRole('button', { name: 'Following' })).toBeVisible();

    // The newcomer follows one of alice's followers, and her profile says who.
    await theirs.reload();
    await expect(alices.getByText(/^Followed by/)).toHaveText(
      `Followed by ${USERS.bob.name}, who you follow`,
    );
    // The profile's address, from beside the handle.
    await alices.getByRole('button', { name: 'Copy link to profile' }).click();
    await expect(theirs.getByText('Link copied')).toBeVisible();
    expect(await theirs.evaluate(() => navigator.clipboard.readText())).toMatch(/\/u\/alice$/);

    // Alice is offered to follow back, on the profile and in her list of followers.
    await page.goto(`/u/${member.username}`);
    const header = page.getByRole('region', { name: member.name });
    await expect(header.getByText('Follows you')).toBeVisible();
    await expect(header.getByRole('button', { name: 'Follow back' })).toBeVisible();
    await page.goto(`/u/${USERS.alice.username}/followers`);
    const row = page
      .getByRole('list', { name: 'Followers' })
      .getByRole('listitem')
      .filter({ hasText: member.name });
    await expect(row.getByRole('button', { name: 'Follow back' })).toBeVisible();

    // She removes the follower instead: no block, nobody told.
    await page.goto(`/u/${member.username}`);
    await header.getByRole('button', { name: 'Profile options' }).click();
    await page.getByRole('menuitem', { name: 'Remove this follower' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click();
    await expect(page.getByText(`@${member.username} no longer follows you`)).toBeVisible();
    await expect(header.getByText('Follows you')).toHaveCount(0);
    await expect(header.getByRole('button', { name: 'Follow', exact: true })).toBeVisible();

    // The newcomer still sees the whole profile, with the follow gone, and may follow again.
    await theirs.reload();
    await expect(alices.getByRole('button', { name: 'Follow', exact: true })).toBeVisible();
    await alices.getByRole('button', { name: 'Follow', exact: true }).click();
    await expect(alices.getByRole('button', { name: 'Following' })).toBeVisible();
    await context.close();
  });
});
