import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { alice, bob, carol, makeUser, testId } from '@/test/fixtures';
import { mockDb, seedFollow, signedInAs } from '@/test/msw/handlers';
import { renderApp } from '@/test/render';

const rowOf = (list: HTMLElement, name: string) => {
  const row = within(list)
    .getAllByRole('listitem')
    .find((item) => within(item).queryByRole('link', { name }));
  if (!row) throw new Error(`No row for ${name}`);
  return within(row);
};

describe('follows in both directions (R20)', () => {
  it('offers "Follow back" to someone who follows the viewer; the note is for a mutual follow', async () => {
    signedInAs(alice);
    seedFollow(bob.id, alice.id);
    renderApp('/users');
    const user = userEvent.setup();

    const list = await screen.findByRole('list', { name: 'People' });
    // Carol does not follow alice: the plain word.
    expect(rowOf(list, 'Carol Clark').getByRole('button', { name: 'Follow' })).toBeInTheDocument();
    // Bob does: the button says so itself, and no note repeats it.
    const bobs = rowOf(list, 'Bob Brown');
    expect(bobs.queryByText('Follows you')).toBeNull();
    await user.click(bobs.getByRole('button', { name: 'Follow back' }));
    expect(bobs.getByRole('button', { name: 'Following' })).toBeInTheDocument();
    expect(bobs.getByText('Follows you')).toBeInTheDocument();
    await waitFor(() =>
      expect(mockDb.follows).toContainEqual({ followerId: alice.id, followingId: bob.id }),
    );

    // Taking the follow back leaves the offer where it was.
    await user.click(bobs.getByRole('button', { name: 'Following' }));
    expect(bobs.getByRole('button', { name: 'Follow back' })).toBeInTheDocument();
    expect(bobs.queryByText('Follows you')).toBeNull();
  });

  it('names the people the viewer follows among a member’s followers', async () => {
    signedInAs(alice);
    seedFollow(carol.id, bob.id);
    seedFollow(alice.id, carol.id);
    const first = renderApp('/u/bob');

    const header = within(await screen.findByRole('region', { name: 'Bob Brown' }));
    const line = await header.findByText(/^Followed by/);
    expect(line).toHaveTextContent('Followed by Carol Clark, who you follow');
    expect(within(line).getByRole('link', { name: 'Carol Clark' })).toHaveAttribute(
      'href',
      '/u/carol',
    );
    first.unmount();

    // Past three, two names and a number that leads to the followers.
    const more = ['Dan Dunn', 'Erin East', 'Finn Ford', 'Gina Gray'].map((name, index) =>
      makeUser({
        id: testId('user', 20 + index),
        username: name.split(' ')[0]!.toLowerCase(),
        name,
        email: `more${index}@example.com`,
      }),
    );
    mockDb.users.push(...more);
    for (const member of more) {
      seedFollow(member.id, bob.id);
      seedFollow(alice.id, member.id);
    }
    const second = renderApp('/u/bob');
    const crowded = within(await screen.findByRole('region', { name: 'Bob Brown' }));
    const many = await crowded.findByText(/^Followed by/);
    expect(many).toHaveTextContent('Followed by Carol Clark, Dan Dunn and 3 others you follow');
    expect(within(many).getByRole('link', { name: '3 others' })).toHaveAttribute(
      'href',
      '/u/bob/followers',
    );
    second.unmount();

    // Nobody the viewer follows follows carol, and one's own profile never asks.
    renderApp('/u/alice');
    const own = within(await screen.findByRole('region', { name: 'Alice Anderson' }));
    expect(own.getByRole('link', { name: /Followers$/ })).toBeInTheDocument();
    expect(own.queryByText(/^Followed by/)).toBeNull();
  });

  it('removes a follower after a confirmation, without blocking them', async () => {
    signedInAs(alice);
    seedFollow(bob.id, alice.id);
    seedFollow(alice.id, bob.id);
    renderApp('/u/bob');
    const user = userEvent.setup();

    const header = within(await screen.findByRole('region', { name: 'Bob Brown' }));
    expect(header.getByText('Follows you')).toBeInTheDocument();
    expect(header.getByRole('link', { name: '1 Following' })).toBeInTheDocument();
    await user.click(header.getByRole('button', { name: 'Profile options' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Remove this follower' }));
    const dialog = await screen.findByRole('alertdialog', {
      name: 'Remove @bob from your followers?',
    });
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }));

    expect(await screen.findByText('@bob no longer follows you')).toBeInTheDocument();
    await waitFor(() => expect(header.queryByText('Follows you')).toBeNull());
    expect(header.getByRole('link', { name: '0 Following' })).toBeInTheDocument();
    // Alice's own follow of bob is untouched, and bob is not blocked.
    expect(header.getByRole('button', { name: 'Following' })).toBeInTheDocument();
    expect(mockDb.follows).toEqual([{ followerId: alice.id, followingId: bob.id }]);
    expect(mockDb.blocks).toEqual([]);

    // Nothing left to remove: the menu no longer offers it.
    await user.click(header.getByRole('button', { name: 'Profile options' }));
    expect(await screen.findByRole('menuitem', { name: 'Block @bob' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Remove this follower' })).toBeNull();
  });

  it('copies a profile’s address from beside the handle, one’s own too', async () => {
    signedInAs(alice);
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    const first = renderApp('/u/bob');
    const user = userEvent.setup();

    const header = within(await screen.findByRole('region', { name: 'Bob Brown' }));
    await user.click(header.getByRole('button', { name: 'Copy link to profile' }));
    expect(await screen.findByText('Link copied')).toBeInTheDocument();
    expect(write).toHaveBeenLastCalledWith(`${window.location.origin}/u/bob`);
    first.unmount();

    renderApp('/u/alice');
    const own = within(await screen.findByRole('region', { name: 'Alice Anderson' }));
    await user.click(own.getByRole('button', { name: 'Copy link to profile' }));
    await waitFor(() =>
      expect(write).toHaveBeenLastCalledWith(`${window.location.origin}/u/alice`),
    );
  });
});
