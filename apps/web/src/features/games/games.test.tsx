import { GAME_SOCKET_EVENTS } from '@beso/shared/games';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ActivityText } from '@/features/activities/activity-text';
import { NotificationText } from '@/features/notifications/notification-text';
import { alice, bob, carol, makeActivity, makeNotification } from '@/test/fixtures';
import { playInGame, seedGame } from '@/test/msw/games';
import { mockDb, signedInAs } from '@/test/msw/handlers';
import { renderApp, renderWithProviders } from '@/test/render';
import { fakeSocket } from '@/test/socket-mock';

/** White mates on the fourth move. */
const SCHOLARS_MATE = ['e4', 'e5', 'Bc4', 'Nc6', 'Qh5', 'Nf6', 'Qxf7#'];
/** White's b-pawn stands on b7 with b8 empty: its next step is a promotion. */
const TO_THE_LAST_RANK = ['a4', 'b5', 'axb5', 'a6', 'bxa6', 'Bb7', 'axb7', 'Nc6'];

/** The stored member, as the fake API holds them. */
const stored = (id: string) => {
  const user = mockDb.users.find((item) => item.id === id);
  if (!user) throw new Error('No such member');
  return user;
};
const invitation = { status: 'invited', turn: null, deadlineAt: null, startedAt: null } as const;
const section = async (name: string) => within(await screen.findByRole('region', { name }));
/** The board: sixty-four buttons named by their square and what stands on it. */
const board = async () => within(await screen.findByRole('region', { name: /^Chess board/ }));
const square = async (name: string) => (await board()).findByRole('button', { name });
/** Where the game stands, as the page says it. */
const standing = (words: string) =>
  waitFor(() => expect(screen.getByText(words, { selector: 'output' })).toBeInTheDocument());
const rowsOf = (list: ReturnType<typeof within>) =>
  list.getAllByRole('listitem').map((item: HTMLElement) => item.textContent);

describe('the games page (ADR 0032)', () => {
  it('lines up what waits for an answer, the games being played with your move first, and the rest', async () => {
    signedInAs(alice);
    seedGame(stored(bob.id), stored(alice.id), { ...invitation, createdById: bob.id });
    seedGame(stored(alice.id), stored(carol.id), { ...invitation, createdById: alice.id });
    seedGame(stored(alice.id), stored(carol.id), { played: ['d4'] });
    seedGame(stored(alice.id), stored(bob.id), { played: ['e4', 'e5'] });
    seedGame(stored(bob.id), stored(carol.id), { played: ['e4'], visibility: 'public' });
    seedGame(stored(bob.id), stored(alice.id), { played: SCHOLARS_MATE });
    renderApp('/games');
    const user = userEvent.setup();

    expect(await screen.findByRole('heading', { level: 1, name: 'Games' })).toBeInTheDocument();
    const invitations = await section('Invitations');
    expect(rowsOf(invitations)).toEqual([
      expect.stringContaining('Bob invited you'),
      expect.stringContaining('Waiting for Carol to answer'),
    ]);
    expect(
      invitations.getByRole('button', { name: 'Take back the invitation to Carol Clark' }),
    ).toBeInTheDocument();
    // The game that waits for her comes before the one that waits for carol.
    expect(rowsOf(await section('Your games'))).toEqual([
      expect.stringMatching(/Bob Brown.*3 days a move.*Your move/),
      expect.stringMatching(/Carol Clark.*Carol to move/),
    ]);
    expect(rowsOf(await section('Games to watch'))).toEqual([
      expect.stringMatching(/Bob Brown vs Carol Clark.*Carol to move/),
    ]);
    expect(rowsOf(await section('Finished'))).toEqual([
      expect.stringMatching(/Bob Brown.*Bob won by checkmate/),
    ]);

    // Accepted, the invitation is a game: bob has white, so it is his move.
    await user.click(invitations.getByRole('button', { name: 'Accept Bob Brown’s invitation' }));
    await waitFor(async () =>
      expect(rowsOf(await section('Your games'))).toContainEqual(
        expect.stringMatching(/Bob Brown.*Bob to move/),
      ),
    );
    expect(rowsOf(await section('Invitations'))).toHaveLength(1);
    // Declined or taken back, it is gone from the list.
    await user.click(
      (await section('Invitations')).getByRole('button', {
        name: 'Take back the invitation to Carol Clark',
      }),
    );
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Invitations' })).toBeNull());
  });

  it('says so when there is nothing yet, and sends an invitation from there', async () => {
    signedInAs(alice);
    renderApp('/games');
    const user = userEvent.setup();

    expect(await screen.findByRole('heading', { name: 'No games yet' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Invite someone' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Invite to a game of chess' }));
    const send = dialog.getByRole('button', { name: 'Send invitation' });
    expect(send).toBeDisabled();
    // Someone who takes no messages can still be asked to play: the picker is not about chat.
    stored(bob.id).canMessage = false;
    await user.type(dialog.getByRole('searchbox', { name: 'Search for someone to play' }), 'bob');
    await user.click(await dialog.findByRole('button', { name: /Bob Brown/ }));
    await user.click(dialog.getByRole('radio', { name: '10 min + 5 s' }));
    await user.click(dialog.getByRole('radio', { name: 'Black' }));
    await user.click(dialog.getByRole('radio', { name: 'Everyone' }));
    await user.click(send);

    // The invitation is a page of its own, waiting for the answer.
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Chess: Bob Brown vs Alice Anderson' }),
    ).toBeInTheDocument();
    await standing('Waiting for Bob to answer');
    expect(screen.getByText('10 min + 5 s · Everyone can watch')).toBeInTheDocument();
    expect(mockDb.games).toMatchObject([
      { status: 'invited', mode: 'live', visibility: 'public', createdById: alice.id },
    ]);
    await user.click(screen.getByRole('button', { name: 'Take the invitation back' }));
    await standing('Called off: this game does not count');
  });
});

