import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SOCKET_EVENTS } from '@beso/shared';
import { alice, bob, carol, makeNotification, summaryOf } from '@/test/fixtures';
import { mockDb, seedFollow, seedPosts, signedInAs } from '@/test/msw/handlers';
import { renderApp } from '@/test/render';
import { fakeSocket } from '@/test/socket-mock';

/** The stored member, as the fake API holds them (the fixtures are copied on every reset). */
const stored = (id: string) => {
  const user = mockDb.users.find((item) => item.id === id);
  if (!user) throw new Error('No such member');
  return user;
};
const makePrivate = (id: string) => {
  stored(id).isPrivate = true;
};
const ask = (requesterId: string, targetId: string) =>
  mockDb.followRequests.push({ requesterId, targetId });

const rowOf = (list: HTMLElement, name: string) => {
  const row = within(list)
    .getAllByRole('listitem')
    .find((item) => within(item).queryByRole('link', { name }));
  if (!row) throw new Error(`No row for ${name}`);
  return within(row);
};

describe('private accounts (ADR 0025)', () => {
  it('shows a stranger the header and why nothing is under it, and asks instead of following', async () => {
    signedInAs(alice);
    makePrivate(bob.id);
    seedFollow(carol.id, bob.id);
    seedPosts(2, { author: summaryOf(bob), followersOnly: true });
    renderApp('/u/bob');
    const user = userEvent.setup();

    const header = within(await screen.findByRole('region', { name: /Bob Brown/ }));
    expect(header.getByRole('heading', { level: 1 })).toHaveTextContent(
      'Bob Brown (private account)',
    );
    expect(screen.getByRole('heading', { name: 'This account is private' })).toBeInTheDocument();
    expect(screen.getByText(/^Follow Bob to see their posts/)).toBeInTheDocument();
    // The numbers stay; nothing leads under the header.
    expect(header.getAllByText('Followers')).not.toHaveLength(0);
    expect(header.queryByRole('link', { name: /Followers/ })).toBeNull();
    expect(screen.queryByRole('navigation', { name: 'Profile sections' })).toBeNull();
    expect(screen.queryByRole('article')).toBeNull();

    // A press asks; the button says so and stays pressed until the answer.
    await user.click(header.getByRole('button', { name: 'Follow' }));
    const requested = header.getByRole('button', { name: 'Requested' });
    expect(requested).toHaveAttribute('aria-pressed', 'true');
    expect(await screen.findByText(/^You asked to follow Bob/)).toBeInTheDocument();
    await waitFor(() =>
      expect(mockDb.followRequests).toEqual([{ requesterId: alice.id, targetId: bob.id }]),
    );
    expect(mockDb.follows).not.toContainEqual({ followerId: alice.id, followingId: bob.id });

    // Pressing it again takes the request back.
    await user.click(requested);
    expect(header.getByRole('button', { name: 'Follow' })).toBeInTheDocument();
    await waitFor(() => expect(mockDb.followRequests).toEqual([]));
  });

  it('opens to a follower, marks the posts as for followers and offers no repost of them', async () => {
    signedInAs(alice);
    makePrivate(bob.id);
    seedFollow(alice.id, bob.id);
    seedPosts(1, { author: summaryOf(bob), followersOnly: true, repostCount: 0 });
    renderApp('/u/bob');

    const post = within(await screen.findByRole('article'));
    expect(post.getByText('Only followers can see this')).toBeInTheDocument();
    expect(post.queryByRole('button', { name: /Repost/ })).toBeNull();
    expect(post.getByText('Reposts')).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Profile sections' })).toBeInTheDocument();
    expect(screen.queryByText('This account is private')).toBeNull();
  });

  it('opens the profile the moment the member accepts', async () => {
    signedInAs(alice);
    makePrivate(bob.id);
    ask(alice.id, bob.id);
    seedPosts(1, { author: summaryOf(bob), followersOnly: true });
    renderApp('/u/bob');

    expect(await screen.findByText(/^You asked to follow Bob/)).toBeInTheDocument();
    await waitFor(() => expect(fakeSocket.connected).toBe(true));

    // Bob says yes on his side; alice's tab hears of it.
    mockDb.followRequests = [];
    seedFollow(alice.id, bob.id);
    act(() =>
      fakeSocket.serverEmit(
        SOCKET_EVENTS.notificationNew,
        makeNotification('FOLLOW_ACCEPTED', { actor: summaryOf(bob) }),
      ),
    );

    expect(await screen.findByRole('article')).toBeInTheDocument();
    expect(screen.queryByText('This account is private')).toBeNull();
    const header = within(screen.getByRole('region', { name: /Bob Brown/ }));
    expect(header.getByRole('button', { name: 'Following' })).toBeInTheDocument();
  });

  it('answers the requests: a yes leaves the row with a follow back, a no takes it away', async () => {
    signedInAs(alice);
    makePrivate(alice.id);
    ask(bob.id, alice.id);
    ask(carol.id, alice.id);
    renderApp('/follow-requests');
    const user = userEvent.setup();

    expect(await screen.findByRole('heading', { name: 'Follow requests' })).toBeInTheDocument();
    const list = await screen.findByRole('list', { name: 'Follow requests' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);

    await user.click(rowOf(list, 'Bob Brown').getByRole('button', { name: 'Accept Bob Brown' }));
    expect(await screen.findByText('@bob follows you now')).toBeInTheDocument();
    expect(mockDb.follows).toContainEqual({ followerId: bob.id, followingId: alice.id });
    // Accepted, the row offers the other direction.
    expect(
      await rowOf(list, 'Bob Brown').findByRole('button', { name: 'Follow back' }),
    ).toBeInTheDocument();
    expect(rowOf(list, 'Bob Brown').queryByRole('button', { name: /Accept/ })).toBeNull();

    await user.click(
      rowOf(list, 'Carol Clark').getByRole('button', { name: 'Decline Carol Clark' }),
    );
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(1));
    expect(mockDb.followRequests).toEqual([]);
    expect(mockDb.follows).not.toContainEqual({ followerId: carol.id, followingId: alice.id });
  });

  it('tells an open account that nobody has to ask', async () => {
    signedInAs(alice);
    renderApp('/follow-requests');

    expect(await screen.findByText(/Your account is open, so nobody has to ask/)).toBeVisible();
    expect(await screen.findByText('Nobody is waiting')).toBeInTheDocument();
  });

  it('switches the account in Settings and says who is waiting', async () => {
    signedInAs(alice);
    renderApp('/settings');
    const user = userEvent.setup();

    const toggle = await screen.findByRole('switch', { name: 'Private account' });
    expect(toggle).not.toBeChecked();
    expect(screen.queryByRole('link', { name: 'Follow requests' })).toBeNull();

    await user.click(toggle);
    await waitFor(() => expect(mockDb.user?.isPrivate).toBe(true));
    expect(screen.getByRole('switch', { name: 'Private account' })).toBeChecked();
    const link = await screen.findByRole('link', { name: 'Follow requests' });
    expect(link).toHaveAttribute('href', '/follow-requests');
    expect(link.parentElement).toHaveTextContent('Follow requests: nobody is waiting');

    // Opening it again lets in whoever asked meanwhile.
    ask(bob.id, alice.id);
    await user.click(screen.getByRole('switch', { name: 'Private account' }));
    await waitFor(() => expect(mockDb.user?.isPrivate).toBe(false));
    expect(mockDb.follows).toContainEqual({ followerId: bob.id, followingId: alice.id });
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Follow requests' })).toBeNull());
  });

  it('carries the answer on the notification, and leads to the requests from the page', async () => {
    signedInAs(alice);
    makePrivate(alice.id);
    ask(carol.id, alice.id);
    mockDb.notifications.push(makeNotification('FOLLOW_REQUESTED', { actor: summaryOf(carol) }));
    renderApp('/notifications');
    const user = userEvent.setup();

    const list = await screen.findByRole('list', { name: 'Notifications' });
    const row = within(within(list).getAllByRole('listitem')[0]!);
    expect(row.getByText(/asked to follow you/)).toBeInTheDocument();
    const waiting = await screen.findByRole('link', { name: /^Follow requests/ });
    expect(waiting).toHaveAttribute('href', '/follow-requests');
    expect(waiting).toHaveTextContent('1 waiting');

    await user.click(row.getByRole('button', { name: 'Accept Carol Clark' }));
    expect(await screen.findByText('@carol follows you now')).toBeInTheDocument();
    expect(mockDb.follows).toContainEqual({ followerId: carol.id, followingId: alice.id });
    // Nobody is left waiting, so the way to the requests goes.
    await waitFor(() =>
      expect(screen.queryByRole('link', { name: /^Follow requests/ })).toBeNull(),
    );
  });
});
