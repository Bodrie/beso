import { act, screen, waitFor, within } from '@testing-library/react';
import { type LinkCard, SOCKET_EVENTS } from '@beso/shared';
import { alice, bob, makePost, summaryOf } from '@/test/fixtures';
import { mockDb, signedInAs } from '@/test/msw/handlers';
import { renderApp } from '@/test/render';
import { fakeSocket } from '@/test/socket-mock';

const card: LinkCard = {
  url: 'https://example.com/reading',
  site: 'example.com',
  title: 'A reading list for the weekend',
  description: 'Twelve long reads, none of them about work.',
  image: { url: 'http://localhost:3000/api/v1/uploads/link/abc.webp', width: 1200, height: 630 },
};

const cardOf = (article: HTMLElement) =>
  within(article).queryByRole('link', { name: /reading list/ });

describe('link cards (ADR 0024)', () => {
  it('shows the card of a post’s link: the host, the title, the words and our copy of the picture', async () => {
    signedInAs(alice);
    mockDb.posts.unshift(
      makePost({
        author: summaryOf(bob),
        content: 'Worth it: https://example.com/reading',
        link: card,
      }),
      makePost({ author: summaryOf(bob), content: 'No link here' }),
    );
    renderApp('/');
    const feed = await screen.findByRole('feed', { name: 'Posts' });
    const [linked, plain] = within(feed).getAllByRole('article');
    if (!linked || !plain) throw new Error('two posts expected');

    const link = await within(linked).findByRole('link', { name: /reading list/ });
    // The whole card is one link out of the app, to the address the post carries.
    expect(link).toHaveAttribute('href', 'https://example.com/reading');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer nofollow');
    expect(link).toHaveAccessibleName(
      'example.com A reading list for the weekend Twelve long reads, none of them about work.',
    );
    // The picture is decoration, and it comes from our own storage.
    const picture = link.querySelector('img');
    expect(picture).toHaveAttribute('alt', '');
    expect(picture).toHaveAttribute('src', 'http://localhost:3000/api/v1/uploads/link/abc.webp');

    expect(cardOf(plain)).toBeNull();
  });

  it('is a card of words alone when the page had no picture or nothing to say', async () => {
    signedInAs(alice);
    mockDb.posts.unshift(
      makePost({
        author: summaryOf(bob),
        content: 'https://example.com/reading',
        link: { ...card, description: null, image: null },
      }),
    );
    renderApp('/');

    const link = await screen.findByRole('link', { name: /reading list/ });
    expect(link).toHaveAccessibleName('example.com A reading list for the weekend');
    expect(link.querySelector('img')).toBeNull();
  });

  it('draws the card on the member’s own post when the API has read the page', async () => {
    signedInAs(alice);
    const mine = makePost({ author: summaryOf(alice), content: 'https://example.com/reading' });
    const other = makePost({ author: summaryOf(bob), content: 'Something else' });
    mockDb.posts.unshift(mine, other);
    renderApp('/');
    const feed = await screen.findByRole('feed', { name: 'Posts' });
    await waitFor(() => expect(fakeSocket.connected).toBe(true));
    const [first, second] = within(feed).getAllByRole('article');
    if (!first || !second) throw new Error('two posts expected');
    expect(cardOf(first)).toBeNull();

    act(() => fakeSocket.serverEmit(SOCKET_EVENTS.postLink, { postId: mine.id, link: card }));

    expect(await within(first).findByRole('link', { name: /reading list/ })).toHaveAttribute(
      'href',
      card.url,
    );
    expect(cardOf(second)).toBeNull();

    // A push that is not what the contract says is dropped, not drawn.
    act(() =>
      fakeSocket.serverEmit(SOCKET_EVENTS.postLink, { postId: other.id, link: { title: 'x' } }),
    );
    await waitFor(() => expect(cardOf(second)).toBeNull());
  });
});
