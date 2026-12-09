import { SOCKET_EVENTS } from '@beso/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { alice, bob, carol, makeMessage, testId } from '@/test/fixtures';
import { mockDb, seedFollow, seedStory, signedInAs } from '@/test/msw/handlers';
import { seedDirect, toStory } from '@/test/msw/db';
import { renderApp } from '@/test/render';
import { fakeSocket } from '@/test/socket-mock';
import { showing } from './use-stories';

// jsdom loads no picture, so the real cropper would never have a frame to hand over. What the
// composer needs of it is the contract: a file in, the framed file out.
vi.mock('@/features/uploads/image-cropper', () => ({
  default: ({ file, onConfirm }: { file: File; onConfirm: (file: File) => void }) => (
    <button type="button" onClick={() => onConfirm(file)}>
      Use this
    </button>
  ),
}));

/** The stored member, as the fake API holds them. */
const stored = (id: string) => {
  const user = mockDb.users.find((item) => item.id === id);
  if (!user) throw new Error('No such member');
  return user;
};
const row = async () => within(await screen.findByRole('region', { name: 'Stories' }));
/** The open viewer; it is a lazy chunk, so the first look waits for it. */
const viewer = async () => within(await screen.findByRole('dialog', { name: 'Stories' }));
/** What the viewer announces: which story of whose is on show. */
const showingNow = async () => (await viewer()).getByRole('status').textContent;
/** The row as it reads, left to right. */
const rowNames = async () =>
  (await row()).getAllByRole('button').map((button) => button.getAttribute('aria-label'));
/** Whether the ring in a button of the row is the grey one: what the stylesheet reads. */
const ringSeen = (button: HTMLElement) =>
  button.querySelector('[data-seen]')?.getAttribute('data-seen');
const viewerClosed = () =>
  waitFor(() => expect(screen.queryByRole('dialog', { name: 'Stories' })).toBeNull());

