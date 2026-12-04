import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ActivityType, SOCKET_EVENTS } from '@beso/shared';
import { alice, carol, makeActivity, makePost, summaryOf } from '@/test/fixtures';
import { mockDb, seedPosts, signedInAs } from '@/test/msw/handlers';
import { renderApp } from '@/test/render';
import { fakeSocket } from '@/test/socket-mock';

/** Carol does something and the push reaches alice, who follows her. */
function push(type: ActivityType, postId: string) {
  act(() =>
    fakeSocket.serverEmit(
      SOCKET_EVENTS.activityNew,
      makeActivity(type, {
        actor: summaryOf(carol),
        post: { id: postId, excerpt: 'Hot off the press' },
        createdAt: new Date().toISOString(),
      }),
    ),
  );
}

/** Carol's new post, on top of what the API would answer now. */
function carolPosts() {
  const post = makePost({ author: summaryOf(carol), content: 'Hot off the press' });
  mockDb.posts.unshift(post);
  return post;
}

const offer = () => screen.queryByRole('button', { name: 'New posts' });
const showTab = (state: 'hidden' | 'visible') => {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
  act(() => void document.dispatchEvent(new Event('visibilitychange')));
};

describe('new posts in the feed (R21)', () => {
  afterEach(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    vi.restoreAllMocks();
  });

  it('offers what followed people just posted and reads the top of the feed again on request', async () => {
    signedInAs(alice);
    seedPosts(2);
    renderApp('/');
    const user = userEvent.setup();
    const feed = await screen.findByRole('feed', { name: 'Posts' });
    await screen.findByRole('status', { name: 'Feed updates' });
    await waitFor(() => expect(fakeSocket.connected).toBe(true));
    expect(offer()).toBeNull();

    // The push comes; the feed under the reader stays as it is.
    push('POST_CREATED', carolPosts().id);
    const button = await screen.findByRole('button', { name: 'New posts' });
    expect(within(feed).getAllByRole('article')).toHaveLength(2);
    expect(within(feed).queryByText('Hot off the press')).toBeNull();

    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    await user.click(button);
    await waitFor(() =>
      expect(within(feed).getAllByRole('article')[0]).toHaveTextContent('Hot off the press'),
    );
    expect(within(feed).getAllByRole('article')).toHaveLength(3);
    expect(offer()).toBeNull();
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' });
    expect(document.getElementById('main')).toHaveFocus();
  });

  it('is raised by a post, a repost and a quote, not by what leaves the feed alone', async () => {
    signedInAs(alice);
    const [post] = seedPosts(1);
    renderApp('/');
    const user = userEvent.setup();
    await screen.findByRole('feed', { name: 'Posts' });
    await screen.findByRole('status', { name: 'Feed updates' });
    await waitFor(() => expect(fakeSocket.connected).toBe(true));
    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);

    push('POST_LIKED', post!.id);
    push('COMMENT_CREATED', post!.id);
    // The sidebar shows them, so they have arrived; the feed has nothing to offer.
    const card = await screen.findByRole('list', { name: 'Latest activity' });
    await waitFor(() => expect(within(card).getAllByRole('listitem')).toHaveLength(2));
    expect(offer()).toBeNull();

    for (const type of ['POST_REPOSTED', 'POST_QUOTED'] as const) {
      push(type, post!.id);
      // oxlint-disable-next-line no-await-in-loop -- one offer after the other
      await user.click(await screen.findByRole('button', { name: 'New posts' }));
      // oxlint-disable-next-line no-await-in-loop
      await waitFor(() => expect(offer()).toBeNull());
    }
  });

  it('has nothing to offer after a push that came before the feed was read', async () => {
    signedInAs(alice);
    seedPosts(1);
    renderApp('/activity');
    const user = userEvent.setup();
    await screen.findByRole('heading', { level: 1, name: 'Activity' });
    await waitFor(() => expect(fakeSocket.connected).toBe(true));

    push('POST_CREATED', carolPosts().id);
    await user.click(within(screen.getByRole('navigation', { name: 'Main' })).getByText('Home'));
    // The feed is read now, with carol's post in it: the offer would be stale.
    const feed = await screen.findByRole('feed', { name: 'Posts' });
    expect(within(feed).getAllByRole('article')[0]).toHaveTextContent('Hot off the press');
    await screen.findByRole('status', { name: 'Feed updates' });
    expect(offer()).toBeNull();
  });

  it('asks whether the feed moved on when the tab comes back after a while', async () => {
    signedInAs(alice);
    seedPosts(2);
    renderApp('/');
    await screen.findByRole('feed', { name: 'Posts' });
    await screen.findByRole('status', { name: 'Feed updates' });
    const start = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start);

    // Away for a moment: nobody is asked, whatever happened meanwhile.
    carolPosts();
    showTab('hidden');
    clock.mockReturnValue(start + 5_000);
    showTab('visible');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(offer()).toBeNull();

    // Away for a while (a phone that slept got no push): the top of the feed is compared.
    showTab('hidden');
    clock.mockReturnValue(start + 60_000);
    showTab('visible');
    expect(await screen.findByRole('button', { name: 'New posts' })).toBeInTheDocument();
  });

  it('stays quiet when the tab comes back to a feed that did not change', async () => {
    signedInAs(alice);
    seedPosts(2);
    renderApp('/');
    await screen.findByRole('feed', { name: 'Posts' });
    await screen.findByRole('status', { name: 'Feed updates' });
    const start = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start);

    showTab('hidden');
    clock.mockReturnValue(start + 60_000);
    showTab('visible');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    expect(offer()).toBeNull();
  });
});
