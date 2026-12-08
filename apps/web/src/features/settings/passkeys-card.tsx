import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PASSKEY_NAME_MAX_LENGTH, type Passkey } from '@beso/shared/passkeys';
import { KeyRoundIcon } from 'lucide-react';
import { type FormEvent, useId, useState } from 'react';
import { toast } from 'sonner';
import { PasswordInput } from '@/components/password-input';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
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
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { passkeyPromptClosed } from '@/features/auth/use-auth-mutations';
import { isApiClientError } from '@/lib/api/client';
import { fetchPasskeys, removePasskey } from '@/lib/api/passkeys';
import { formatDateTime, formatRelativeTime } from '@/lib/format';
import { queryKeys } from '@/lib/query-keys';

/**
 * Settings → Passkeys (ADR 0027): the passkeys of the account, a way to add one on this device
 * and to remove one that is lost or no longer used. Adding asks for the password first; the
 * password itself stays, a passkey is a second way in.
 */
export function PasskeysCard() {
  const queryClient = useQueryClient();
  const passkeys = useQuery({
    queryKey: queryKeys.passkeys,
    queryFn: ({ signal }) => fetchPasskeys(signal),
  });
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Passkey | null>(null);
  const supported = typeof window.PublicKeyCredential === 'function';
  const remove = useMutation({
    mutationFn: (passkey: Passkey) => removePasskey(passkey.id),
    onSuccess: (_result, passkey) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.passkeys });
      toast.success(`“${passkey.name}” was removed`);
    },
    onError: () => toast.error('Could not remove the passkey'),
  });
  const items = passkeys.data?.items ?? [];

  return (
    <Card>
      <CardHeader>
        <CardTitle asChild>
          <h2>Passkeys</h2>
        </CardTitle>
        <CardDescription>
          Sign in with your fingerprint, your face or your device’s PIN instead of typing the
          password. The password stays; resetting it by email removes every passkey.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {passkeys.isPending ? (
          <Skeleton className="h-12 w-full" aria-hidden="true" />
        ) : passkeys.isError ? (
          <p className="text-destructive text-sm">Could not load your passkeys.</p>
        ) : items.length === 0 ? (
          <p className="text-muted-foreground text-sm">You have no passkey yet.</p>
        ) : (
          <ul aria-label="Your passkeys" className="divide-y rounded-lg border">
            {items.map((passkey) => (
              <li key={passkey.id} className="flex items-center gap-3 px-3 py-2.5">
                <KeyRoundIcon
                  className="text-muted-foreground size-5 shrink-0"
                  aria-hidden="true"
                />
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 text-sm font-medium">
                    <span className="truncate">{passkey.name}</span>
                    {passkey.synced ? <Badge variant="secondary">Synced</Badge> : null}
                  </p>
                  <p className="text-muted-foreground text-xs">
                    Added{' '}
                    <time dateTime={passkey.createdAt} title={formatDateTime(passkey.createdAt)}>
                      {formatRelativeTime(passkey.createdAt)}
                    </time>
                    {' · '}
                    {passkey.lastUsedAt ? (
                      <>
                        last used{' '}
                        <time
                          dateTime={passkey.lastUsedAt}
                          title={formatDateTime(passkey.lastUsedAt)}
                        >
                          {formatRelativeTime(passkey.lastUsedAt)}
                        </time>
                      </>
                    ) : (
                      'not used yet'
                    )}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-label={`Remove ${passkey.name}`}
                  onClick={() => setRemoving(passkey)}
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        )}
        {supported ? (
          <Button type="button" variant="outline" onClick={() => setAdding(true)}>
            Add a passkey
          </Button>
        ) : (
          <p className="text-muted-foreground text-sm">This browser cannot use passkeys.</p>
        )}
      </CardContent>

      {adding ? <AddPasskeyDialog onClose={() => setAdding(false)} /> : null}

      <AlertDialog open={removing !== null} onOpenChange={(open) => !open && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove “{removing?.name}”?</AlertDialogTitle>
            <AlertDialogDescription>
              It will no longer sign you in. The passkey may still be listed on your device or in
              your password manager; you can delete it there too.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => removing && remove.mutate(removing)}>
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

/** A name to tell it apart later, and the password: then the browser's own prompt takes over. */
function AddPasskeyDialog({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [problem, setProblem] = useState<{
    field: 'name' | 'password' | null;
    text: string;
  } | null>(null);
  const nameId = useId();
  const passwordId = useId();
  const problemId = useId();
  const add = useMutation({
    mutationFn: async () =>
      (await import('@/features/auth/passkeys')).createPasskey(password, name.trim()),
    onSuccess: (passkey) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.passkeys });
      toast.success(`“${passkey.name}” can sign you in now`);
      onClose();
    },
    onError: (error) => {
      // Closing the browser's prompt is a change of mind: the form stays as it is.
      if (passkeyPromptClosed(error)) return setProblem(null);
      if (isApiClientError(error) && error.fields.password) {
        return setProblem({ field: 'password', text: error.fields.password });
      }
      if (isApiClientError(error) && error.fields.name) {
        return setProblem({ field: 'name', text: error.fields.name });
      }
      setProblem({
        field: null,
        text:
          error instanceof Error && error.name === 'InvalidStateError'
            ? 'This device already has a passkey for your account.'
            : isApiClientError(error)
              ? error.message
              : 'The passkey could not be made. Try again.',
      });
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (name.trim().length === 0)
      return setProblem({ field: 'name', text: 'Give the passkey a name' });
    if (password.length === 0)
      return setProblem({ field: 'password', text: 'Enter your password' });
    setProblem(null);
    add.mutate();
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Add a passkey</DialogTitle>
          <DialogDescription>
            Your browser will ask where to keep it: this device, a security key or a password
            manager. Your password confirms it is you adding it.
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={submit} noValidate>
          <div className="space-y-1.5">
            <Label htmlFor={nameId}>Name</Label>
            <Input
              id={nameId}
              value={name}
              maxLength={PASSKEY_NAME_MAX_LENGTH}
              placeholder="Phone, laptop, password manager…"
              autoComplete="off"
              aria-invalid={problem?.field === 'name'}
              aria-describedby={problem?.field === 'name' ? problemId : undefined}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={passwordId}>Your password</Label>
            <PasswordInput
              id={passwordId}
              value={password}
              autoComplete="current-password"
              aria-invalid={problem?.field === 'password'}
              aria-describedby={problem?.field === 'password' ? problemId : undefined}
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
            <Button type="submit" disabled={add.isPending}>
              {add.isPending ? 'Waiting for your device…' : 'Add passkey'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
