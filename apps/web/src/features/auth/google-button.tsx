import { Button } from '@/components/ui/button';
import { API_URL } from '@/lib/env';
import { useGoogleSignIn } from './use-google-sign-in';

/**
 * "Continue with Google" (ADR 0028), where the server offers it: a plain link to the API, which
 * sends the browser on to Google and brings it back signed in. `invite` is the join page's
 * code, so an account made on the way knows who invited it. A block of its own (`flex`): the
 * page it is on spaces it like its other blocks.
 */
export function GoogleButton({ invite }: { invite?: string }) {
  if (!useGoogleSignIn()) return null;
  const query = invite ? `?invite=${encodeURIComponent(invite)}` : '';
  return (
    <Button asChild variant="outline" size="lg" className="flex h-11 w-full">
      <a href={`${API_URL}/auth/google/start${query}`}>Continue with Google</a>
    </Button>
  );
}
