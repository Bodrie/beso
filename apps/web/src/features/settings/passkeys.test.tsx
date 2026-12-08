import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TEST_PASSWORD, alice, bob, testId } from '@/test/fixtures';
import { mockDb, signedInAs } from '@/test/msw/handlers';
import { renderApp } from '@/test/render';

// The browser's side of WebAuthn is the device's: here it is a stand-in that answers with a
// credential, or fails the way a browser does when the member closes the prompt.
const browser = vi.hoisted(() => ({
  startRegistration: vi.fn(),
  startAuthentication: vi.fn(),
}));
vi.mock('@simplewebauthn/browser', () => browser);

const credential = (id: string) => ({
  id,
  rawId: id,
  type: 'public-key',
  response: { clientDataJSON: 'e30' },
  clientExtensionResults: {},
});
/** A browser's own error: the name is what tells a closed prompt from a failure. */
const browserError = (name: string) => Object.assign(new Error(name), { name });

const card = async () => {
  const heading = await screen.findByRole('heading', { level: 2, name: 'Passkeys' });
  const section = heading.closest('[data-slot="card"]');
  if (!(section instanceof HTMLElement)) throw new Error('No Passkeys card');
  return within(section);
};

describe('passkeys (ADR 0027)', () => {
  beforeEach(() => {
    vi.stubGlobal('PublicKeyCredential', function PublicKeyCredential() {});
    browser.startRegistration.mockReset().mockResolvedValue(credential('cred-new'));
    browser.startAuthentication.mockReset().mockResolvedValue(credential('cred-alice'));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('adds a passkey after the password, lists it and removes it again', async () => {
    signedInAs(alice);
    renderApp('/settings');
    const user = userEvent.setup();

    const passkeys = await card();
    expect(await passkeys.findByText('You have no passkey yet.')).toBeInTheDocument();
    await user.click(passkeys.getByRole('button', { name: 'Add a passkey' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Add a passkey' }));

    // Nothing leaves the form without a name and the password.
    await user.click(dialog.getByRole('button', { name: 'Add passkey' }));
    expect(dialog.getByRole('alert')).toHaveTextContent('Give the passkey a name');
    await user.type(dialog.getByLabelText('Name'), 'Laptop');
    await user.type(dialog.getByLabelText('Your password'), 'Not-my-password-1');
    await user.click(dialog.getByRole('button', { name: 'Add passkey' }));
    // The API refuses a wrong password before the browser is asked for anything.
    expect(await dialog.findByRole('alert')).toHaveTextContent('Wrong password');
    expect(dialog.getByLabelText('Your password')).toBeInvalid();
    expect(browser.startRegistration).not.toHaveBeenCalled();

    await user.clear(dialog.getByLabelText('Your password'));
    await user.type(dialog.getByLabelText('Your password'), TEST_PASSWORD);
    await user.click(dialog.getByRole('button', { name: 'Add passkey' }));
    expect(await screen.findByText('“Laptop” can sign you in now')).toBeInTheDocument();
    expect(browser.startRegistration).toHaveBeenCalledWith({
      optionsJSON: expect.objectContaining({ challenge: expect.any(String) }),
    });
    expect(mockDb.passkeys).toMatchObject([
      { name: 'Laptop', userId: alice.id, credentialId: 'cred-new' },
    ]);

    const list = within(await passkeys.findByRole('list', { name: 'Your passkeys' }));
    expect(list.getByText('Laptop')).toBeInTheDocument();
    expect(list.getByText(/not used yet/)).toBeInTheDocument();
    await user.click(list.getByRole('button', { name: 'Remove Laptop' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Remove' }),
    );
    expect(await screen.findByText('“Laptop” was removed')).toBeInTheDocument();
    expect(mockDb.passkeys).toEqual([]);
    expect(await passkeys.findByText('You have no passkey yet.')).toBeInTheDocument();
  });

  it('keeps the form when the browser’s prompt is closed, and says when the device has one already', async () => {
    signedInAs(alice);
    renderApp('/settings');
    const user = userEvent.setup();

    await user.click(await (await card()).findByRole('button', { name: 'Add a passkey' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Add a passkey' }));
    await user.type(dialog.getByLabelText('Name'), 'Phone');
    await user.type(dialog.getByLabelText('Your password'), TEST_PASSWORD);

    browser.startRegistration.mockRejectedValueOnce(browserError('NotAllowedError'));
    await user.click(dialog.getByRole('button', { name: 'Add passkey' }));
    await waitFor(() => expect(browser.startRegistration).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(dialog.getByRole('button', { name: 'Add passkey' })).toBeEnabled());
    expect(dialog.queryByRole('alert')).toBeNull();
    expect(dialog.getByLabelText('Name')).toHaveValue('Phone');

    browser.startRegistration.mockRejectedValueOnce(browserError('InvalidStateError'));
    await user.click(dialog.getByRole('button', { name: 'Add passkey' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent(
      'This device already has a passkey for your account.',
    );
    expect(mockDb.passkeys).toEqual([]);
  });

  it('lists what the account has, synced ones marked, and says so where the browser cannot', async () => {
    signedInAs(alice);
    mockDb.passkeys.push(
      {
        id: testId('passkey', 1),
        name: 'Password manager',
        createdAt: '2026-12-01T10:00:00.000Z',
        lastUsedAt: '2026-12-07T10:00:00.000Z',
        synced: true,
        userId: alice.id,
        credentialId: 'cred-alice',
      },
      {
        id: testId('passkey', 2),
        name: 'Not mine',
        createdAt: '2026-12-01T10:00:00.000Z',
        lastUsedAt: null,
        synced: false,
        userId: bob.id,
        credentialId: 'cred-bob',
      },
    );
    vi.stubGlobal('PublicKeyCredential', undefined);
    renderApp('/settings');

    const passkeys = await card();
    const list = within(await passkeys.findByRole('list', { name: 'Your passkeys' }));
    expect(list.getAllByRole('listitem')).toHaveLength(1);
    expect(list.getByText('Password manager')).toBeInTheDocument();
    expect(list.getByText('Synced')).toBeInTheDocument();
    expect(list.getByText(/last used/)).toBeInTheDocument();
    // An old browser can still remove a passkey; it cannot make one.
    expect(passkeys.getByText('This browser cannot use passkeys.')).toBeInTheDocument();
    expect(passkeys.queryByRole('button', { name: 'Add a passkey' })).toBeNull();
  });

  it('signs in from the sign-in page with a passkey and no typing', async () => {
    mockDb.passkeys.push({
      id: testId('passkey', 1),
      name: 'Phone',
      createdAt: '2026-12-01T10:00:00.000Z',
      lastUsedAt: null,
      synced: false,
      userId: alice.id,
      credentialId: 'cred-alice',
    });
    renderApp('/login');
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Sign in with a passkey' }));
    // Signed in: the guard takes the visitor to the feed.
    expect(await screen.findByLabelText('New post')).toBeInTheDocument();
    expect(mockDb.user?.id).toBe(alice.id);
    expect(mockDb.passkeys[0]?.lastUsedAt).not.toBeNull();
    expect(browser.startAuthentication).toHaveBeenCalledTimes(1);
  });

  it('says nothing when the prompt is closed, and so in plain words when the passkey is refused', async () => {
    renderApp('/login');
    const user = userEvent.setup();
    const button = await screen.findByRole('button', { name: 'Sign in with a passkey' });

    browser.startAuthentication.mockRejectedValueOnce(browserError('NotAllowedError'));
    await user.click(button);
    await waitFor(() => expect(browser.startAuthentication).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(button).toBeEnabled());
    expect(screen.queryByRole('alert')).toBeNull();

    // A passkey the API does not know (removed in Settings, or of another site).
    browser.startAuthentication.mockResolvedValueOnce(credential('cred-unknown'));
    await user.click(button);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That passkey did not sign you in. Try again, or use your password.',
    );
    expect(screen.getByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  });

  it('offers no passkey button where the browser has no WebAuthn', async () => {
    vi.stubGlobal('PublicKeyCredential', undefined);
    renderApp('/login');

    expect(await screen.findByRole('button', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sign in with a passkey' })).toBeNull();
  });
});
