import {
  PASSKEY_NAME_MAX_LENGTH,
  addPasskeySchema,
  passkeyOptionsRequestSchema,
  passkeyOptionsSchema,
  passkeySignInSchema,
} from './passkeys.js';

const credential = {
  id: 'Zm9v',
  rawId: 'Zm9v',
  type: 'public-key',
  response: { clientDataJSON: 'e30', attestationObject: 'o2M', transports: ['internal'] },
  clientExtensionResults: {},
  authenticatorAttachment: 'platform',
};

describe('passkey schemas', () => {
  it('keeps everything the browser sent: a dropped key would be a signature that fails', () => {
    const parsed = addPasskeySchema.parse({ name: '  Phone  ', response: credential });
    expect(parsed.name).toBe('Phone');
    expect(parsed.response).toEqual(credential);
    expect(passkeySignInSchema.parse({ response: credential }).response).toEqual(credential);
    // The same for what the API hands the browser.
    const options = { challenge: 'abc', rpId: 'beso.example', userVerification: 'required' };
    expect(passkeyOptionsSchema.parse(options)).toEqual(options);
  });

  it('bounds what it cannot read, and asks for a name and the password in plain words', () => {
    expect(
      passkeySignInSchema.safeParse({ response: { ...credential, type: 'password' } }).success,
    ).toBe(false);
    expect(
      passkeySignInSchema.safeParse({ response: { ...credential, id: 'x'.repeat(1025) } }).success,
    ).toBe(false);
    expect(passkeySignInSchema.safeParse({ response: {} }).success).toBe(false);

    const unnamed = addPasskeySchema.safeParse({ name: '   ', response: credential });
    expect(unnamed.error?.issues[0]?.message).toBe('Give the passkey a name');
    const long = addPasskeySchema.safeParse({
      name: 'x'.repeat(PASSKEY_NAME_MAX_LENGTH + 1),
      response: credential,
    });
    expect(long.error?.issues[0]?.message).toBe('The name is too long (maximum 60 characters)');
    expect(passkeyOptionsRequestSchema.safeParse({ password: '' }).error?.issues[0]?.message).toBe(
      'Enter your password',
    );
  });
});
