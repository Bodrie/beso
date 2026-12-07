import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SOCKET_EVENTS } from '@beso/shared';
import { alice, carol, makeNotification, summaryOf, testId } from '@/test/fixtures';
import { mockDb, signedInAs } from '@/test/msw/handlers';
import { renderApp } from '@/test/render';
import { fakeSocket } from '@/test/socket-mock';

const post = { id: testId('post', 1), excerpt: 'Hello world' };
const READ_AT = '2026-10-15T09:00:00.000Z';

/** The header's bell, whatever it counts. */
const theBell = () =>
  within(screen.getByRole('banner')).getByRole('link', { name: /^Notifications/ });

describe('notifications', () => {
  it('counts the unread ones on the bell, the navigation and the tab, lists them newest first and reads them on opening', async () => {
    signedInAs(alice);
    mockDb.notifications.push(
      makeNotification('POST_LIKED', { post }),
      makeNotification('USER_FOLLOWED', { actor: summaryOf(carol) }),
      makeNotification('POST_COMMENTED', {
        post,
        comment: { id: testId('comment', 1), excerpt: 'Nice!' },
        readAt: READ_AT,
      }),
    );
    renderApp('/');
    const user = userEvent.setup();

    const banner = await screen.findByRole('banner');
    const bell = await within(banner).findByRole('link', { name: 'Notifications, 2 unread' });
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('link', { name: /^Notifications/ })).toHaveTextContent('2 unread');
    await waitFor(() => expect(document.title.startsWith('(2) ')).toBe(true));

    await user.click(bell);
    const list = await screen.findByRole('list', { name: 'Notifications' });
    const items = within(list).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual([
      expect.stringContaining('Unread: Bob Brown liked your post: “Hello world”'),
      expect.stringContaining('Unread: Carol Clark started following you'),
      expect.stringContaining('Bob Brown commented on your post: “Nice!”'),
    ]);
    expect(items[2]).not.toHaveTextContent('Unread');
    expect(within(list).getByRole('link', { name: '“Hello world”' })).toHaveAttribute(
      'href',
      `/p/${post.id}`,
    );
    expect(within(list).getByRole('link', { name: '“Nice!”' })).toHaveAttribute(
      'href',
      `/p/${post.id}?comment=${testId('comment', 1)}`,
    );

    // Opening the page read everything: the bell drops, the rows keep their marks.
    await waitFor(() => expect(mockDb.calls.notificationsRead).toBe(1));
    expect(within(banner).getByRole('link', { name: 'Notifications' })).toBeInTheDocument();
    expect(within(list).getAllByRole('listitem')[0]).toHaveTextContent('Unread');
  });

  it('puts a pushed notification on top and raises the bell', async () => {
    signedInAs(alice);
    mockDb.notifications.push(makeNotification('USER_FOLLOWED', { readAt: READ_AT }));
    renderApp('/notifications');
    const list = await screen.findByRole('list', { name: 'Notifications' });
    await waitFor(() => expect(mockDb.calls.notificationsRead).toBe(1));

    const pushed = makeNotification('MENTIONED_IN_COMMENT', {
      actor: summaryOf(carol),
      post,
      comment: { id: testId('comment', 2), excerpt: '@alice hi' },
    });
    act(() => fakeSocket.serverEmit(SOCKET_EVENTS.notificationNew, pushed));

    await waitFor(() =>
      expect(within(list).getAllByRole('listitem')[0]).toHaveTextContent(
        'Unread: Carol Clark mentioned you in a comment: “@alice hi”',
      ),
    );
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(
      within(screen.getByRole('banner')).getByRole('link', { name: 'Notifications, 1 unread' }),
    ).toBeInTheDocument();
  });

  it('reads several people doing the same thing as one line (R25)', async () => {
    signedInAs(alice);
    const dan = { ...summaryOf(carol), id: testId('user', 31), username: 'dan', name: 'Dan Dunn' };
    mockDb.notifications.push(
      // Past the names it carries: one name and the rest as a number.
      makeNotification('POST_LIKED', {
        post,
        others: 4,
        otherActors: [summaryOf(carol), dan],
      }),
      makeNotification('POST_REPOSTED', { post, others: 2, otherActors: [summaryOf(carol), dan] }),
      makeNotification('USER_FOLLOWED', { others: 1, otherActors: [summaryOf(carol)] }),
    );
    renderApp('/notifications');

    const list = await screen.findByRole('list', { name: 'Notifications' });
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      expect.stringContaining('Bob Brown, Carol Clark and 3 others liked your post: “Hello world”'),
      expect.stringContaining('Bob Brown, Carol Clark and Dan Dunn reposted your post'),
      expect.stringContaining('Bob Brown and Carol Clark started following you'),
    ]);
    // Every name leads to its profile.
    expect(within(list).getAllByRole('link', { name: 'Carol Clark' })).toHaveLength(3);
  });

  it('folds a pushed notification into the item about the same thing (R25)', async () => {
    signedInAs(alice);
    mockDb.notifications.push(makeNotification('POST_LIKED', { post, readAt: READ_AT }));
    renderApp('/notifications');
    const list = await screen.findByRole('list', { name: 'Notifications' });
    await waitFor(() => expect(fakeSocket.connected).toBe(true));
    // Carol likes the post bob already liked: one line, carol in front, and the bell goes up.
    const fromCarol = makeNotification('POST_LIKED', { actor: summaryOf(carol), post });
    act(() => fakeSocket.serverEmit(SOCKET_EVENTS.notificationNew, fromCarol));
    await waitFor(() =>
      expect(within(list).getAllByRole('listitem')[0]).toHaveTextContent(
        'Unread: Carol Clark and Bob Brown liked your post: “Hello world”',
      ),
    );
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    expect(theBell()).toHaveAccessibleName('Notifications, 1 unread');

    // The same like again (taken back and given again) changes neither the line nor the bell.
    act(() => fakeSocket.serverEmit(SOCKET_EVENTS.notificationNew, fromCarol));
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(1));
    expect(within(list).getAllByRole('listitem')[0]).toHaveTextContent(
      'Carol Clark and Bob Brown liked your post',
    );
    expect(theBell()).toHaveAccessibleName('Notifications, 1 unread');

    // A like of another post is an item of its own.
    act(() =>
      fakeSocket.serverEmit(
        SOCKET_EVENTS.notificationNew,
        makeNotification('POST_LIKED', {
          actor: summaryOf(carol),
          post: { id: testId('post', 2), excerpt: 'Another one' },
        }),
      ),
    );
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(2));
    expect(theBell()).toHaveAccessibleName('Notifications, 2 unread');
  });

  it('switches a kind of notification off and on in Settings (R25)', async () => {
    signedInAs(alice);
    renderApp('/settings');
    const user = userEvent.setup();

    const likes = await screen.findByRole('switch', { name: 'Likes and reactions' });
    expect(likes).toBeChecked();
    await user.click(likes);
    await waitFor(() => expect(mockDb.user?.settings.notificationsOff).toEqual(['likes']));
    await user.click(screen.getByRole('switch', { name: 'Badges' }));
    await waitFor(() =>
      expect(mockDb.user?.settings.notificationsOff).toEqual(['likes', 'badges']),
    );
    expect(screen.getByRole('switch', { name: 'Likes and reactions' })).not.toBeChecked();

    await user.click(screen.getByRole('switch', { name: 'Likes and reactions' }));
    await waitFor(() => expect(mockDb.user?.settings.notificationsOff).toEqual(['badges']));
    expect(screen.getByRole('switch', { name: 'Mentions' })).toBeChecked();
  });

  it('explains an empty list', async () => {
    signedInAs(alice);
    renderApp('/notifications');
    expect(await screen.findByRole('heading', { name: 'Nothing here yet' })).toBeInTheDocument();
    expect(screen.getByText(/follows you or mentions you/)).toBeInTheDocument();
  });

  it('catches the bell up on notifications pushed while the socket was away', async () => {
    signedInAs(alice);
    renderApp('/');
    const banner = await screen.findByRole('banner');
    expect(await within(banner).findByRole('link', { name: 'Notifications' })).toBeInTheDocument();
    await waitFor(() => expect(fakeSocket.connected).toBe(true));

    act(() => fakeSocket.transportClose());
    mockDb.notifications.unshift(makeNotification('USER_FOLLOWED', { actor: summaryOf(carol) }));
    act(() => fakeSocket.reconnect());

    expect(
      await within(banner).findByRole('link', { name: 'Notifications, 1 unread' }),
    ).toBeInTheDocument();
  });
});
