import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { alice, bob, carol, summaryOf, testId } from '@/test/fixtures';
import { mockDb, seedPosts, signedInAs } from '@/test/msw/handlers';
import { renderApp } from '@/test/render';

const names = (list: HTMLElement) =>
  within(list)
    .getAllByRole('listitem')
    // The avatar's link is hidden from assistive technology: the first link is the name.
    .map((row) => within(row).getAllByRole('link')[0]?.textContent);

describe('who liked, reposted and quoted a post', () => {
  it('counts likes and reposts on the post page as the way to who did, with tabs between the lists', async () => {
    signedInAs(alice);
    const [post] = seedPosts(1, { likeCount: 2, likedByMe: true, repostCount: 1 });
    mockDb.postLikers.set(post!.id, [carol.id]);
    mockDb.postReposters.set(post!.id, [carol.id]);
    renderApp(`/p/${post!.id}`);
    const user = userEvent.setup();

    const article = await screen.findByRole('article', { name: 'Bob Brown' });
    expect(within(article).getByRole('link', { name: '1 repost' })).toHaveAttribute(
      'href',
      `/p/${post!.id}/reposts`,
    );
    await user.click(within(article).getByRole('link', { name: '2 likes' }));

    expect(await screen.findByRole('heading', { level: 1, name: 'Likes' })).toBeInTheDocument();
    await waitFor(() => expect(document.title).toBe('Likes of a post by Bob Brown · BeSo'));
    expect(screen.getByRole('link', { name: 'the post by Bob Brown' })).toHaveAttribute(
      'href',
      `/p/${post!.id}`,
    );
    const likes = await screen.findByRole('list', { name: 'People who liked this post' });
    expect(names(likes)).toEqual(['Alice Anderson', 'Carol Clark']);

    // A row is the people list's row: following from it works as anywhere.
    const carolRow = within(likes)
      .getAllByRole('listitem')
      .find((item) => within(item).queryByText('Carol Clark'));
    await user.click(within(carolRow!).getByRole('button', { name: 'Follow' }));
    expect(await within(carolRow!).findByRole('button', { name: 'Following' })).toBeInTheDocument();
    await waitFor(() =>
      expect(mockDb.follows).toContainEqual({ followerId: alice.id, followingId: carol.id }),
    );

    const tabs = screen.getByRole('navigation', { name: 'Lists of this post' });
    expect(within(tabs).getByRole('link', { name: 'Likes' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await user.click(within(tabs).getByRole('link', { name: 'Reposts' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Reposts' })).toBeInTheDocument();
    const reposts = await screen.findByRole('list', { name: 'People who reposted this post' });
    expect(names(reposts)).toEqual(['Carol Clark']);
  });

  it('says where the count went when every repost is a quote, and lists the quotes as posts', async () => {
    signedInAs(alice);
    const [original] = seedPosts(1, { author: summaryOf(alice), repostCount: 1 });
    seedPosts(1, {
      author: summaryOf(carol),
      content: 'My two cents',
      quotedPost: {
        id: original!.id,
        author: original!.author,
        content: original!.content,
        images: [],
        imageUrl: null,
        hasPoll: false,
        createdAt: original!.createdAt,
      },
    });
    renderApp(`/p/${original!.id}/reposts`);
    const user = userEvent.setup();

    expect(
      await screen.findByRole('heading', { name: 'Nobody reposted it as it is' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'your post' })).toHaveAttribute(
      'href',
      `/p/${original!.id}`,
    );

    await user.click(screen.getByRole('link', { name: 'Quotes' }));
    const quotes = await screen.findByRole('feed', { name: 'Posts that quote this post' });
    const cards = within(quotes).getAllByRole('article');
    expect(cards).toHaveLength(1);
    expect(cards[0]).toHaveTextContent('My two cents');
    expect(document.title).toBe('Quotes of a post by Alice Anderson · BeSo');
  });

  it('reads the list again after a like: the reader is in it at once', async () => {
    signedInAs(alice);
    const [post] = seedPosts(1, { likeCount: 1 });
    mockDb.postLikers.set(post!.id, [carol.id]);
    renderApp(`/p/${post!.id}`);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('link', { name: '1 like' }));
    const first = await screen.findByRole('list', { name: 'People who liked this post' });
    expect(names(first)).toEqual(['Carol Clark']);

    await user.click(screen.getByRole('link', { name: 'the post by Bob Brown' }));
    await user.click(await screen.findByRole('button', { name: 'Like 1' }));
    await waitFor(() => expect(mockDb.posts[0]?.likedByMe).toBe(true));
    await user.click(screen.getByRole('link', { name: '2 likes' }));
    await waitFor(() =>
      expect(names(screen.getByRole('list', { name: 'People who liked this post' }))).toEqual([
        'Alice Anderson',
        'Carol Clark',
      ]),
    );
  });

  it('offers the lists from a card’s menu once there is something in them', async () => {
    signedInAs(alice);
    const [quiet, liked] = seedPosts(2);
    liked!.repostCount = 1;
    mockDb.postReposters.set(liked!.id, [bob.id]);
    renderApp('/');
    const user = userEvent.setup();

    const feed = await screen.findByRole('feed');
    const [first, second] = within(feed).getAllByRole('article');
    expect(first).toHaveTextContent(quiet!.content);
    await user.click(within(first!).getByRole('button', { name: 'Post options' }));
    expect(await screen.findByRole('menuitem', { name: 'Copy link' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Likes and reposts' })).toBeNull();
    await user.keyboard('{Escape}');

    await user.click(within(second!).getByRole('button', { name: 'Post options' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Likes and reposts' }));
    // Nobody liked it, so the menu opens the list that has someone.
    expect(await screen.findByRole('heading', { level: 1, name: 'Reposts' })).toBeInTheDocument();
    const reposts = await screen.findByRole('list', { name: 'People who reposted this post' });
    expect(names(reposts)).toEqual(['Bob Brown']);
  });

  it('has empty lists for a post nobody touched, and no page for a gone post or an unknown list', async () => {
    signedInAs(alice);
    const [post] = seedPosts(1);
    const first = renderApp(`/p/${post!.id}/likes`);
    expect(await screen.findByRole('heading', { name: 'No likes yet' })).toBeInTheDocument();
    first.unmount();

    const second = renderApp(`/p/${post!.id}/quotes`);
    expect(await screen.findByRole('heading', { name: 'No quotes yet' })).toBeInTheDocument();
    second.unmount();

    const third = renderApp(`/p/${testId('post', 999)}/likes`);
    expect(await screen.findByRole('heading', { name: 'This post is gone' })).toBeInTheDocument();
    third.unmount();

    renderApp(`/p/${post!.id}/fans`);
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
  });
});

describe('the "Liked by" line', () => {
  it('names who liked a post under its actions, opens the list, and follows the viewer’s own like', async () => {
    signedInAs(alice);
    const [post] = seedPosts(1, { likeCount: 3, likers: [summaryOf(carol)] });
    renderApp('/');
    const user = userEvent.setup();

    const article = await screen.findByRole('article', { name: 'Bob Brown' });
    const line = within(article).getByRole('link', { name: 'Liked by Carol Clark and 2 others' });
    expect(line).toHaveAttribute('href', `/p/${post!.id}/likes`);

    await user.click(within(article).getByRole('button', { name: 'Like 3' }));
    expect(
      await within(article).findByRole('link', { name: 'Liked by you, Carol Clark and 2 others' }),
    ).toBeInTheDocument();
  });

  it('is the way to the likes on the post page, which then counts only the reposts', async () => {
    signedInAs(alice);
    const [post] = seedPosts(1, { likeCount: 2, repostCount: 1, likers: [summaryOf(carol)] });
    renderApp(`/p/${post!.id}`);

    const article = await screen.findByRole('article', { name: 'Bob Brown' });
    expect(
      within(article).getByRole('link', { name: 'Liked by Carol Clark and 1 other' }),
    ).toBeInTheDocument();
    expect(within(article).queryByRole('link', { name: '2 likes' })).not.toBeInTheDocument();
    expect(within(article).getByRole('link', { name: '1 repost' })).toBeInTheDocument();
  });
});
