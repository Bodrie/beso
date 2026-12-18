import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { UserPrivate } from '@beso/shared';
import { TEST_PASSWORD, alice } from '@/test/fixtures';
import { mockDb, signedInAs } from '@/test/msw/handlers';
import { renderApp } from '@/test/render';
import { googleMessage } from './google-messages';

// Connecting leaves the app for Google; the test only needs to know where the browser was sent.
const leave = vi.hoisted(() => ({ leaveTo: vi.fn() }));
vi.mock('@/lib/leave', () => leave);

const GOOGLE = { name: 'Continue with Google' };

/** Alice signed in with a Google account connected (the stored mock user is changed in place). */
const signedInWithGoogle = (overrides: Partial<UserPrivate> = {}) =>
  Object.assign(signedInAs(alice), { google: { email: 'alice@gmail.test' }, ...overrides });

const card = async () => {
  const heading = await screen.findByRole('heading', { level: 2, name: 'Google' });
  const section = heading.closest('[data-slot="card"]');
  if (!(section instanceof HTMLElement)) throw new Error('No Google card');
  return within(section);
};

describe('signing in with Google (ADR 0028)', () => {
  beforeEach(() => {
    leave.leaveTo.mockReset();
  });

  it('offers Google on the sign-in page where the server has it', async () => {
    mockDb.googleSignIn = true;
    renderApp('/login');

    // A plain link: the API sends the browser on to Google and brings it back signed in.
    expect(await screen.findByRole('link', GOOGLE)).toHaveAttribute(
      'href',
      '/api/v1/auth/google/start',
    );
  });

  it('shows no Google button where the server has none', async () => {
    renderApp('/login');

    await screen.findByRole('button', { name: 'Sign in' });
    await waitFor(() => expect(mockDb.calls.providers).toBe(1));
    expect(screen.queryByRole('link', GOOGLE)).not.toBeInTheDocument();
  });

  it('carries the invite along from a join page', async () => {
    mockDb.googleSignIn = true;
    renderApp('/join/welcome-from-alice');

    await screen.findByRole('heading', { name: 'Alice Anderson invited you to BeSo' });
    expect(await screen.findByRole('link', GOOGLE)).toHaveAttribute(
      'href',
      '/api/v1/auth/google/start?invite=welcome-from-alice',
    );
  });

  it('offers Google on the register page without an invite', async () => {
    mockDb.googleSignIn = true;
    renderApp('/register');

    expect(await screen.findByRole('link', GOOGLE)).toHaveAttribute(
      'href',
      '/api/v1/auth/google/start',
    );
  });

  it.each([
    ['exists', /already an account with that email address/],
    ['unverified', /Google has not confirmed that email address/],
    ['cancelled', /You left Google before finishing/],
    ['suspended', /This account is suspended/],
  ])('says why the browser came back without a session (%s)', async (outcome, sentence) => {
    mockDb.googleSignIn = true;
    renderApp(`/login?google=${outcome}`);

    expect(await screen.findByText(sentence)).toBeInTheDocument();
  });

  it('says nothing about an outcome it does not know', async () => {
    mockDb.googleSignIn = true;
    renderApp('/login?google=%3Cscript%3E');

    await screen.findByRole('link', GOOGLE);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('knows no outcome every object inherits, and does not fall over on one', async () => {
    // Audit 2026-12-18: `?google=__proto__` handed the page an object to render as text.
    expect(['__proto__', 'constructor', 'toString'].map(googleMessage)).toEqual([null, null, null]);
    mockDb.googleSignIn = true;
    renderApp('/login?google=__proto__');

    await screen.findByRole('link', GOOGLE);
    expect(screen.getByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('Settings → Google', () => {
  beforeEach(() => {
    leave.leaveTo.mockReset();
  });

  it('is not there where the server has no Google and none is connected', async () => {
    signedInAs(alice);
    renderApp('/settings');

    await screen.findByRole('heading', { level: 2, name: 'Passkeys' });
    await waitFor(() => expect(mockDb.calls.providers).toBe(1));
    expect(screen.queryByRole('heading', { level: 2, name: 'Google' })).not.toBeInTheDocument();
  });

  it('sends the browser to Google to connect', async () => {
    mockDb.googleSignIn = true;
    signedInAs(alice);
    renderApp('/settings');
    const user = userEvent.setup();

    const google = await card();
    await user.click(google.getByRole('button', { name: 'Connect Google' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Connect Google' }));

    // The password first, as for a passkey: a session alone adds no way in.
    await user.click(dialog.getByRole('button', { name: 'Continue to Google' }));
    expect(dialog.getByRole('alert')).toHaveTextContent('Enter your password');
    await user.type(dialog.getByLabelText('Your password'), 'Not-my-password-1');
    await user.click(dialog.getByRole('button', { name: 'Continue to Google' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('Wrong password');
    expect(dialog.getByLabelText('Your password')).toBeInvalid();
    expect(leave.leaveTo).not.toHaveBeenCalled();

    await user.clear(dialog.getByLabelText('Your password'));
    await user.type(dialog.getByLabelText('Your password'), TEST_PASSWORD);
    await user.click(dialog.getByRole('button', { name: 'Continue to Google' }));
    await waitFor(() =>
      expect(leave.leaveTo).toHaveBeenCalledWith('https://accounts.google.test/auth?state=mock'),
    );
  });

  it('shows the connected account and disconnects it', async () => {
    mockDb.googleSignIn = true;
    signedInWithGoogle();
    renderApp('/settings');
    const user = userEvent.setup();

    const google = await card();
    expect(google.getByText('alice@gmail.test')).toBeInTheDocument();
    await user.click(google.getByRole('button', { name: 'Disconnect Google' }));

    expect(await screen.findByText('Google was disconnected')).toBeInTheDocument();
    expect(await google.findByRole('button', { name: 'Connect Google' })).toBeInTheDocument();
    expect(mockDb.user?.google).toBeNull();
  });

  it('keeps a connected account on show after the server stopped offering Google', async () => {
    signedInWithGoogle();
    renderApp('/settings');

    const google = await card();
    expect(google.getByRole('button', { name: 'Disconnect Google' })).toBeInTheDocument();
  });

  it('asks an account without a password to set one before Google can go', async () => {
    mockDb.googleSignIn = true;
    signedInWithGoogle({ hasPassword: false });
    renderApp('/settings');
    const user = userEvent.setup();

    const google = await card();
    expect(google.getByText(/Google is the only way into this account/)).toBeInTheDocument();
    expect(google.queryByRole('button', { name: 'Disconnect Google' })).not.toBeInTheDocument();

    // The password card has no form to fill in: the way to a first password is the reset link.
    expect(screen.queryByLabelText('Current password')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Email me a link to set a password' }));
    expect(await screen.findByText(`We sent a link to ${alice.email}`)).toBeInTheDocument();
    expect(mockDb.calls.forgot).toBe(1);
    expect(screen.getByRole('button', { name: 'Link sent' })).toBeDisabled();
  });

  it('says that Google is connected when the browser comes back', async () => {
    mockDb.googleSignIn = true;
    signedInWithGoogle();
    renderApp('/settings?google=connected');

    expect(
      await screen.findByText('Google is connected. You can sign in with it now.'),
    ).toBeInTheDocument();
  });

  it('says why connecting did not work', async () => {
    mockDb.googleSignIn = true;
    signedInAs(alice);
    renderApp('/settings?google=taken');

    expect(
      await screen.findByText(/That Google account is connected to another account here/),
    ).toBeInTheDocument();
    expect((await card()).getByRole('button', { name: 'Connect Google' })).toBeInTheDocument();
  });
});
