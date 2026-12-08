import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { PasswordInput } from '@/components/password-input';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { useCurrentUser } from '@/features/auth/current-user';
import { googleMessage } from '@/features/auth/google-messages';
import { useGoogleSignIn } from '@/features/auth/use-google-sign-in';
import { isApiClientError } from '@/lib/api/client';
import { disconnectGoogle, startGoogleLink } from '@/lib/api/google';
import { leaveTo } from '@/lib/leave';
import { queryKeys } from '@/lib/query-keys';

/**
 * Settings → Google (ADR 0028): connecting a Google account as another way to sign in, and
 * taking it off again. Shown where the server offers Google, or where one is still connected.
 * Connecting asks for the password, then leaves the app for Google and comes back to this
 * page with `?google=<outcome>`.
 */
export function GoogleCard() {
  const me = useCurrentUser();
  const offered = useGoogleSignIn();
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [connecting, setConnecting] = useState(false);
  const outcome = params.get('google');

  // Back from Google: say how it went once, and leave a clean address behind.
  const told = useRef(false);
  useEffect(() => {
    if (!outcome || told.current) return;
    told.current = true;
    if (outcome === 'connected') toast.success('Google is connected. You can sign in with it now.');
    else toast.error(googleMessage(outcome) ?? 'Connecting Google did not work. Try again.');
    setParams(
      (current) => {
        current.delete('google');
        return current;
      },
      { replace: true },
    );
  }, [outcome, setParams]);

  const disconnect = useMutation({
    mutationFn: disconnectGoogle,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.me });
      toast.success('Google was disconnected');
    },
    onError: (error) =>
      toast.error(isApiClientError(error) ? error.message : 'Could not disconnect Google'),
  });

  if (!offered && !me.google) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle asChild>
          <h2>Google</h2>
        </CardTitle>
        <CardDescription>
          Sign in with a Google account instead of typing your password. Google tells us your email
          address and name, nothing else.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {me.google ? (
          <>
            <p className="text-sm">
              Connected as <span className="font-medium break-all">{me.google.email}</span>.
            </p>
            {me.hasPassword ? (
              <Button
                type="button"
                variant="outline"
                disabled={disconnect.isPending}
                onClick={() => disconnect.mutate()}
              >
                Disconnect Google
              </Button>
            ) : (
              <p className="text-muted-foreground text-sm">
                Google is the only way into this account. Set a password above before you disconnect
                it.
              </p>
            )}
          </>
        ) : (
          <Button type="button" variant="outline" onClick={() => setConnecting(true)}>
            Connect Google
          </Button>
        )}
      </CardContent>

      {connecting ? <ConnectGoogleDialog onClose={() => setConnecting(false)} /> : null}
    </Card>
  );
}

/** The password, as for a passkey: then the browser leaves for Google's own page. */
function ConnectGoogleDialog({ onClose }: { onClose: () => void }) {
  const [password, setPassword] = useState('');
  const [problem, setProblem] = useState<{ field: boolean; text: string } | null>(null);
  const passwordId = useId();
  const problemId = useId();
  const connect = useMutation({
    mutationFn: () => startGoogleLink(password),
    onSuccess: ({ url }) => leaveTo(url),
    onError: (error) =>
      setProblem(
        isApiClientError(error) && error.fields.password
          ? { field: true, text: error.fields.password }
          : { field: false, text: 'Could not start connecting Google. Try again.' },
      ),
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (password.length === 0) return setProblem({ field: true, text: 'Enter your password' });
    setProblem(null);
    connect.mutate();
  };
  // Once the browser was sent off, the button stays busy until the page is gone.
  const leaving = connect.isPending || connect.isSuccess;

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Connect Google</DialogTitle>
          <DialogDescription>
            You will choose the account on Google’s own page and come back here. Your password
            confirms it is you connecting it.
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={submit} noValidate>
          <div className="space-y-1.5">
            <Label htmlFor={passwordId}>Your password</Label>
            <PasswordInput
              id={passwordId}
              value={password}
              autoComplete="current-password"
              aria-invalid={problem?.field === true}
              aria-describedby={problem ? problemId : undefined}
              onChange={(event) => setPassword(event.target.value)}
            />
          </div>
          {problem ? (
            <p id={problemId} role="alert" className="text-destructive text-sm">
              {problem.text}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={leaving}>
              {leaving ? 'Going to Google…' : 'Continue to Google'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
