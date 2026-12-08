import { z } from 'zod';

export const GOOGLE_CLIENT = Symbol('GOOGLE_CLIENT');

/** What Google says about the person who signed in there. */
export type GoogleProfile = {
  /** Google's own id for the account: stable, unlike the address. */
  subject: string;
  email: string;
  /** Whether Google vouches that the address is that person's. */
  emailVerified: boolean;
  name: string | null;
};

type Authorization = { state: string; challenge: string; nonce: string; redirectUri: string };
type Exchange = { code: string; verifier: string; nonce: string; redirectUri: string };

/** The two things the API asks of Google (ADR 0028); a fake stands in for it in tests. */
export interface GoogleClient {
  /** Where the browser goes to sign in at Google and come back with a code. */
  authorizationUrl(params: Authorization): string;
  /** Trades the code for who it is. Throws when Google, or the token, does not agree. */
  exchange(params: Exchange): Promise<GoogleProfile>;
}

const AUTHORIZATION_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);
const TIMEOUT_MS = 8000;

const tokenResponseSchema = z.object({ id_token: z.string().min(1) });
const claimsSchema = z.object({
  iss: z.string(),
  aud: z.string(),
  exp: z.number(),
  sub: z.string().min(1).max(255),
  nonce: z.string().optional(),
  email: z.string().min(3).max(254),
  email_verified: z.union([z.boolean(), z.literal('true'), z.literal('false')]).optional(),
  name: z.string().optional(),
});

/**
 * Reads an ID token that came straight from Google's token endpoint. Over that connection the
 * signature need not be checked again (OpenID Connect Core 3.1.3.7: TLS vouches for the
 * issuer); what must hold is that it was issued by Google, for this client, for this round
 * trip (the nonce), and has not run out.
 */
export function profileFromIdToken(
  idToken: string,
  expected: { clientId: string; nonce: string; now: Date },
): GoogleProfile {
  const [, payload] = idToken.split('.');
  const claims = claimsSchema.parse(
    JSON.parse(Buffer.from(payload ?? '', 'base64url').toString('utf8')),
  );
  if (!ISSUERS.has(claims.iss)) throw new Error('The ID token was not issued by Google');
  if (claims.aud !== expected.clientId) throw new Error('The ID token is for another client');
  if (claims.exp * 1000 <= expected.now.getTime()) throw new Error('The ID token has run out');
  if (claims.nonce !== expected.nonce) throw new Error('The ID token is for another round trip');
  return {
    subject: claims.sub,
    email: claims.email.trim().toLowerCase(),
    emailVerified: claims.email_verified === true || claims.email_verified === 'true',
    name: claims.name?.trim() ? claims.name.trim() : null,
  };
}

/** Google's OAuth 2.0 endpoints, with the client the operator registered there. */
export class HttpGoogleClient implements GoogleClient {
  constructor(
    private readonly clientId: string,
    private readonly clientSecret: string,
  ) {}

  authorizationUrl({ state, challenge, nonce, redirectUri }: Authorization): string {
    const url = new URL(AUTHORIZATION_ENDPOINT);
    url.search = new URLSearchParams({
      client_id: this.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      nonce,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      // Always ask which account: a shared computer must not sign the last person in.
      prompt: 'select_account',
    }).toString();
    return url.href;
  }

  async exchange({ code, verifier, nonce, redirectUri }: Exchange): Promise<GoogleProfile> {
    const response = await fetch(TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        code_verifier: verifier,
        client_id: this.clientId,
        client_secret: this.clientSecret,
        redirect_uri: redirectUri,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`Google refused the code (${response.status})`);
    const { id_token: idToken } = tokenResponseSchema.parse(await response.json());
    return profileFromIdToken(idToken, { clientId: this.clientId, nonce, now: new Date() });
  }
}
