import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

/**
 * What the API must remember between sending a browser to Google and seeing it come back
 * (ADR 0028): the `state` it will be shown again, the PKCE verifier, the nonce, and what the
 * round trip is for. It rides in a cookie of that browser, sealed with a MAC, so that only the
 * browser that started a round trip can finish it and nothing has to be stored.
 */
const sealedSchema = z.object({
  state: z.string().min(16),
  verifier: z.string().min(43),
  nonce: z.string().min(16),
  /** Set when a signed-in member is connecting Google to their account. */
  linkUserId: z.string().nullable(),
  /** The invite link the round trip started from, for an account it may create. */
  inviteCode: z.string().nullable(),
  expiresAt: z.number(),
});
export type OauthState = z.infer<typeof sealedSchema>;

const mac = (payload: string, secret: string): Buffer =>
  createHmac('sha256', `google-oauth:${secret}`).update(payload).digest();

export function sealState(state: OauthState, secret: string): string {
  const payload = Buffer.from(JSON.stringify(state)).toString('base64url');
  return `${payload}.${mac(payload, secret).toString('base64url')}`;
}

/** The state a cookie carries, or null when it is missing, not ours, or past its time. */
export function openState(
  cookie: string | undefined,
  secret: string,
  now: Date,
): OauthState | null {
  const [payload, signature, ...rest] = (cookie ?? '').split('.');
  if (!payload || !signature || rest.length > 0) return null;
  const given = Buffer.from(signature, 'base64url');
  const wanted = mac(payload, secret);
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) return null;
  try {
    const parsed = sealedSchema.safeParse(
      JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')),
    );
    return parsed.success && parsed.data.expiresAt > now.getTime() ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Whether two strings are the same, in time that does not depend on where they differ. */
export function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
