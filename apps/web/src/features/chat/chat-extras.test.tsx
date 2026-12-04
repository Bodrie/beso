import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SOCKET_EVENTS } from '@beso/shared';
import { alice, bob, carol, makeMessage } from '@/test/fixtures';
import { seedConversation, seedDirect } from '@/test/msw/db';
import { mockDb, signedInAs } from '@/test/msw/handlers';
import { renderApp } from '@/test/render';
import { fakeSocket } from '@/test/socket-mock';

/** A message from `senderId` lands in the mock store and is pushed over the fake socket. */
const push = (conversationId: string, senderId: string, text: string) => {
  const message = makeMessage(conversationId, senderId, text);
  mockDb.messages.push(message);
  act(() => fakeSocket.serverEmit(SOCKET_EVENTS.messageNew, message));
};
const rowsOf = (name: string) =>
  within(screen.getByRole('list', { name })).getAllByRole('listitem');

describe('muting a chat (R22)', () => {
  it('silences it from the header: marked in the list, undone the same way', async () => {
    signedInAs(alice);
    const withBob = seedDirect(alice.id, bob.id);
    mockDb.messages.push(makeMessage(withBob.id, bob.id, 'Lunch?'));
    renderApp(`/messages/${withBob.id}`);
    const user = userEvent.setup();

    const toggle = await screen.findByRole('button', { name: 'Mute chat' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await user.click(toggle);
    expect(
      await screen.findByText('Chat muted: no sound, bubble or notification from it'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mute chat' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(mockDb.mutedConversations.has(withBob.id)).toBe(true);
    await waitFor(() => expect(rowsOf('Conversations')[0]).toHaveTextContent('Muted'));

    await user.click(screen.getByRole('button', { name: 'Mute chat' }));
    expect(await screen.findByText('Chat unmuted')).toBeInTheDocument();
    expect(mockDb.mutedConversations.has(withBob.id)).toBe(false);
    await waitFor(() => expect(rowsOf('Conversations')[0]).not.toHaveTextContent('Muted'));
  });

  it('keeps a silenced chat out of the unread total and raises no bubble for it', async () => {
    signedInAs(alice);
    const withBob = seedDirect(alice.id, bob.id);
    const withCarol = seedDirect(alice.id, carol.id);
    mockDb.messages.push(
      makeMessage(withBob.id, bob.id, 'Lunch?'),
      makeMessage(withCarol.id, carol.id, 'Hi'),
    );
    mockDb.mutedConversations.add(withBob.id);
    renderApp('/');
    await screen.findByLabelText('New post');
    await waitFor(() => expect(fakeSocket.connected).toBe(true));
    // Two chats with one unread message each; only carol's counts.
    expect(await screen.findByRole('link', { name: /Messages.*1 unread/ })).toBeInTheDocument();

    push(withBob.id, bob.id, 'Are you there?');
    push(withCarol.id, carol.id, 'Coffee?');
    // Carol's message is news; bob's arrives in silence.
    expect(
      await screen.findByRole('button', { name: 'Open chat with Carol Clark, 2 unread' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Open chat with Bob Brown/ })).toBeNull();
    expect(screen.getByRole('link', { name: /Messages.*2 unread/ })).toBeInTheDocument();
  });

  it('still counts on the chat itself, quietly', async () => {
    window.innerWidth = 390;
    signedInAs(alice);
    const withBob = seedDirect(alice.id, bob.id);
    mockDb.messages.push(makeMessage(withBob.id, bob.id, 'Lunch?'));
    mockDb.mutedConversations.add(withBob.id);
    renderApp('/messages');

    await screen.findByRole('list', { name: 'Conversations' });
    const row = rowsOf('Conversations')[0];
    expect(row).toHaveTextContent('Muted');
    expect(row).toHaveTextContent('Unread: 1');
    expect(screen.queryByRole('link', { name: /Messages.*unread/ })).toBeNull();
  });
});

describe('searching the chats (R22)', () => {
  it('finds chats by title and by the others in them, and gives the list back', async () => {
    window.innerWidth = 390;
    signedInAs(alice);
    const group = seedConversation('group', [alice.id, bob.id], { title: 'Hiking club' });
    const withCarol = seedDirect(alice.id, carol.id);
    mockDb.messages.push(
      makeMessage(group.id, bob.id, 'Saturday?'),
      makeMessage(withCarol.id, carol.id, 'Hi'),
    );
    renderApp('/messages');
    const user = userEvent.setup();
    await screen.findByRole('list', { name: 'Conversations' });
    expect(rowsOf('Conversations')).toHaveLength(2);

    const field = screen.getByRole('searchbox', { name: 'Search chats' });
    await user.type(field, 'hik');
    await screen.findByRole('list', { name: 'Chats matching hik' });
    expect(rowsOf('Chats matching hik')).toHaveLength(1);
    expect(rowsOf('Chats matching hik')[0]).toHaveTextContent('Hiking club');

    // By a member: the group bob is in. One's own name finds nothing.
    await user.clear(field);
    await user.type(field, 'bob');
    await screen.findByRole('list', { name: 'Chats matching bob' });
    expect(rowsOf('Chats matching bob')[0]).toHaveTextContent('Hiking club');
    await user.clear(field);
    await user.type(field, 'alice');
    expect(await screen.findByText('No chat matches “alice”.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Clear search' }));
    await screen.findByRole('list', { name: 'Conversations' });
    expect(rowsOf('Conversations')).toHaveLength(2);
  });
});
