import { APP_NAME } from '@beso/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { MonitorIcon, MoonIcon, SunIcon } from 'lucide-react';
import { useTheme } from 'next-themes';
import { useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Button, buttonVariants } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useCurrentUser } from '@/features/auth/current-user';
import { announceSessionChange, endSession } from '@/features/auth/use-me';
import { PrivacyCard } from '@/features/moderation/privacy-card';
import { NotificationKinds } from '@/features/notifications/notification-kinds';
import { PushSettings } from '@/features/push/push-settings';
import { forgotPassword, logoutEverywhere } from '@/lib/api/auth';
import { REPOSITORY_URL } from '@/lib/env';
import { usePageTitle } from '@/lib/use-page-title';
import { cn } from 'cn';
import { AccountCard } from './account-card';
import { ChatSettings } from './chat-settings';
import { EmailCard } from './email-card';
import { GoogleCard } from './google-card';
import { PasskeysCard } from './passkeys-card';
import { PasswordForm } from './password-form';
import { SessionsList } from './sessions-list';
import { TimeZoneCard } from './time-zone-card';

const THEMES = [
  { value: 'system', label: 'System', icon: MonitorIcon },
  { value: 'light', label: 'Light', icon: SunIcon },
  { value: 'dark', label: 'Dark', icon: MoonIcon },
] as const;

/**
 * The change form, or, for an account made through Google that has no password yet
 * (ADR 0028), the way to a first one: the same mailed link a forgotten password takes.
 */
function PasswordCardBody() {
  const me = useCurrentUser();
  const send = useMutation({
    mutationFn: () => forgotPassword({ email: me.email }),
    onSuccess: () => toast.success(`We sent a link to ${me.email}`),
    onError: () => toast.error('Could not send the link. Try again in a moment.'),
  });
  if (me.hasPassword) return <PasswordForm />;
  return (
    <div className="space-y-3">
      <p className="text-sm">
        You sign in with Google and have no password yet. A password lets you sign in without
        Google, and confirms changes such as a new email address, a passkey or deleting your
        account.
      </p>
      <Button
        type="button"
        disabled={send.isPending || send.isSuccess}
        onClick={() => send.mutate()}
      >
        {send.isSuccess ? 'Link sent' : 'Email me a link to set a password'}
      </Button>
    </div>
  );
}

export function SettingsPage() {
  usePageTitle('Settings');
  return (
    <div className="space-y-4">
      <div className="bg-card rounded-xl border p-4">
        <h1 className="text-xl font-bold">Settings</h1>
        <p className="text-muted-foreground text-sm">Your account and how the app looks.</p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle asChild>
            <h2>Appearance</h2>
          </CardTitle>
          <CardDescription>Follow the system or pick a side.</CardDescription>
        </CardHeader>
        <CardContent>
          <ThemePicker />
        </CardContent>
      </Card>

      <TimeZoneCard />

      <Card>
        <CardHeader>
          <CardTitle asChild>
            <h2>Password</h2>
          </CardTitle>
          <CardDescription>
            Changing it signs out every other device; this one stays signed in.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <PasswordCardBody />
        </CardContent>
      </Card>

      <PasskeysCard />

      <GoogleCard />

      <EmailCard />

      <Card>
        <CardHeader>
          <CardTitle asChild>
            <h2>Chat</h2>
          </CardTitle>
          <CardDescription>
            How messages reach you while you are elsewhere in the app.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ChatSettings />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle asChild>
            <h2>Notifications</h2>
          </CardTitle>
          <CardDescription>
            What you are told about, and what reaches your devices while BeSo is closed.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <NotificationKinds />
          <section aria-labelledby="push-title" className="space-y-5">
            <div className="space-y-1">
              <h3 id="push-title" className="text-sm font-semibold">
                On your devices
              </h3>
              <p className="text-muted-foreground text-sm">
                Push notifications: switched on per device, chosen for your account.
              </p>
            </div>
            <PushSettings />
          </section>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle asChild>
            <h2>Sessions</h2>
          </CardTitle>
          <CardDescription>
            Where you are signed in. End one you do not recognise, or every session at once, this
            one included.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <SessionsList />
          <SignOutEverywhere />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle asChild>
            <h2>About</h2>
          </CardTitle>
          <CardDescription>
            {APP_NAME} is a small social network. The small print lives here.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
            <li>
              <Link to="/privacy" className="text-primary underline-offset-4 hover:underline">
                Privacy notice
              </Link>
            </li>
            <li>
              <Link to="/terms" className="text-primary underline-offset-4 hover:underline">
                Terms of use
              </Link>
            </li>
            <li>
              <a
                href={REPOSITORY_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary underline-offset-4 hover:underline"
              >
                Source code
              </a>
            </li>
          </ul>
        </CardContent>
      </Card>

      <PrivacyCard />
      <AccountCard />
    </div>
  );
}

function ThemePicker() {
  const { theme, setTheme } = useTheme();
  return (
    <fieldset className="flex flex-wrap gap-2">
      <legend className="sr-only">Theme</legend>
      {THEMES.map(({ value, label, icon: Icon }) => (
        <Button
          key={value}
          type="button"
          variant="outline"
          aria-pressed={theme === value}
          className={cn(theme === value && 'border-primary bg-accent text-accent-foreground')}
          onClick={() => setTheme(value)}
        >
          <Icon /> {label}
        </Button>
      ))}
    </fieldset>
  );
}

function SignOutEverywhere() {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const signOut = useMutation({
    mutationFn: logoutEverywhere,
    onSuccess: () => {
      toast.success('Signed out everywhere');
      endSession(queryClient, { deliberate: true });
      announceSessionChange();
    },
    onError: () => toast.error('Could not sign out everywhere. Please try again.'),
  });
  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger asChild>
        <Button variant="outline">Sign out everywhere</Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Sign out of every device?</AlertDialogTitle>
          <AlertDialogDescription>
            Every session ends right away, including this one. You can sign in again at once.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            className={buttonVariants({ variant: 'destructive' })}
            onClick={() => signOut.mutate()}
          >
            Sign out everywhere
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
