import { type MeResponse, meResponseSchema } from '@beso/shared';
import {
  type Passkey,
  type PasskeyList,
  type PasskeyOptions,
  passkeyListSchema,
  passkeyOptionsSchema,
  passkeySchema,
} from '@beso/shared/passkeys';
import { api } from './client';

/**
 * Passkeys (ADR 0027). Only the lazy passkey code imports this (and the schemas it reads
 * with): the sign-in page shows a button and loads the rest when it is pressed.
 */
export const fetchPasskeys = (signal?: AbortSignal): Promise<PasskeyList> =>
  api.get('/auth/passkeys', passkeyListSchema, { signal });

/** Adding one starts with the password; the answer is what the browser's prompt needs. */
export const passkeyRegistrationOptions = (password: string): Promise<PasskeyOptions> =>
  api.post('/auth/passkeys/options', { password }, { schema: passkeyOptionsSchema });

export const addPasskey = (name: string, response: unknown): Promise<Passkey> =>
  api.post('/auth/passkeys', { name, response }, { schema: passkeySchema });

export const removePasskey = (id: string): Promise<void> => api.delete(`/auth/passkeys/${id}`);

// The two sign-in calls are made without a session: a 401 is the answer, not a cue to refresh.
export const passkeySignInOptions = (): Promise<PasskeyOptions> =>
  api.post('/auth/passkeys/sign-in/options', undefined, {
    schema: passkeyOptionsSchema,
    retryOnUnauthorized: false,
  });

export const passkeySignIn = (response: unknown): Promise<MeResponse> =>
  api.post(
    '/auth/passkeys/sign-in',
    { response },
    { schema: meResponseSchema, retryOnUnauthorized: false },
  );
