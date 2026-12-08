import { HttpGoogleClient, profileFromIdToken } from './google.client.js';
import { type OauthState, openState, sameText, sealState } from './oauth-state.js';

const CLIENT = 'client-id.apps.googleusercontent.com';
const NOW = new Date('2026-12-08T12:00:00.000Z');
const SECRET = 'a-test-secret-of-at-least-thirty-two-characters';

/** An ID token as Google's token endpoint returns it; the signature is not what is checked. */
const idToken = (claims: Record<string, unknown>): string =>
  [
    Buffer.from(JSON.stringify({ alg: 'RS256' })).toString('base64url'),
    Buffer.from(
      JSON.stringify({
        iss: 'https://accounts.google.com',
        aud: CLIENT,
        exp: NOW.getTime() / 1000 + 3600,
        sub: '1234567890',
        nonce: 'the-nonce',
        email: 'Ann@Gmail.Example',
        email_verified: true,
        name: ' Ann Example ',
        ...claims,
      }),
    ).toString('base64url'),
    'signature',
  ].join('.');
const expected = { clientId: CLIENT, nonce: 'the-nonce', now: NOW };

describe('profileFromIdToken', () => {
  it('reads who it is, with the address folded to lower case', () => {
    expect(profileFromIdToken(idToken({}), expected)).toEqual({
      subject: '1234567890',
      email: 'ann@gmail.example',
      emailVerified: true,
      name: 'Ann Example',
    });
    // Google has sent the flag as a word too; a missing one is not a yes.
    expect(profileFromIdToken(idToken({ email_verified: 'true' }), expected).emailVerified).toBe(
      true,
    );
    expect(profileFromIdToken(idToken({ email_verified: undefined }), expected).emailVerified).toBe(
      false,
    );
    expect(profileFromIdToken(idToken({ name: '  ' }), expected).name).toBeNull();
  });

  it('refuses a token from someone else, for someone else, for another round trip, or stale', () => {
    expect(() => profileFromIdToken(idToken({ iss: 'https://evil.example' }), expected)).toThrow(
      /not issued by Google/,
    );
    expect(() => profileFromIdToken(idToken({ aud: 'another-client' }), expected)).toThrow(
      /another client/,
    );
    expect(() => profileFromIdToken(idToken({ nonce: 'someone-elses' }), expected)).toThrow(
      /another round trip/,
    );
    expect(() => profileFromIdToken(idToken({ exp: NOW.getTime() / 1000 - 1 }), expected)).toThrow(
      /run out/,
    );
    expect(() => profileFromIdToken('not-a-token', expected)).toThrow();
    expect(() => profileFromIdToken(idToken({ sub: '' }), expected)).toThrow();
  });
});

describe('HttpGoogleClient', () => {
  it('sends the browser to Google with the code flow, PKCE and the account chooser', () => {
    const url = new URL(
      new HttpGoogleClient(CLIENT, 'secret').authorizationUrl({
        state: 'the-state',
        challenge: 'the-challenge',
        nonce: 'the-nonce',
        redirectUri: 'https://beso.example/api/v1/auth/google/callback',
      }),
    );
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: CLIENT,
      redirect_uri: 'https://beso.example/api/v1/auth/google/callback',
      response_type: 'code',
      scope: 'openid email profile',
      state: 'the-state',
      nonce: 'the-nonce',
      code_challenge: 'the-challenge',
      code_challenge_method: 'S256',
      prompt: 'select_account',
    });
    // The secret is for the token endpoint alone.
    expect(url.href).not.toContain('secret');
  });
});

describe('the sealed state of a round trip', () => {
  const state: OauthState = {
    state: 'a-state-of-sufficient-length',
    verifier: 'v'.repeat(64),
    nonce: 'a-nonce-of-sufficient-length',
    linkUserId: null,
    inviteCode: 'welcome',
    expiresAt: NOW.getTime() + 60_000,
  };

  it('opens what it sealed, within its time, with the same secret', () => {
    const cookie = sealState(state, SECRET);
    expect(openState(cookie, SECRET, NOW)).toEqual(state);
    expect(openState(cookie, SECRET, new Date(state.expiresAt))).toBeNull();
    expect(openState(cookie, `${SECRET}-other`, NOW)).toBeNull();
    expect(openState(undefined, SECRET, NOW)).toBeNull();
    expect(openState('', SECRET, NOW)).toBeNull();
  });

  it('opens nothing that was changed on the way', () => {
    const [payload = '', signature = ''] = sealState(state, SECRET).split('.');
    const forged = Buffer.from(
      JSON.stringify({ ...state, linkUserId: '01a13ed6-d3ec-71cb-b39f-fbc256a293b9' }),
    ).toString('base64url');
    expect(openState(`${forged}.${signature}`, SECRET, NOW)).toBeNull();
    expect(openState(`${payload}.${signature}x`, SECRET, NOW)).toBeNull();
    expect(openState(`${payload}.${signature}.more`, SECRET, NOW)).toBeNull();
    expect(openState(payload, SECRET, NOW)).toBeNull();
  });

  it('compares the returned state without caring where two strings differ', () => {
    expect(sameText('abc', 'abc')).toBe(true);
    expect(sameText('abc', 'abd')).toBe(false);
    expect(sameText('abc', 'abcd')).toBe(false);
  });
});
