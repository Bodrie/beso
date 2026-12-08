import { type Locator, expect, test } from '@playwright/test';
import { openHome } from './helpers.js';

// The API of this suite never goes out on the web (`LINK_PREVIEWS: 'off'`): the card below was
// seeded as if the page had been read, which is all the browser's side needs. Reading a page is
// covered by the API's own tests.
const ADDRESS = 'https://example.com/reading';
const TITLE = /Twelve long reads for a slow weekend/;

test.describe('link cards (ADR 0024)', () => {
  test('a post with a link shows the card of its page, with our copy of the picture', async ({
    page,
  }) => {
    await openHome(page);
    await page.goto('/tags/weekend');
    const post = page
      .getByRole('article')
      .filter({ hasText: 'Reading list for the #weekend' })
      .first();
    const card = post.getByRole('link', { name: TITLE });

    await expect(card).toBeVisible();
    await expect(card).toHaveAttribute('href', ADDRESS);
    await expect(card).toHaveAttribute('target', '_blank');
    await expect(card).toHaveAttribute('rel', /noopener/);
    await expect(card).toContainText('example.com');
    await expect(card).toContainText('Essays on mountains, bread and lighthouses');
    // The picture comes from our own storage, never from the linked site, and it is there.
    const picture = card.locator('img');
    await expect(picture).toHaveAttribute('src', /\/api\/v1\/uploads\/link\/[0-9a-f-]{36}\.webp$/);
    await card.scrollIntoViewIfNeeded();
    await expect
      .poll(() => picture.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth))
      .toBe(1200);
    // The link in the text stays what it was.
    await expect(post.getByRole('link', { name: 'example.com/reading' })).toHaveAttribute(
      'href',
      ADDRESS,
    );
  });

  test('a new post with an address we know has its card at once, one we do not know has none', async ({
    page,
  }) => {
    await openHome(page);
    const stamp = Date.now().toString(36);
    const box = page.getByLabel('New post');
    const publish = page.getByRole('button', { name: 'Post', exact: true });

    await box.fill(`Again ${stamp}: ${ADDRESS}#top`);
    await publish.click();
    const known = page
      .getByRole('article')
      .filter({ hasText: `Again ${stamp}` })
      .first();
    await expect(known.getByRole('link', { name: TITLE })).toBeVisible();

    await box.fill(`Elsewhere ${stamp}: https://example.org/${stamp}`);
    await publish.click();
    const unknown = page
      .getByRole('article')
      .filter({ hasText: `Elsewhere ${stamp}` })
      .first();
    await expect(unknown.getByRole('link', { name: `example.org/${stamp}` })).toBeVisible();
    await expect(unknown.getByRole('link')).not.toContainText(['Twelve long reads']);

    // Clean up: the feed and the tag pages of other specs stay as seeded.
    const remove = async (post: Locator) => {
      await post.getByRole('button', { name: 'Post options' }).click();
      await page.getByRole('menuitem', { name: 'Delete post' }).click();
      await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
      await expect(post).toHaveCount(0);
    };
    await remove(unknown);
    await remove(known);
  });
});
