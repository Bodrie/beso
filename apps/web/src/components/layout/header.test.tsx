import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HttpResponse, http } from 'msw/http';
import { alice } from '@/test/fixtures';
import { apiError, mockDb, signedInAs } from '@/test/msw/handlers';
import { server } from '@/test/msw/server';
import { renderApp } from '@/test/render';

describe('Header', () => {
  it('toggles the theme and remembers it', async () => {
    signedInAs(alice);
    renderApp('/');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Switch to dark theme' }));

    await waitFor(() => expect(document.documentElement).toHaveClass('dark'));
    expect(window.localStorage.getItem('beso:theme')).toBe('dark');
    expect(screen.getByRole('button', { name: 'Switch to light theme' })).toBeInTheDocument();
  });

  it('opens the navigation with focus on the panel, not in the search box', async () => {
    signedInAs(alice);
    renderApp('/');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Open navigation' }));

    const sheet = await screen.findByRole('dialog', { name: 'Navigation' });
    // A focused field would bring a phone's keyboard up over the links.
    await waitFor(() => expect(sheet).toHaveFocus());
    await user.tab();
    expect(within(sheet).getByRole('searchbox')).toHaveFocus();
  });

  it('signs out from the account menu', async () => {
    signedInAs(alice);
    renderApp('/');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /account menu/i }));
    await user.click(await screen.findByRole('menuitem', { name: 'Sign out' }));

    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(await screen.findByText('Signed out')).toBeInTheDocument();
    expect(mockDb.calls.logout).toBe(1);
  });

  it('stays signed in, and says so, when the sign-out does not get through', async () => {
    // Audit 2026-12-18: the page used to show the sign-in form over a session still open.
    signedInAs(alice);
    server.use(
      http.post('*/api/v1/auth/logout', () => HttpResponse.error(), { once: true }),
      http.post('*/api/v1/auth/logout', () => apiError(503, 'SERVICE_UNAVAILABLE', 'restarting'), {
        once: true,
      }),
    );
    renderApp('/');
    const user = userEvent.setup();
    const signOut = async () => {
      await user.click(await screen.findByRole('button', { name: /account menu/i }));
      await user.click(await screen.findByRole('menuitem', { name: 'Sign out' }));
    };

    for (const attempt of ['no connection', 'the API restarting']) {
      // oxlint-disable-next-line no-await-in-loop -- one attempt after the other
      await signOut();
      // oxlint-disable-next-line no-await-in-loop -- as above
      const told = await screen.findAllByText(
        'Could not sign out. Check your connection and try again.',
      );
      expect(told.length, attempt).toBeGreaterThan(0);
      expect(screen.queryByRole('heading', { name: 'Sign in' }), attempt).toBeNull();
      expect(screen.queryByText('Signed out'), attempt).toBeNull();
      expect(screen.getByRole('button', { name: /account menu/i })).toBeInTheDocument();
    }
    expect(mockDb.calls.logout).toBe(0);

    await signOut();
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(mockDb.calls.logout).toBe(1);
  });
});
