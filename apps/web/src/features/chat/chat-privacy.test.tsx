import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { MessagesFrom } from '@beso/shared';
import { alice, bob, carol } from '@/test/fixtures';
import { mockDb, seedFollow, signedInAs } from '@/test/msw/handlers';
import { renderApp } from '@/test/render';

/** A member's own choice of who may write to them. */
function takesMessagesFrom(userId: string, messagesFrom: MessagesFrom) {
  const member = mockDb.users.find((user) => user.id === userId);
  if (!member) throw new Error('No such member');
  member.settings = { ...member.settings, messagesFrom };
}

describe('chat privacy (R23)', () => {
  it('saves who may write, the online status and "Seen" from Settings', async () => {
    signedInAs(alice);
    renderApp('/settings');
    const user = userEvent.setup();

    const who = await screen.findByRole('combobox', { name: 'Who can start a chat with you' });
    expect(who).toHaveValue('everyone');
    expect(who).toHaveAccessibleDescription(/who can add you to a group/);
    await user.selectOptions(who, 'People you follow');
    await waitFor(() => expect(mockDb.user?.settings.messagesFrom).toBe('following'));

    const online = screen.getByRole('switch', { name: 'Show when I am online' });
    expect(online).toBeChecked();
    await user.click(online);
    await waitFor(() => expect(mockDb.user?.settings.showOnline).toBe(false));

    const seen = screen.getByRole('switch', { name: 'Show when I have read messages' });
    await user.click(seen);
    await waitFor(() => expect(mockDb.user?.settings.showSeen).toBe(false));
    expect(
      screen.getByRole('switch', { name: 'Show when I have read messages' }),
    ).not.toBeChecked();
  });

  it('offers "Message" on a profile only where a chat may be started', async () => {
    signedInAs(alice);
    takesMessagesFrom(bob.id, 'following');
    const closed = renderApp('/u/bob');
    const header = within(await screen.findByRole('region', { name: 'Bob Brown' }));
    expect(header.getByRole('button', { name: 'Follow' })).toBeInTheDocument();
    expect(header.queryByRole('link', { name: 'Message' })).toBeNull();
    closed.unmount();

    // Bob follows alice: she is one of the people he takes messages from.
    seedFollow(bob.id, alice.id);
    renderApp('/u/bob');
    const open = within(await screen.findByRole('region', { name: 'Bob Brown' }));
    expect(await open.findByRole('link', { name: 'Message' })).toHaveAttribute(
      'href',
      '/messages/with/bob',
    );
  });

  it('says so, without a retry, when a chat with someone cannot be started', async () => {
    signedInAs(alice);
    takesMessagesFrom(bob.id, 'nobody');
    renderApp('/messages/with/bob');

    expect(
      await screen.findByRole('heading', { name: 'You cannot message this member' }),
    ).toBeInTheDocument();
    expect(screen.getByText('This member has limited who can message them')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(mockDb.conversations).toHaveLength(0);
  });

  it('shows who is not taking messages in the people picker, and does not offer them', async () => {
    signedInAs(alice);
    takesMessagesFrom(carol.id, 'nobody');
    renderApp('/messages');
    const user = userEvent.setup();

    const aside = within(await screen.findByRole('complementary', { name: 'Conversations' }));
    await user.click(await aside.findByRole('button', { name: 'New message' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'New message' }));
    const carolRow = await dialog.findByRole('button', { name: /Carol Clark/ });
    expect(carolRow).toBeDisabled();
    expect(carolRow).toHaveTextContent('not taking messages');
    expect(dialog.getByRole('button', { name: /Bob Brown/ })).toBeEnabled();
  });

  it('tells a member who hid their status why the online list is empty', async () => {
    // The stored member is the one that counts: `signedInAs` hands it back.
    const me = signedInAs(alice);
    me.settings = { ...me.settings, showOnline: false };
    renderApp('/');
    await screen.findByLabelText('New post');
    const sidebar = within(screen.getByRole('complementary', { name: 'Sidebar' }));
    expect(await sidebar.findByText(/You are hidden, so this list is too/)).toBeInTheDocument();
    expect(sidebar.queryByText('Nobody else is online right now.')).toBeNull();
  });
});
