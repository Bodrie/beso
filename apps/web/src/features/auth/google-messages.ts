import type { GoogleOutcome } from '@beso/shared';

type Problem = Exclude<GoogleOutcome, 'connected'>;

/** How a round trip to Google ended, in words (ADR 0028); `connected` is Settings' to say. */
const MESSAGES: Record<Problem, string> = {
  cancelled: 'You left Google before finishing, so nothing was changed.',
  unverified:
    'Google has not confirmed that email address yet. Confirm it with Google, or sign in another way.',
  exists:
    'There is already an account with that email address. Sign in with your password, then connect Google in Settings.',
  taken:
    'That Google account is connected to another account here, or yours has one connected already.',
  suspended: 'This account is suspended.',
  failed: 'Signing in with Google did not work this time. Try again.',
  off: 'Signing in with Google is not switched on here.',
};

/**
 * Its own keys only: `in` also finds what every object inherits, so `?google=__proto__` gave
 * the page an object to render as text, and it fell over (audit 2026-12-18).
 */
const isProblem = (outcome: string): outcome is Problem => Object.hasOwn(MESSAGES, outcome);

/** The sentence for a `?google=` outcome, or null for one that is none of ours. */
export function googleMessage(outcome: string | null): string | null {
  return outcome !== null && isProblem(outcome) ? MESSAGES[outcome] : null;
}
