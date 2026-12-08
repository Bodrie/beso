import type { MeResponse } from '@beso/shared';
import type { Passkey } from '@beso/shared/passkeys';
import {
  type PublicKeyCredentialCreationOptionsJSON,
  startAuthentication,
  startRegistration,
} from '@simplewebauthn/browser';
import {
  addPasskey,
  passkeyRegistrationOptions,
  passkeySignIn,
  passkeySignInOptions,
} from '@/lib/api/passkeys';

/**
 * The two passkey ceremonies as the browser runs them (ADR 0027): the API hands out a
 * challenge, the browser asks the member's device, the API checks what came back. This module
 * carries the WebAuthn library, so it is imported only when a passkey is used.
 */
export async function signInWithPasskey(): Promise<MeResponse> {
  const options = await passkeySignInOptions();
  // Made by the same library on the API; the shared schema only names the challenge.
  const response = await startAuthentication({ optionsJSON: options });
  return passkeySignIn(response);
}

export async function createPasskey(password: string, name: string): Promise<Passkey> {
  const options = await passkeyRegistrationOptions(password);
  const response = await startRegistration({
    // The creation options name more than the shared schema does: the same library made them.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    optionsJSON: options as unknown as PublicKeyCredentialCreationOptionsJSON,
  });
  return addPasskey(name, response);
}
