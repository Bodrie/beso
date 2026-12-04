import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { alice, bob, carol, makeMessage } from '@/test/fixtures';
import { seedConversation, seedDirect } from '@/test/msw/db';
import { mockDb, signedInAs } from '@/test/msw/handlers';
import { renderApp } from '@/test/render';

/** The options button of the message that reads `text`. */
const optionsOf = (log: HTMLElement, text: string): HTMLElement => {
  const item = within(log).getByText(text).closest('li');
  if (!item) throw new Error(`No message reads ${text}`);
  return within(item).getByRole('button', { name: 'Message options' });
};
const pinnedBar = () => screen.queryByRole('button', { name: /^Pinned message\./ });

/** Alice and bob, with the address bob sent and alice's thanks. */
function seedChat() {
  const withBob = seedDirect(alice.id, bob.id);
  const address = makeMessage(withBob.id, bob.id, 'The address is 12 Oak Street');
  const thanks = makeMessage(withBob.id, alice.id, 'Thanks');
  mockDb.messages.push(address, thanks);
  return { withBob, address, thanks };
}

describe('pinning a message (R24)', () => {
  it('pins from the message menu: a bar under the header, and the ways to take it off', async () => {
    signedInAs(alice);
    const { withBob, address } = seedChat();
    renderApp(`/messages/${withBob.id}`);
    const user = userEvent.setup();
    const log = await screen.findByRole('log', { name: 'Conversation with Bob Brown' });
    await within(log).findByText('Thanks');
    expect(pinnedBar()).toBeNull();

    // Either side of a direct chat may pin, and whose message it is does not matter.
    await user.click(optionsOf(log, 'The address is 12 Oak Street'));
    await user.click(await screen.findByRole('menuitem', { name: 'Pin message' }));
    const bar = await screen.findByRole('button', { name: /^Pinned message\./ });
    expect(bar).toHaveTextContent('Bob: The address is 12 Oak Street');
    expect(mockDb.conversations[0]?.pinnedMessageId).toBe(address.id);

    // The pinned message's own menu offers to take the pin off; so does the bar.
    await user.click(optionsOf(log, 'The address is 12 Oak Street'));
    expect(await screen.findByRole('menuitem', { name: 'Unpin message' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Unpin message' }));
    await waitFor(() => expect(pinnedBar()).toBeNull());
    expect(mockDb.conversations[0]?.pinnedMessageId).toBeNull();
  });

  it('shows a group’s pin to everyone and leaves pinning to its admins', async () => {
    signedInAs(alice);
    // Bob made the group, so alice is a member without the role.
    const group = seedConversation('group', [bob.id, alice.id, carol.id], { title: 'Trip' });
    const meet = makeMessage(group.id, bob.id, 'Meet at the station');
    const mine = makeMessage(group.id, alice.id, 'On my way');
    mockDb.messages.push(meet, mine);
    group.pinnedMessageId = meet.id;
    renderApp(`/messages/${group.id}`);
    const user = userEvent.setup();
    const log = await screen.findByRole('log', { name: 'Group Trip' });
    await within(log).findByText('On my way');

    expect(await screen.findByRole('button', { name: /^Pinned message\./ })).toHaveTextContent(
      'Bob: Meet at the station',
    );
    expect(screen.queryByRole('button', { name: 'Unpin message' })).toBeNull();
    // Her own message keeps its menu, without a pin; the others' have none.
    expect(within(log).getAllByRole('button', { name: 'Message options' })).toHaveLength(1);
    await user.click(optionsOf(log, 'On my way'));
    expect(await screen.findByRole('menuitem', { name: 'Delete message' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /pin message/i })).toBeNull();
  });

  it('goes to a pinned message the thread has not loaded, with everything in between', async () => {
    signedInAs(alice);
    const withBob = seedDirect(alice.id, bob.id);
    // `makeMessage` dates each message a minute after the last: the first made is the oldest.
    const messages = Array.from({ length: 60 }, (_, index) =>
      makeMessage(withBob.id, index % 2 === 0 ? bob.id : alice.id, `Message ${index + 1}`),
    );
    mockDb.messages.push(...messages);
    const oldest = messages[0];
    mockDb.conversations[0]!.pinnedMessageId = oldest?.id ?? null;
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView');
    renderApp(`/messages/${withBob.id}`);
    const user = userEvent.setup();
    const log = await screen.findByRole('log', { name: 'Conversation with Bob Brown' });
    await within(log).findByText('Message 60');
    // One page is loaded; the pinned message is far above it and was fetched alone for the bar.
    expect(within(log).queryByText('Message 1')).toBeNull();
    const bar = await screen.findByRole('button', { name: /^Pinned message\./ });
    expect(bar).toHaveTextContent('Message 1');

    await user.click(bar);
    const found = await within(log).findByText('Message 1');
    // The history is in one piece: nothing between the loaded page and the message is missing.
    expect(within(log).getAllByRole('listitem')).toHaveLength(60);
    await waitFor(() => expect(scroll).toHaveBeenCalled());
    expect(scroll.mock.contexts.at(-1)).toBe(found.closest('li'));
  });
});

describe('searching inside a chat (R24)', () => {
  it('finds messages by their words and takes the thread to the one chosen', async () => {
    signedInAs(alice);
    const { withBob } = seedChat();
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView');
    renderApp(`/messages/${withBob.id}`);
    const user = userEvent.setup();
    const log = await screen.findByRole('log', { name: 'Conversation with Bob Brown' });
    await within(log).findByText('Thanks');

    await user.click(screen.getByRole('button', { name: 'Search this chat' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Search this chat' }));
    expect(dialog.getByText('Type at least 2 letters.')).toBeInTheDocument();
    const field = dialog.getByRole('searchbox', { name: 'Search this chat' });
    await user.type(field, 'zebra');
    expect(await dialog.findByText('No message contains “zebra”.')).toBeInTheDocument();

    await user.clear(field);
    await user.type(field, 'OAK');
    const results = await dialog.findByRole('list', { name: 'Messages found' });
    const hits = within(results).getAllByRole('button');
    expect(hits).toHaveLength(1);
    expect(hits[0]).toHaveTextContent('Bob Brown');
    expect(hits[0]).toHaveTextContent('The address is 12 Oak Street');

    await user.click(hits[0]!);
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Search this chat' })).toBeNull(),
    );
    await waitFor(() => expect(scroll).toHaveBeenCalled());
    expect(scroll.mock.contexts.at(-1)).toBe(
      within(log).getByText('The address is 12 Oak Street').closest('li'),
    );
  });
});
