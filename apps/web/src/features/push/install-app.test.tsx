import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { alice } from '@/test/fixtures';
import { signedInAs } from '@/test/msw/handlers';
import { renderApp } from '@/test/render';

const IPHONE_SAFARI =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';
const MAC_SAFARI =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15';
const MAC_CHROME =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';

let agent: { mockRestore: () => void } | undefined;
const browseWith = (userAgent: string) => {
  agent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent);
};

const openAccountMenu = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(await screen.findByRole('button', { name: /account menu/ }));
  return screen.findByRole('menu');
};

afterEach(() => {
  agent?.mockRestore();
  Reflect.deleteProperty(navigator, 'standalone');
});

describe('installing the app where the browser makes no offer', () => {
  it('shows the Home Screen steps on an iPhone', async () => {
    browseWith(IPHONE_SAFARI);
    signedInAs(alice);
    const user = userEvent.setup();
    renderApp('/');

    await openAccountMenu(user);
    await user.click(screen.getByRole('menuitem', { name: 'Install app' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add BeSo to your Home Screen' });
    expect(within(dialog).getByText(/Add to Home Screen/, { selector: 'strong' })).toBeVisible();
    expect(within(dialog).getAllByRole('listitem')).toHaveLength(4);

    await user.click(within(dialog).getByRole('button', { name: 'Got it' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('offers nothing once it runs from the Home Screen', async () => {
    browseWith(IPHONE_SAFARI);
    Object.defineProperty(navigator, 'standalone', { configurable: true, value: true });
    signedInAs(alice);
    const user = userEvent.setup();
    renderApp('/');

    const menu = await openAccountMenu(user);
    expect(within(menu).queryByRole('menuitem', { name: 'Install app' })).not.toBeInTheDocument();
  });

  it('shows the Dock steps in Safari on a Mac, from Settings too', async () => {
    browseWith(MAC_SAFARI);
    signedInAs(alice);
    const user = userEvent.setup();
    renderApp('/settings');

    await user.click(await screen.findByRole('button', { name: 'Install BeSo' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add BeSo to your Dock' });
    expect(within(dialog).getByText('Add to Dock')).toBeVisible();
  });

  it('leaves Chrome on a Mac to its own offer', async () => {
    browseWith(MAC_CHROME);
    signedInAs(alice);
    const user = userEvent.setup();
    renderApp('/');

    const menu = await openAccountMenu(user);
    expect(within(menu).queryByRole('menuitem', { name: 'Install app' })).not.toBeInTheDocument();
  });
});
