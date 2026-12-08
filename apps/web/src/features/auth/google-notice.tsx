import { googleMessage } from './google-messages';

/** Shown on the sign-in page when the browser comes back from Google without a session. */
export function GoogleNotice({ outcome }: { outcome: string }) {
  const message = googleMessage(outcome);
  return message ? (
    <p role="alert" className="text-destructive text-sm">
      {message}
    </p>
  ) : null;
}