describe('stories (ADR 0026)', () => {
  it('lines up the row: a way to add one, your own, then the unseen before the seen', async () => {
    signedInAs(alice);
    seedFollow(alice.id, bob.id);
    seedFollow(alice.id, carol.id);
    seedStory(stored(carol.id), { seenBy: [alice.id] });
    seedStory(stored(bob.id));
    seedStory(stored(bob.id));
    seedStory(stored(alice.id));
    renderApp('/');

    const stories = await row();
    await stories.findByRole('button', { name: 'Your story, 1 story' });
    expect(
      stories.getAllByRole('button').map((button) => button.getAttribute('aria-label')),
    ).toEqual([
      'New story',
      'Your story, 1 story',
      'Bob Brown’s story, new',
      'Carol Clark’s story, seen',
    ]);
  });

  it('leaves out the stories of people the viewer does not follow', async () => {
    signedInAs(alice);
    seedStory(stored(bob.id));
    renderApp('/');

    const stories = await row();
    await waitFor(() => expect(mockDb.calls.me).toBeGreaterThan(0));
    expect(await stories.findByRole('button', { name: 'New story' })).toBeInTheDocument();
    expect(stories.queryByRole('button', { name: /Bob Brown/ })).toBeNull();
  });

  it('turns the pages by keyboard and by pointer, marks what was opened, and closes', async () => {
    signedInAs(alice);
    seedFollow(alice.id, bob.id);
    seedFollow(alice.id, carol.id);
    // The row puts the newest unseen first: carol's is the older one, so bob comes before her.
    const carols = seedStory(stored(carol.id), { text: 'Rain on the roof' });
    const first = seedStory(stored(bob.id), { text: 'Coffee first' });
    seedStory(stored(bob.id), { text: 'Second cup', background: 'forest' });
    renderApp('/');
    const user = userEvent.setup();

    await user.click(await (await row()).findByRole('button', { name: 'Bob Brown’s story, new' }));
    const dialog = await screen.findByRole('dialog', { name: 'Stories' });
    expect(dialog).toHaveFocus();
    expect((await viewer()).getByText('Coffee first')).toBeInTheDocument();
    expect(await showingNow()).toBe('Story 1 of 2 by Bob Brown: Coffee first');
    // Opening it is what counts as having seen it.
    await waitFor(() => expect(first.seenBy).toEqual([alice.id]));

    // The arrows turn the pages: on within a member, then on to the next member, and back.
    await user.keyboard('{ArrowRight}');
    expect(await showingNow()).toBe('Story 2 of 2 by Bob Brown: Second cup');
    await user.keyboard('{ArrowRight}');
    expect(await showingNow()).toBe('Story 1 of 1 by Carol Clark: Rain on the roof');
    await waitFor(() => expect(carols.seenBy).toEqual([alice.id]));
    await user.keyboard('{ArrowLeft}');
    expect(await showingNow()).toBe('Story 2 of 2 by Bob Brown: Second cup');

    // The same by pointer: the two halves of the story are the buttons.
    await user.click((await viewer()).getByRole('button', { name: 'Previous story' }));
    expect(await showingNow()).toBe('Story 1 of 2 by Bob Brown: Coffee first');
    await user.click((await viewer()).getByRole('button', { name: 'Next story' }));
    expect(await showingNow()).toBe('Story 2 of 2 by Bob Brown: Second cup');

    // Pausing is a button, and Space when no control has the focus.
    await user.click((await viewer()).getByRole('button', { name: 'Pause' }));
    expect((await viewer()).getByRole('button', { name: 'Play' })).toBeInTheDocument();
    dialog.focus();
    await user.keyboard(' ');
    expect((await viewer()).getByRole('button', { name: 'Pause' })).toBeInTheDocument();

    // Past the last story of the last member the viewer closes; the row knows what was seen.
    await user.keyboard('{ArrowRight}');
    await user.keyboard('{ArrowRight}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Stories' })).toBeNull());
    const stories = await row();
    expect(stories.getByRole('button', { name: 'Bob Brown’s story, seen' })).toBeInTheDocument();
    expect(stories.getByRole('button', { name: 'Carol Clark’s story, seen' })).toBeInTheDocument();
  });

  it('moves a member behind the unopened ones once their last story was watched, and opens them from the first again', async () => {
    signedInAs(alice);
    seedFollow(alice.id, bob.id);
    seedFollow(alice.id, carol.id);
    seedStory(stored(carol.id), { text: 'Rain on the roof' });
    seedStory(stored(bob.id), { text: 'Coffee first' });
    seedStory(stored(bob.id), { text: 'Second cup' });
    renderApp('/');
    const user = userEvent.setup();
    const stories = await row();
    const unopened = ['New story', 'Bob Brown’s story, new', 'Carol Clark’s story, new'];

    const bobs = await stories.findByRole('button', { name: 'Bob Brown’s story, new' });
    expect(await rowNames()).toEqual(unopened);
    expect(ringSeen(bobs)).toBe('false');

    // One of his two watched: there is still something new, so nothing moves and the ring stays.
    await user.click(bobs);
    expect(await showingNow()).toBe('Story 1 of 2 by Bob Brown: Coffee first');
    await user.keyboard('{Escape}');
    await viewerClosed();
    expect(await rowNames()).toEqual(unopened);

    // Opened again he starts at the one not watched yet. With that all is seen: the ring goes
    // grey and he moves behind carol at once, without the row being read again.
    const feedReads = mockDb.calls.storyFeed;
    await user.click(stories.getByRole('button', { name: 'Bob Brown’s story, new' }));
    expect(await showingNow()).toBe('Story 2 of 2 by Bob Brown: Second cup');
    await user.keyboard('{Escape}');
    await viewerClosed();
    expect(await rowNames()).toEqual([
      'New story',
      'Carol Clark’s story, new',
      'Bob Brown’s story, seen',
    ]);
    expect(ringSeen(stories.getByRole('button', { name: 'Bob Brown’s story, seen' }))).toBe('true');
    expect(mockDb.calls.storyFeed).toBe(feedReads);

    // A member whose stories were all watched is watched from the first one again.
    await user.click(stories.getByRole('button', { name: 'Bob Brown’s story, seen' }));
    expect(await showingNow()).toBe('Story 1 of 2 by Bob Brown: Coffee first');
  });

  it('puts a member who shares a new story back in front, in colour, and opens them at the new one', async () => {
    signedInAs(alice);
    seedFollow(alice.id, bob.id);
    seedFollow(alice.id, carol.id);
    seedStory(stored(bob.id), { text: 'Coffee first', seenBy: [alice.id] });
    seedStory(stored(carol.id), { text: 'Rain on the roof' });
    renderApp('/');
    const user = userEvent.setup();
    await waitFor(() => expect(fakeSocket.connected).toBe(true));
    const stories = await row();
    await stories.findByRole('button', { name: 'Bob Brown’s story, seen' });
    expect(await rowNames()).toEqual([
      'New story',
      'Carol Clark’s story, new',
      'Bob Brown’s story, seen',
    ]);

    // Bob shares another one. The server says whose rows changed, and this row is read again.
    seedStory(stored(bob.id), { text: 'Second cup' });
    fakeSocket.serverEmit(SOCKET_EVENTS.storyNew, { userId: bob.id });
    const bobs = await stories.findByRole('button', { name: 'Bob Brown’s story, new' });
    expect(await rowNames()).toEqual([
      'New story',
      'Bob Brown’s story, new',
      'Carol Clark’s story, new',
    ]);
    expect(ringSeen(bobs)).toBe('false');

    // The one he shared before was watched already: the viewer starts at the new one.
    await user.click(bobs);
    expect(await showingNow()).toBe('Story 2 of 2 by Bob Brown: Second cup');
  });

  it('says seen of a member whose only unopened story ended while the tab stayed open', () => {
    const watched = toStory(seedStory(stored(bob.id), { seenBy: [alice.id] }), alice.id);
    const unopened = toStory(seedStory(stored(bob.id)), alice.id);
    const group = {
      user: watched.author,
      stories: [watched, unopened],
      seen: false,
      canReply: true,
    };
    const now = Date.now();
    expect(showing([group], now)).toMatchObject([{ seen: false }]);

    // The unopened one's day is over; the watched one still shows, and nothing is new any more.
    const ended = { ...unopened, expiresAt: new Date(now - 1000).toISOString() };
    expect(showing([{ ...group, stories: [watched, ended] }], now)).toMatchObject([
      { seen: true, stories: [{ id: watched.id }] },
    ]);
  });

  it('answers a story in the chat with its author, in words or with one press', async () => {
    signedInAs(alice);
    seedFollow(alice.id, bob.id);
    const story = seedStory(stored(bob.id), { text: 'Ask me anything' });
    renderApp('/');
    const user = userEvent.setup();
    await waitFor(() => expect(fakeSocket.connected).toBe(true));

    await user.click(await (await row()).findByRole('button', { name: 'Bob Brown’s story, new' }));
    await user.type(
      await (await viewer()).findByRole('textbox', { name: 'Answer Bob' }),
      'What is your sea?',
    );
    await user.click((await viewer()).getByRole('button', { name: 'Send answer' }));
    expect(await screen.findByText('Sent to Bob')).toBeInTheDocument();
    expect((await viewer()).getByRole('textbox', { name: 'Answer Bob' })).toHaveValue('');

    await user.click((await viewer()).getByRole('button', { name: 'Answer with ❤️' }));
    await waitFor(() => expect(mockDb.messages).toHaveLength(2));
    // Both went to the direct chat with bob, citing the story.
    const chat = seedDirect(alice.id, bob.id);
    expect(mockDb.messages.map((message) => [message.conversationId, message.content])).toEqual([
      [chat.id, 'What is your sea?'],
      [chat.id, '❤️'],
    ]);
    expect(mockDb.messages[0]?.story).toMatchObject({ id: story.id, text: 'Ask me anything' });
  });

  it('says so when the author takes no messages, instead of a box that would fail', async () => {
    signedInAs(alice);
    seedFollow(alice.id, bob.id);
    stored(bob.id).settings.messagesFrom = 'nobody';
    seedStory(stored(bob.id));
    renderApp('/');
    const user = userEvent.setup();

    await user.click(await (await row()).findByRole('button', { name: 'Bob Brown’s story, new' }));
    expect(await (await viewer()).findByText(/^Bob is not taking messages/)).toBeInTheDocument();
    expect((await viewer()).queryByRole('textbox')).toBeNull();
    // Reporting is in the menu of a story that is not one's own.
    await user.click((await viewer()).getByRole('button', { name: 'Story options' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Report story' }));
    expect(await screen.findByRole('dialog', { name: 'Report this story' })).toBeInTheDocument();
  });

  it('shows the author who opened their story, and lets them take it down', async () => {
    signedInAs(alice);
    seedStory(stored(alice.id), { text: 'Mine', seenBy: [bob.id] });
    renderApp('/');
    const user = userEvent.setup();

    await user.click(await (await row()).findByRole('button', { name: 'Your story, 1 story' }));
    await user.click(await (await viewer()).findByRole('button', { name: 'Seen by 1 member' }));
    const seenBy = within(await screen.findByRole('dialog', { name: 'Seen by' }));
    expect(await seenBy.findByRole('link', { name: 'Bob Brown' })).toBeInTheDocument();
    await user.keyboard('{Escape}');

    await user.click((await viewer()).getByRole('button', { name: 'Story options' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Take down' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Take down' }),
    );
    expect(await screen.findByText('Story taken down')).toBeInTheDocument();
    expect(mockDb.stories).toEqual([]);
    // Nothing left to show: the viewer goes, and so does "Your story".
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Stories' })).toBeNull());
    expect((await row()).queryByRole('button', { name: /^Your story/ })).toBeNull();
  });

  it('shares words on a ground the member picks', async () => {
    signedInAs(alice);
    renderApp('/');
    const user = userEvent.setup();

    await user.click(await (await row()).findByRole('button', { name: 'New story' }));
    const composer = within(await screen.findByRole('dialog', { name: 'New story' }));
    const share = composer.getByRole('button', { name: 'Share story' });
    expect(share).toBeDisabled();

    await user.type(composer.getByRole('textbox', { name: 'Your words' }), 'Morning swim');
    await user.click(composer.getByRole('radio', { name: 'Sunset' }));
    await user.click(share);

    expect(await screen.findByText('Your story is up for a day')).toBeInTheDocument();
    expect(mockDb.stories).toHaveLength(1);
    expect(mockDb.stories[0]).toMatchObject({
      text: 'Morning swim',
      background: 'sunset',
      image: null,
      author: { id: alice.id },
    });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New story' })).toBeNull());
    expect(
      await (await row()).findByRole('button', { name: 'Your story, 1 story' }),
    ).toBeInTheDocument();
  });

  it('shares a picture through the 9:16 frame, with a line under it', async () => {
    signedInAs(alice);
    renderApp('/');
    const user = userEvent.setup();

    await user.click(await (await row()).findByRole('button', { name: 'New story' }));
    const composer = within(await screen.findByRole('dialog', { name: 'New story' }));
    await user.upload(
      composer.getByLabelText('Story picture file'),
      new File(['sea'], 'sea.png', { type: 'image/png' }),
    );
    // The cropper stands in for the form until the frame is chosen.
    await user.click(await composer.findByRole('button', { name: 'Use this' }));
    await composer.findByRole('button', { name: 'Remove picture' });
    // A picture stands on no ground, and its words are a line under it.
    expect(composer.queryByRole('radio')).toBeNull();
    await user.type(
      composer.getByRole('textbox', { name: 'A line under the picture (optional)' }),
      'The sea',
    );
    await waitFor(() =>
      expect(composer.getByRole('button', { name: 'Share story' })).toBeEnabled(),
    );
    await user.click(composer.getByRole('button', { name: 'Share story' }));

    await waitFor(() => expect(mockDb.stories).toHaveLength(1));
    expect(mockDb.lastUpload?.name).toBe('sea.png');
    expect(mockDb.stories[0]).toMatchObject({ text: 'The sea', background: null });
    expect(mockDb.stories[0]?.image?.url).toMatch(/\/uploads\/story\//);
  });

  it('rings a profile picture while the member has a story, and opens it from there', async () => {
    signedInAs(alice);
    seedStory(stored(bob.id), { text: 'From my profile' });
    renderApp('/u/bob');
    const user = userEvent.setup();

    const header = within(await screen.findByRole('region', { name: 'Bob Brown' }));
    await user.click(await header.findByRole('button', { name: 'Open Bob Brown’s story' }));
    expect(await (await viewer()).findByText('From my profile')).toBeInTheDocument();
    await user.click((await viewer()).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Stories' })).toBeNull());
    // Seen now: the ring stays, quieter.
    expect(header.getByRole('button', { name: 'Open Bob Brown’s story' })).toHaveAttribute(
      'data-seen',
      'true',
    );
  });

  it('shows the story a chat message answers, and a frame once its day is over', async () => {
    signedInAs(alice);
    const chat = seedDirect(alice.id, bob.id);
    const story = seedStory(stored(alice.id), { text: 'Ask me anything' });
    mockDb.messages.push(
      makeMessage(chat.id, bob.id, 'What is your sea?', {
        story: {
          id: story.id,
          image: null,
          text: story.text,
          background: story.background,
          expiresAt: story.expiresAt,
        },
      }),
      makeMessage(chat.id, bob.id, 'And yesterday?', {
        story: {
          id: testId('story', 99),
          image: null,
          text: 'Long gone',
          background: 'ocean',
          expiresAt: new Date(Date.now() - 60_000).toISOString(),
        },
      }),
      makeMessage(chat.id, alice.id, 'Nice one', { story: { unavailable: true } }),
    );
    renderApp(`/messages/${chat.id}`);

    const log = within(await screen.findByRole('log'));
    expect(await log.findByText('Ask me anything')).toBeInTheDocument();
    expect(log.getByText('Answered your story')).toBeInTheDocument();
    // The second one's day ended while the tab held it; the third was gone on the server.
    expect(log.queryByText('Long gone')).toBeNull();
    expect(log.getAllByText('This story is no longer available')).toHaveLength(2);
  });

  it('puts a reported story in front of an admin, who can take it down', async () => {
    const me = signedInAs(alice);
    me.role = 'admin';
    const story = seedStory(stored(bob.id), { text: 'Something off' });
    mockDb.reports.push({
      id: testId('report', 1),
      targetType: 'story',
      targetId: story.id,
      reason: 'spam',
      details: null,
      status: 'open',
      createdAt: '2026-12-08T09:00:00.000Z',
      reporterId: carol.id,
    });
    renderApp('/admin');
    const user = userEvent.setup();

    const report = within(await screen.findByRole('list', { name: 'Reports' }));
    expect(await report.findByText('“Something off”')).toBeInTheDocument();
    await user.click(report.getByRole('button', { name: 'Delete story' }));
    await waitFor(() => expect(mockDb.stories).toEqual([]));
  });
});