describe('a game of chess (ADR 0032)', () => {
  it('plays a move by pressing two squares, and shows the answer when the server says the game changed', async () => {
    signedInAs(alice);
    const game = seedGame(stored(alice.id), stored(bob.id));
    renderApp(`/games/${game.id}`);
    const user = userEvent.setup();
    await waitFor(() => expect(fakeSocket.connected).toBe(true));

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Chess: Alice Anderson vs Bob Brown' }),
    ).toBeInTheDocument();
    await standing('Your move');
    expect(
      await screen.findByRole('region', { name: 'Chess board, white at the bottom' }),
    ).toBeInTheDocument();
    // A piece that cannot move is not picked up; one that can shows where it may go.
    await user.click(await square('e1, white king'));
    expect(await square('e1, white king')).not.toHaveAttribute('aria-pressed');
    const pawn = await square('e2, white pawn');
    await user.click(pawn);
    expect(pawn).toHaveAttribute('aria-pressed', 'true');
    expect(await square('e4')).toHaveAttribute('data-target', 'true');
    expect(await square('e5')).not.toHaveAttribute('data-target');

    await user.click(await square('e4'));
    expect(await square('e4, white pawn')).toBeInTheDocument();
    await standing('Bob to move');
    await waitFor(() => expect(game.moves.map((move) => move.notation)).toEqual(['e4']));
    // Not her move now: the typed field waits, and pressing her pieces does nothing.
    expect(screen.getByRole('textbox', { name: 'Your move, in notation' })).toBeDisabled();
    await user.click(await square('d2, white pawn'));
    expect(await square('d2, white pawn')).not.toHaveAttribute('aria-pressed');

    // Bob answers elsewhere; the server only says which game changed, and it is read again.
    expect(playInGame(game, 'e5')).toBeNull();
    fakeSocket.serverEmit(GAME_SOCKET_EVENTS.update, { gameId: game.id });
    expect(await square('e5, black pawn')).toBeInTheDocument();
    await standing('Your move');
    expect(
      within(screen.getByRole('table'))
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['e4', 'e5']);
  });

  it('takes a move typed in notation, and says why one cannot be played without asking the server', async () => {
    signedInAs(alice);
    const game = seedGame(stored(bob.id), stored(alice.id), { played: ['e4'] });
    renderApp(`/games/${game.id}`);
    const user = userEvent.setup();

    // She has black, so her side of the board is at the bottom.
    expect(
      await screen.findByRole('region', { name: 'Chess board, black at the bottom' }),
    ).toBeInTheDocument();
    const field = await screen.findByRole('textbox', { name: 'Your move, in notation' });
    await user.type(field, 'Ke7{Enter}');
    expect(await screen.findByText('Ke7 cannot be played here')).toBeInTheDocument();
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(game.moveCount).toBe(1);

    await user.clear(field);
    await user.type(field, 'Nf6');
    await user.click(screen.getByRole('button', { name: 'Play' }));
    expect(await square('f6, black knight')).toBeInTheDocument();
    await waitFor(() => expect(game.moves.map((move) => move.notation)).toEqual(['e4', 'Nf6']));
    expect(field).toHaveValue('');
    await standing('Bob to move');
  });

  it('asks which piece a pawn becomes on the last rank', async () => {
    signedInAs(alice);
    const game = seedGame(stored(alice.id), stored(bob.id), { played: TO_THE_LAST_RANK });
    renderApp(`/games/${game.id}`);
    const user = userEvent.setup();

    await user.click(await square('b7, white pawn'));
    await user.click(await square('b8'));
    const picker = within(await screen.findByRole('dialog', { name: 'Promote the pawn' }));
    expect(picker.getAllByRole('button').map((button) => button.textContent)).toEqual(
      expect.arrayContaining(['Queen', 'Rook', 'Bishop', 'Knight']),
    );
    expect(game.moveCount).toBe(TO_THE_LAST_RANK.length);
    await user.click(picker.getByRole('button', { name: 'Knight' }));
    expect(await square('b8, white knight')).toBeInTheDocument();
    await waitFor(() => expect(game.moves.at(-1)?.notation).toBe('b8=N'));
  });

  it('ends by a draw both take or by a resignation, each asked for in words', async () => {
    signedInAs(alice);
    const drawn = seedGame(stored(alice.id), stored(bob.id), {
      played: ['e4', 'e5'],
      drawOfferedBy: 1,
    });
    const { unmount } = renderApp(`/games/${drawn.id}`);
    const user = userEvent.setup();

    expect(await screen.findByText('Bob offers a draw.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Decline' }));
    await waitFor(() => expect(screen.queryByText('Bob offers a draw.')).toBeNull());
    await user.click(screen.getByRole('button', { name: 'Offer a draw' }));
    expect(
      await screen.findByRole('button', { name: 'Take back the draw offer' }),
    ).toBeInTheDocument();
    expect(drawn.drawOfferedBy).toBe(0);
    // Bob offers too, which is his yes.
    drawn.drawOfferedBy = 1;
    fakeSocket.serverEmit(GAME_SOCKET_EVENTS.update, { gameId: drawn.id });
    await user.click(await screen.findByRole('button', { name: 'Accept the draw' }));
    await standing('Draw by agreement');
    expect(screen.queryByRole('textbox', { name: 'Your move, in notation' })).toBeNull();
    unmount();

    const lost = seedGame(stored(alice.id), stored(bob.id), { played: ['e4', 'e5'] });
    renderApp(`/games/${lost.id}`);
    await user.click(await screen.findByRole('button', { name: 'Resign' }));
    const confirm = within(await screen.findByRole('alertdialog', { name: 'Resign this game?' }));
    expect(confirm.getByText('Bob wins the game.')).toBeInTheDocument();
    await user.click(confirm.getByRole('button', { name: 'Resign' }));
    await standing('You resigned: Bob won');
    expect(lost.result).toEqual({ winner: 1, reason: 'resignation' });
  });

  it('walks back through a finished game, and offers the rematch with the colours swapped', async () => {
    signedInAs(alice);
    const game = seedGame(stored(bob.id), stored(alice.id), { played: SCHOLARS_MATE });
    renderApp(`/games/${game.id}`);
    const user = userEvent.setup();

    await standing('Bob won by checkmate');
    const moves = within(await screen.findByRole('table'));
    expect(moves.getAllByRole('rowheader').map((cell) => cell.textContent)).toEqual([
      '1.',
      '2.',
      '3.',
      '4.',
    ]);
    expect(moves.getByRole('button', { name: 'Qxf7#' })).toHaveAttribute('aria-current', 'step');
    expect(await square('f7, white queen')).toBeInTheDocument();
    // Nothing to play in a game that is over.
    expect(screen.queryByRole('textbox', { name: 'Your move, in notation' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Previous move' }));
    expect(await square('f7, black pawn')).toBeInTheDocument();
    expect(moves.getByRole('button', { name: 'Nf6' })).toHaveAttribute('aria-current', 'step');
    expect(screen.getByText('Looking back: after move 3.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'First position' }));
    expect(await square('e2, white pawn')).toBeInTheDocument();
    expect(screen.getByText('Looking back: the start.')).toBeInTheDocument();
    await user.click(moves.getByRole('button', { name: 'Bc4' }));
    expect(await square('c4, white bishop')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Back to the game' }));
    expect(await square('f7, white queen')).toBeInTheDocument();
    expect(screen.queryByText(/^Looking back/)).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Offer a rematch' }));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Chess: Alice Anderson vs Bob Brown' }),
    ).toBeInTheDocument();
    await standing('Waiting for Bob to answer');
    expect(game.rematchId).toBe(mockDb.games.at(-1)?.id);
  });

  it('shows a game to someone watching: no moves to make, the count of those looking, the moves as they come', async () => {
    signedInAs(carol);
    const game = seedGame(stored(alice.id), stored(bob.id), {
      played: ['e4'],
      visibility: 'public',
    });
    renderApp(`/games/${game.id}`);
    await waitFor(() => expect(fakeSocket.connected).toBe(true));

    await standing('Bob to move');
    expect(
      await screen.findByRole('region', { name: 'Chess board, white at the bottom' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Your move, in notation' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Resign' })).toBeNull();
    // The socket was told which game is open, and says how many look.
    await waitFor(() =>
      expect(fakeSocket.emitted).toContainEqual({
        event: GAME_SOCKET_EVENTS.watch,
        payload: { gameId: game.id },
      }),
    );
    fakeSocket.serverEmit(GAME_SOCKET_EVENTS.watchers, { gameId: game.id, count: 3 });
    expect(await screen.findByText('3 watching')).toBeInTheDocument();

    expect(playInGame(game, 'c5')).toBeNull();
    fakeSocket.serverEmit(GAME_SOCKET_EVENTS.update, { gameId: game.id });
    expect(await square('c5, black pawn')).toBeInTheDocument();
    await standing('Alice to move');
  });

  it('says that a game is not there, for one between two others alone', async () => {
    signedInAs(carol);
    const game = seedGame(stored(alice.id), stored(bob.id), { visibility: 'players' });
    renderApp(`/games/${game.id}`);

    expect(
      await screen.findByRole('heading', { name: 'This game is not here' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'All games' })).toHaveAttribute('href', '/games');
  });
});

describe('what is said about games elsewhere', () => {
  const game = { id: '01a14900-0000-7000-8000-000000000001', type: 'chess' };

  /** The sentence of a game notification, as the list shows it; its link leads to the game. */
  const text = (
    type: Parameters<typeof makeNotification>[0],
    outcome: 'won' | 'lost' | 'drawn' | null,
  ) => {
    const { container, unmount } = renderWithProviders(
      <p>
        <NotificationText notification={makeNotification(type, { game: { ...game, outcome } })} />
      </p>,
    );
    // The sentence alone: the providers put a theme script beside it.
    const words = container.querySelector('p')?.textContent;
    expect(within(container).getByRole('link', { name: /game|invitation/ })).toHaveAttribute(
      'href',
      `/games/${game.id}`,
    );
    unmount();
    return words;
  };

  it('words the notifications, with the end told by how it went', () => {
    expect(text('GAME_INVITED', null)).toBe(
      'Bob Brown invited you to a game: answer the invitation',
    );
    expect(text('GAME_ACCEPTED', null)).toBe(
      'Bob Brown accepted your invitation to a game: open the game',
    );
    expect(text('GAME_TURN', null)).toBe('Bob Brown made a move: it is your turn: open the game');
    expect(text('GAME_ENDED', 'won')).toBe('You won your game against Bob Brown: see the game');
    expect(text('GAME_ENDED', 'lost')).toBe('Bob Brown won the game against you: see the game');
    expect(text('GAME_ENDED', 'drawn')).toBe(
      'Your game with Bob Brown ended in a draw: see the game',
    );
  });

  it('words a finished game in the activity of the people one follows', () => {
    const target = {
      id: carol.id,
      username: carol.username,
      name: carol.name,
      avatarUrl: null,
      ring: null,
    };
    const { container, unmount } = renderWithProviders(
      <p>
        <ActivityText activity={makeActivity('GAME_WON', { targetUser: target, game })} />
      </p>,
    );
    expect(container.querySelector('p')?.textContent).toBe('Bob Brown beat Carol Clark at chess');
    expect(within(container).getByRole('link', { name: 'chess' })).toHaveAttribute(
      'href',
      `/games/${game.id}`,
    );
    unmount();
    const drawn = renderWithProviders(
      <p>
        <ActivityText activity={makeActivity('GAME_DRAWN', { targetUser: target, game })} />
      </p>,
    );
    expect(drawn.container.querySelector('p')?.textContent).toBe(
      'Bob Brown and Carol Clark drew at chess',
    );
  });
});
