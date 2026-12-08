import { GoogleButton } from './google-button';
import { GoogleNotice } from './google-notice';

/**
 * What Google adds to the sign-in page (ADR 0028): the button where the server offers it, and
 * a sentence for a browser that came back from Google without a session. Loaded after the
 * page, which is the first paint: the button waits for the server's answer anyway.
 */
export function GoogleSignIn({ outcome }: { outcome: string | null }) {
  return (
    <>
      <GoogleButton />
      {outcome ? <GoogleNotice outcome={outcome} /> : null}
    </>
  );
}
