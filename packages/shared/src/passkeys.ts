import * as z from 'zod/mini';
import { currentPasswordSchema } from './auth.js';
import { tooLong } from './messages.js';
import { paginatedSchema } from './pagination.js';

/**
 * Passkeys (ADR 0027): a second way in beside the password, made and kept by the member's
 * device or password manager. An entry of its own (`@beso/shared/passkeys`): the sign-in page
 * and Settings load it with the code that talks to the browser, when a passkey is used.
 */
export const PASSKEY_NAME_MAX_LENGTH = 60;
/** More than a member has devices; a bound, not a feature. */
export const PASSKEY_MAX_PER_ACCOUNT = 10;
/** How long the browser's answer to a challenge is taken. */
export const PASSKEY_CHALLENGE_MINUTES = 5;

export const passkeySchema = z.object({
  id: z.uuid(),
  /** What the member called it when adding it ("Phone", "Work laptop"). */
  name: z.string(),
  createdAt: z.iso.datetime(),
  /** Null until it was used to sign in. */
  lastUsedAt: z.nullable(z.iso.datetime()),
  /** Kept in step across the member's devices by whatever stores it (a synced passkey). */
  synced: z.boolean(),
});
export type Passkey = z.infer<typeof passkeySchema>;

export const passkeyListSchema = paginatedSchema(passkeySchema);
export type PasskeyList = z.infer<typeof passkeyListSchema>;

/**
 * What the browser's WebAuthn call takes: made by the API, handed to the browser as it is.
 * Only the challenge is named here; the rest is the browser's and the library's business.
 */
export const passkeyOptionsSchema = z.looseObject({ challenge: z.string() });
export type PasskeyOptions = z.infer<typeof passkeyOptionsSchema>;

/**
 * What the browser's WebAuthn call gives back: checked by the API's library, so this only
 * bounds it. Kept loose on purpose: a key dropped here would be a signature that fails.
 */
export const passkeyCredentialSchema = z.looseObject({
  id: z.string().check(z.minLength(1), z.maxLength(1024)),
  rawId: z.string().check(z.minLength(1), z.maxLength(1024)),
  type: z.literal('public-key'),
  response: z.looseObject({ clientDataJSON: z.string().check(z.minLength(1), z.maxLength(8192)) }),
});
export type PasskeyCredential = z.infer<typeof passkeyCredentialSchema>;

/** Adding a passkey starts with the password: a session alone must not be able to add a way in. */
export const passkeyOptionsRequestSchema = z.object({ password: currentPasswordSchema() });
export type PasskeyOptionsRequest = z.infer<typeof passkeyOptionsRequestSchema>;

export const addPasskeySchema = z.object({
  name: z
    .string()
    .check(
      z.trim(),
      z.minLength(1, 'Give the passkey a name'),
      z.maxLength(PASSKEY_NAME_MAX_LENGTH, tooLong(PASSKEY_NAME_MAX_LENGTH, 'The name')),
    ),
  response: passkeyCredentialSchema,
});
export type AddPasskeyInput = z.input<typeof addPasskeySchema>;
export type AddPasskeyData = z.output<typeof addPasskeySchema>;

export const passkeySignInSchema = z.object({ response: passkeyCredentialSchema });
export type PasskeySignInInput = z.input<typeof passkeySignInSchema>;
