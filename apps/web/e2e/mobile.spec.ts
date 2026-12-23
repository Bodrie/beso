import { expect, test } from '@playwright/test';
import { USERS, contextAs, openHome } from './helpers.js';

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } });
  // Carol's conversations are shared by two tests here; keep them in order.
  test.describe.configure({ mode: 'default' });

  test('messages: empty state, new conversation, thread and back to the list', async ({
    browser,
  }) => {
    // Carol has no conversations in the seed.
    const carol = await (await contextAs(browser, 'carol')).newPage();
    await carol.setViewportSize({ width: 390, height: 844 });
    await carol.goto('/messages');
    await expect(carol.getByText('No conversations yet.')).toBeVisible();

    await carol.getByRole('button', { name: 'New message' }).click();
    const dialog = carol.getByRole('dialog', { name: 'New message' });
    await dialog.getByRole('searchbox').fill('bob');
    await dialog.getByRole('button', { name: /Bob Brown/ }).click();
    await expect(carol).toHaveURL(/\/messages\/[0-9a-f-]{36}$/);
    await expect(carol.getByRole('link', { name: 'Back to conversations' })).toBeVisible();
    // The conversation is the whole screen under the header: as wide as the header (the viewport
    // less the scrollbar gutter headless Chromium reserves; a phone has none), starting where it
    // ends and reaching the bottom, with no frame or padding around it.
    const header = await carol.getByRole('banner').boundingBox();
    const panel = await carol.getByRole('region', { name: 'Conversation' }).boundingBox();
    if (!header || !panel) throw new Error('The header or the conversation has no box');
    expect(panel).toMatchObject({ x: 0, width: header.width });
    expect(panel.y).toBeCloseTo(header.y + header.height, 0);
    expect(panel.y + panel.height).toBeCloseTo(844, 0);
    const text = `Hi from a phone ${Date.now()}`;
    await carol.getByRole('textbox', { name: `Message ${USERS.bob.name}` }).fill(text);
    await carol.keyboard.press('Enter');
    await expect(
      carol.getByRole('log', { name: `Conversation with ${USERS.bob.name}` }).getByText(text),
    ).toBeVisible();

    await carol.getByRole('link', { name: 'Back to conversations' }).click();
    await expect(carol).toHaveURL(/\/messages$/);
    await expect(
      carol.getByRole('list', { name: 'Conversations' }).getByRole('listitem').first(),
    ).toContainText(text);
    await carol.context().close();
  });

  test('profile tabs and the navigation sheet', async ({ page }) => {
    await openHome(page);
    await page.getByRole('button', { name: 'Open navigation' }).click();
    await page.getByRole('link', { name: 'People' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'People' })).toBeVisible();
    // Below xl the suggestions sit inline on the page.
    await expect(page.getByRole('list', { name: 'Suggestions' })).toBeVisible();

    await page.goto(`/u/${USERS.bob.username}`);
    await page.getByRole('link', { name: 'Followers', exact: true }).click();
    await expect(page).toHaveURL(/\/followers$/);
    await expect(
      page.getByRole('list', { name: 'Followers' }).getByRole('listitem').first(),
    ).toBeVisible();
    await page.getByRole('link', { name: 'Posts', exact: true }).click();
    await expect(page.getByRole('feed', { name: `Posts by ${USERS.bob.name}` })).toBeVisible();
  });

  test('the buttons of a profile stay inside its card', async ({ page }) => {
    // Beside the avatar they were wider than a phone and the card cut them off: on a narrow card
    // they are a row of their own. 360 px is the narrowest phone in common use.
    await page.setViewportSize({ width: 360, height: 800 });
    const card = page.getByRole('region').filter({ has: page.getByRole('heading', { level: 1 }) });
    const expectInside = async (names: (string | RegExp)[]) => {
      const frame = await card.boundingBox();
      if (!frame) throw new Error('The profile card has no box');
      const boxes = await Promise.all(
        names.map((name) =>
          card.getByRole('button', { name }).or(card.getByRole('link', { name })).boundingBox(),
        ),
      );
      for (const [index, box] of boxes.entries()) {
        if (!box) throw new Error(`${String(names[index])} has no box`);
        expect(box.x).toBeGreaterThanOrEqual(frame.x);
        expect(box.x + box.width).toBeLessThanOrEqual(frame.x + frame.width);
      }
    };

    await page.goto(`/u/${USERS.bob.username}`);
    await expect(card.getByRole('button', { name: 'Profile options' })).toBeVisible();
    await expectInside(['Message', /^Follow(ing| back)?$/, 'Profile options']);

    await page.goto(`/u/${USERS.alice.username}`);
    await expect(card.getByRole('button', { name: 'Invite friends' })).toBeVisible();
    await expectInside(['Edit profile', 'Invite friends']);
  });

  test('a follow request keeps its name on a narrow phone, the two answers under it', async ({
    browser,
  }) => {
    // Beside the name the two buttons left it 59 px at 360: on a phone they are a row of their
    // own under it, half the row each.
    const context = await contextAs(browser, 'dana');
    const dana = await context.newPage();
    await dana.setViewportSize({ width: 360, height: 800 });
    await dana.goto('/follow-requests');
    const row = dana.getByRole('list', { name: 'Follow requests' }).getByRole('listitem').first();
    await expect(row.getByRole('button', { name: /^Accept / })).toBeVisible();
    const [frame, accept, decline, name] = await Promise.all([
      row.boundingBox(),
      row.getByRole('button', { name: /^Accept / }).boundingBox(),
      row.getByRole('button', { name: /^Decline / }).boundingBox(),
      row.getByRole('link').first().boundingBox(),
    ]);
    if (!frame || !accept || !decline || !name) throw new Error('The request row has no box');
    expect(accept.y).toBeGreaterThanOrEqual(name.y + name.height);
    expect(accept.y).toBe(decline.y);
    // About half the row each (their words differ in width by a pixel or two).
    expect(Math.min(accept.width, decline.width)).toBeGreaterThan(frame.width / 3);
    expect(accept.x).toBeGreaterThanOrEqual(frame.x);
    expect(decline.x + decline.width).toBeLessThanOrEqual(frame.x + frame.width);
    expect(await dana.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      360,
    );
    await context.close();
  });

  test('"Follows you" sits under the follow button and its row is as tall as the others', async ({
    page,
  }) => {
    // Beside the name the note left a phone three letters of the name. The note is for a mutual
    // follow (until then the button says "Follow back", R20), so alice follows a follower back.
    await page.goto('/users');
    const rows = page.getByRole('list', { name: 'People' }).getByRole('listitem');
    const offer = rows.filter({ has: page.getByRole('button', { name: 'Follow back' }) }).first();
    await expect(offer).toBeVisible();
    const name = (await offer.getByRole('link').first().textContent()) ?? '';
    const follower = rows.filter({ has: page.getByRole('link', { name, exact: true }) });
    await expect(follower.getByText('Follows you')).toHaveCount(0);
    await follower.getByRole('button', { name: 'Follow back' }).click();
    await expect(follower.getByText('Follows you')).toBeVisible();

    const [row, other, button, note] = await Promise.all([
      follower.boundingBox(),
      rows.filter({ hasNotText: 'Follows you' }).first().boundingBox(),
      follower.getByRole('button', { name: 'Following' }).boundingBox(),
      follower.getByText('Follows you').boundingBox(),
    ]);
    if (!row || !other || !button || !note) throw new Error('A row of the list has no box');
    expect(row.height).toBe(other.height);
    expect(note.y).toBeGreaterThanOrEqual(button.y + button.height);
    expect(note.x).toBeGreaterThanOrEqual(button.x);
    expect(note.x + note.width).toBeLessThanOrEqual(button.x + button.width);

    // As it was: the follow taken back, the offer in its place.
    await follower.getByRole('button', { name: 'Following' }).click();
    await expect(follower.getByRole('button', { name: 'Follow back' })).toBeVisible();
  });

  test('a new message shows a bubble row at the top and opens as a full-width panel', async ({
    page,
    browser,
  }) => {
    // Carol on her phone, alice writing to her from the desktop.
    const carol = await (await contextAs(browser, 'carol')).newPage();
    await carol.setViewportSize({ width: 390, height: 844 });
    await openHome(carol);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/messages/with/carol');
    const text = `For your phone ${Date.now()}`;
    await page.getByRole('textbox', { name: `Message ${USERS.carol.name}` }).fill(text);
    await page.keyboard.press('Enter');

    const row = carol.getByRole('list', { name: 'Chat bubbles' });
    const bubble = row.getByRole('button', { name: /Open chat with Alice Anderson/ });
    await expect(bubble).toBeVisible();
    await bubble.click();
    const panel = carol.getByRole('dialog', { name: 'Chat with Alice Anderson' });
    await expect(panel.getByText(text)).toBeVisible();
    await panel.getByRole('button', { name: 'Minimise chat with Alice Anderson' }).click();
    await expect(panel).toBeHidden();
    await expect(bubble).toBeVisible();
    await carol.context().close();
  });

  test.describe('with a touch screen', () => {
    test.use({ hasTouch: true });

    test('messages carry no icons; a press-and-hold offers reactions and options', async ({
      page,
    }) => {
      await openHome(page);
      await page.goto('/messages/with/carol');
      const log = page.getByRole('log', { name: `Conversation with ${USERS.carol.name}` });
      await expect(log).toBeVisible();
      const text = `Held on a phone ${Date.now()}`;
      await page.getByRole('textbox', { name: `Message ${USERS.carol.name}` }).fill(text);
      await page.keyboard.press('Enter');
      const bubble = log.getByText(text);
      await expect(bubble).toBeVisible();
      // Measure the confirmed bubble: the optimistic one is swapped for it when the ack lands.
      await expect(log.getByText('Sending…')).toHaveCount(0);
      // A coarse pointer: no per-message toolbar at all.
      await expect(page.getByRole('button', { name: 'Add reaction' })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Message options' })).toHaveCount(0);

      // A real touch held on the bubble (Playwright has no long press; CDP sends the touch).
      const box = await bubble.boundingBox();
      if (!box) throw new Error('The bubble has no box');
      const cdp = await page.context().newCDPSession(page);
      const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
      await expect(page.getByRole('button', { name: 'Love' })).toBeVisible();
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await expect(page.getByRole('button', { name: 'Love' })).toBeVisible();
      await page.getByRole('button', { name: 'Edit message' }).tap();
      await expect(log.getByRole('textbox', { name: 'Edit message' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Love' })).toBeHidden();
    });

    test('every field a finger types in is 16px or more, or Safari zooms the page into it', async ({
      page,
    }) => {
      // Safari on iPhone and iPad zooms into a focused field whose text is under 16px and
      // stays zoomed after the keyboard closes (2026-12-23: the chat composer and the comment
      // box were 14px). Desktop keeps its smaller fields; a touch screen never gets them.
      const smallFields = () =>
        page.evaluate(() =>
          [
            ...document.querySelectorAll(
              'input:not([type=hidden],[type=checkbox],[type=radio],[type=file],[type=range]), textarea, select',
            ),
          ]
            .filter((field) => field.getClientRects().length > 0)
            .filter((field) => parseFloat(getComputedStyle(field).fontSize) < 16)
            .map((field) => field.getAttribute('aria-label') ?? field.id),
        );
      await openHome(page);
      await page
        .getByRole('button', { name: /^Comments/ })
        .first()
        .tap();
      await expect(page.getByRole('textbox', { name: 'Write a comment' })).toBeVisible();
      expect(await smallFields()).toEqual([]);

      await page.goto('/messages/with/carol');
      await expect(
        page.getByRole('textbox', { name: `Message ${USERS.carol.name}` }),
      ).toBeVisible();
      expect(await smallFields()).toEqual([]);

      await page.goto(`/u/${USERS.alice.username}`);
      const own = page.getByRole('article', { name: USERS.alice.name }).first();
      await own.getByRole('button', { name: 'Post options' }).tap();
      await page.getByRole('menuitem', { name: 'Edit post' }).tap();
      await expect(own.getByRole('textbox', { name: 'Edit post' })).toBeVisible();
      expect(await smallFields()).toEqual([]);
      await page.keyboard.press('Escape');
    });

    test('two quick taps on a post like it', async ({ page }) => {
      await openHome(page);
      const text = `Tap tap ${Date.now()}`;
      await page.getByLabel('New post').fill(text);
      await page.getByRole('button', { name: 'Post', exact: true }).tap();
      const post = page.getByRole('article').filter({ hasText: text }).first();
      const like = post.getByRole('button', { name: /^Like/ });
      await expect(like).toHaveAttribute('aria-pressed', 'false');

      // The taps go to a place on the screen. With the stories above the composer a new post
      // starts at the very bottom of a phone, under the toast that says it was posted: the
      // words are brought to the middle first.
      await post
        .getByText(text, { exact: true })
        .evaluate((element) => element.scrollIntoView({ block: 'center' }));
      const box = await post.getByText(text, { exact: true }).boundingBox();
      if (!box) throw new Error('The text has no box');
      const point = { x: box.x + 8, y: box.y + box.height / 2 };
      await page.touchscreen.tap(point.x, point.y);
      await page.touchscreen.tap(point.x, point.y);
      await expect(like).toHaveAttribute('aria-pressed', 'true');
      await expect(like).toContainText('1');

      await post.getByRole('button', { name: 'Post options' }).tap();
      await page.getByRole('menuitem', { name: 'Delete post' }).tap();
      await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).tap();
      await expect(page.getByRole('article').filter({ hasText: text })).toHaveCount(0);
    });

    test('a comment held with a finger offers reactions and its options', async ({ page }) => {
      await openHome(page);
      const article = page
        .getByRole('article')
        .filter({ has: page.getByRole('button', { name: /^Comments [1-9]/ }) })
        .first();
      await article.getByRole('button', { name: /^Comments \d+/ }).click();
      const comments = page.getByRole('region', { name: 'Comments' });
      // The author's name (the avatar link is aria-hidden): a held link must not open either.
      const bubble = comments.getByRole('listitem').first().getByRole('link').first();
      await expect(bubble).toBeVisible();
      await expect(comments.getByRole('button', { name: 'Add reaction' })).toHaveCount(0);
      await expect(comments.getByRole('button', { name: 'Comment options' })).toHaveCount(0);

      // The touch lands where the box is on screen, so the comment must be on screen first.
      await bubble.scrollIntoViewIfNeeded();
      const box = await bubble.boundingBox();
      if (!box) throw new Error('The comment has no box');
      const cdp = await page.context().newCDPSession(page);
      const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
      await expect(page.getByRole('button', { name: 'Love' })).toBeVisible();
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await expect(page.getByRole('button', { name: 'Love' })).toBeVisible();
      await expect(page.getByRole('button', { name: /^(Report|Edit) comment$/ })).toBeVisible();
      // The held author link did not open.
      await expect(page).toHaveURL(/\/$/);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('button', { name: 'Love' })).toBeHidden();
    });
  });
});
