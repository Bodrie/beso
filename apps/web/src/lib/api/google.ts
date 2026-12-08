import {
  type AuthProviders,
  type GoogleLink,
  authProvidersSchema,
  googleLinkSchema,
} from '@beso/shared';
import { api } from './client';

// Sign in with Google (ADR 0028). A module of its own: only lazy chunks ask these (the sign-in
// page's Google part, Settings), so they stay off the first paint that `lib/api/auth.ts` is on.

/** Which other ways in the server offers; asked without a session. */
export const fetchAuthProviders = (signal?: AbortSignal): Promise<AuthProviders> =>
  api.get('/auth/providers', authProvidersSchema, { signal, retryOnUnauthorized: false });

/**
 * Connecting Google from Settings: the password first (a wrong one is a field error), then
 * where to send the browser for the round trip.
 */
export const startGoogleLink = (password: string): Promise<GoogleLink> =>
  api.post('/auth/google/link', { password }, { schema: googleLinkSchema });

export const disconnectGoogle = (): Promise<void> => api.delete('/auth/google');
