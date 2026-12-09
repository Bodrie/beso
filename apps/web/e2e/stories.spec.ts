import { expect, test } from '@playwright/test';
import { ANONYMOUS, USERS, contextAs, registerAndConfirm } from './helpers.js';

// A throwaway member shares the story: the seeded members' rows are read by other specs.
test.use({ storageState: ANONYMOUS });

test('a story is shared, opened from the profile ring, answered in the chat and seen by its author', async ({
  page,
  browser,
}) => {
  // Nothing turns a page by itself here: the test opens and closes what it looks at.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const member = await registerAndConfirm(page);
  const text = `Today only ${Date.now()}`;

  const row = page.getByRole('region', { name: 'Stories' });
  await row.getByRole('button', { name: 'New story' }).click();
  const composer = page.getByRole('dialog', { name: 'New story' });
  await expect(composer.getByRole('button', { name: 'Share story' })).toBeDisabled();
  await composer.getByRole('textbox', { name: 'Your words' }).fill(text);
  await composer.getByRole('radio', { name: 'Forest' }).check({ force: true });
  await composer.getByRole('button', { name: 'Share story' }).click();
  await expect(page.getByText('Your story is up for a day')).toBeVisible();
  await expect(row.getByRole('button', { name: 'Your story, 1 story' })).toBeVisible();

  // Bob finds the ring on the member's picture, opens the story and answers it.
  const bobContext = await contextAs(browser, 'bob');
  const bob = await bobContext.newPage();
  await bob.emulateMedia({ reducedMotion: 'reduce' });
  await bob.goto(`/u/${member.username}`);
  const ring = bob.getByRole('button', { name: `Open ${member.name}’s story` });
  await expect(ring).toHaveAttribute('data-seen', 'false');
  await ring.click();
  const viewer = bob.getByRole('dialog', { name: 'Stories' });
  await expect(viewer.getByText(text, { exact: true })).toBeVisible();
  await viewer.getByRole('textbox', { name: /^Answer / }).fill('Lovely, where is that?');
  await viewer.getByRole('button', { name: 'Send answer' }).click();
  await expect(bob.getByText(/^Sent to /)).toBeVisible();
  await bob.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);
  await expect(ring).toHaveAttribute('data-seen', 'true');

  // Once he follows the member, the story is in the row above his feed, already seen.
  await bob
    .getByRole('region', { name: new RegExp(member.name) })
    .getByRole('button', { name: 'Follow', exact: true })
    .click();
  await bob.goto('/');
  await expect(
    bob
      .getByRole('region', { name: 'Stories' })
      .getByRole('button', { name: `${member.name}’s story, seen` }),
  ).toBeVisible();

  // The author sees who opened it, and finds the answer in the chat with the story above it.
  await page.reload();
  await row.getByRole('button', { name: 'Your story, 1 story' }).click();
  const mine = page.getByRole('dialog', { name: 'Stories' });
  await mine.getByRole('button', { name: 'Seen by 1 member' }).click();
  await expect(
    page.getByRole('dialog', { name: 'Seen by' }).getByRole('link', { name: USERS.bob.name }),
  ).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(mine).toHaveCount(0);

  await page.goto(`/messages/with/${USERS.bob.username}`);
  const log = page.getByRole('log');
  await expect(log.getByText('Lovely, where is that?')).toBeVisible();
  await expect(log.getByText('Answered your story')).toBeVisible();
  await expect(log.getByText(text, { exact: true })).toBeVisible();

  // Taken down, the answer keeps a frame and the ring is gone for bob.
  await page.goto('/');
  await row.getByRole('button', { name: 'Your story, 1 story' }).click();
  await mine.getByRole('button', { name: 'Story options' }).click();
  await page.getByRole('menuitem', { name: 'Take down' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Take down' }).click();
  await expect(page.getByText('Story taken down')).toBeVisible();
  await expect(row.getByRole('button', { name: /^Your story/ })).toHaveCount(0);
  await bob.goto(`/u/${member.username}`);
  await expect(bob.getByRole('heading', { level: 1, name: member.name })).toBeVisible();
  await expect(bob.getByRole('button', { name: `Open ${member.name}’s story` })).toHaveCount(0);
  await page.goto(`/messages/with/${USERS.bob.username}`);
  await expect(page.getByRole('log').getByText('This story is no longer available')).toBeVisible();

  // As it was for bob: he does not keep following a throwaway account.
  await bob
    .getByRole('region', { name: new RegExp(member.name) })
    .getByRole('button', { name: 'Following' })
    .click();
  await bobContext.close();
});

test('the row keeps the unseen in front, turns a ring new again when its member shares another story, and opens at that one', async ({
  page,
  browser,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const member = await registerAndConfirm(page);
  const first = `Morning ${Date.now()}`;
  const second = `Evening ${Date.now()}`;
  const row = page.getByRole('region', { name: 'Stories' });
  const shareStory = async (text: string) => {
    await row.getByRole('button', { name: 'New story' }).click();
    const composer = page.getByRole('dialog', { name: 'New story' });
    await composer.getByRole('textbox', { name: 'Your words' }).fill(text);
    await composer.getByRole('button', { name: 'Share story' }).click();
    await expect(composer).toHaveCount(0);
  };
  await shareStory(first);
  await expect(row.getByRole('button', { name: 'Your story, 1 story' })).toBeVisible();

  // Bob follows the member and finds the story in his row, in the ring that says new.
  const bobContext = await contextAs(browser, 'bob');
  const bob = await bobContext.newPage();
  await bob.emulateMedia({ reducedMotion: 'reduce' });
  await bob.goto(`/u/${member.username}`);
  await bob
    .getByRole('region', { name: new RegExp(member.name) })
    .getByRole('button', { name: 'Follow', exact: true })
    .click();
  await bob.goto('/');
  const bobRow = bob.getByRole('region', { name: 'Stories' });
  const theirs = bobRow.getByRole('button', { name: new RegExp(`^${member.name}’s story, `) });
  const viewer = bob.getByRole('dialog', { name: 'Stories' });
  /** The others' stories in bob's row, left to right: "new" or "seen". */
  const marks = () =>
    bobRow
      .getByRole('button', { name: /’s story, (new|seen)$/ })
      .evaluateAll((buttons) =>
        buttons.map((button) => (button.getAttribute('aria-label') ?? '').split(', ').at(-1)),
      );
  await expect(theirs).toHaveAccessibleName(`${member.name}’s story, new`);
  await expect(theirs.locator('[data-seen]')).toHaveAttribute('data-seen', 'false');

  // Watched, the ring goes grey and the member moves behind everyone with something unseen.
  await theirs.click();
  await expect(viewer.getByText(first, { exact: true })).toBeVisible();
  await bob.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);
  await expect(theirs).toHaveAccessibleName(`${member.name}’s story, seen`);
  await expect(theirs.locator('[data-seen]')).toHaveAttribute('data-seen', 'true');
  const after = await marks();
  expect(after.lastIndexOf('new')).toBeLessThan(after.indexOf('seen'));

  // The member shares another one. Bob does nothing: his row turns the ring new again and
  // puts the member in front, and opening it starts at the story he has not seen.
  await shareStory(second);
  await expect(theirs).toHaveAccessibleName(`${member.name}’s story, new`);
  await expect(
    bobRow.getByRole('button', { name: /’s story, (new|seen)$/ }).first(),
  ).toHaveAccessibleName(`${member.name}’s story, new`);
  await theirs.click();
  await expect(viewer.getByText(second, { exact: true })).toBeVisible();
  await bob.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);

  // All of it seen: opened again, it starts from the first.
  await expect(theirs).toHaveAccessibleName(`${member.name}’s story, seen`);
  await theirs.click();
  await expect(viewer.getByText(first, { exact: true })).toBeVisible();
  await bob.keyboard.press('Escape');

  // As it was for bob: he does not keep following a throwaway account.
  await bob.goto(`/u/${member.username}`);
  await bob
    .getByRole('region', { name: new RegExp(member.name) })
    .getByRole('button', { name: 'Following' })
    .click();
  await bobContext.close();
});

test('a story turns its page by itself when its six seconds are over', async ({ page }) => {
  await registerAndConfirm(page);
  const row = page.getByRole('region', { name: 'Stories' });
  await row.getByRole('button', { name: 'New story' }).click();
  const composer = page.getByRole('dialog', { name: 'New story' });
  await composer.getByRole('textbox', { name: 'Your words' }).fill('Blink and it is gone');
  await composer.getByRole('button', { name: 'Share story' }).click();
  await row.getByRole('button', { name: 'Your story, 1 story' }).click();

  const viewer = page.getByRole('dialog', { name: 'Stories' });
  await expect(viewer.getByText('Blink and it is gone', { exact: true })).toBeVisible();
  // Paused, it waits past its time; let go, the last story closes the viewer when it ends.
  await viewer.getByRole('button', { name: 'Pause' }).click();
  await page.waitForTimeout(6500);
  await expect(viewer).toBeVisible();
  await viewer.getByRole('button', { name: 'Play' }).click();
  await expect(viewer).toHaveCount(0, { timeout: 10_000 });
});
