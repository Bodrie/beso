import { zodResolver } from '@hookform/resolvers/zod';
import { type LoginInput, loginSchema } from '@beso/shared';
import { Loader2Icon } from 'lucide-react';
import { Suspense, lazy } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useSearchParams } from 'react-router';
import { PasswordInput } from '@/components/password-input';
import { Button } from '@/components/ui/button';
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { AuthLayout } from './auth-layout';
import { applyApiErrors } from './form-errors';
import { passkeyPromptClosed, useLogin, usePasskeySignIn } from './use-auth-mutations';

// What Google adds (ADR 0028) loads after the page: its button shows only once the server
// said it offers Google, so nothing appears later than it would anyway.
const GoogleSignIn = lazy(async () => ({
  default: (await import('./google-sign-in')).GoogleSignIn,
}));

export function LoginPage() {
  const login = useLogin();
  const google = useSearchParams()[0].get('google');
  const passkey = usePasskeySignIn();
  // Offered where the browser can do it at all; whether this member has one, only they know.
  const passkeys = typeof window.PublicKeyCredential === 'function';
  const form = useForm<LoginInput>({
    resolver: zodResolver(loginSchema),
    defaultValues: { email: '', password: '' },
  });

  // On success the RedirectIfAuthenticated route sends the viewer back where they came from.
  const onSubmit = (values: LoginInput) => {
    login.mutate(values, {
      onError: (error) => applyApiErrors(error, form.setError, ['email', 'password']),
    });
  };

  return (
    <AuthLayout
      title="Sign in"
      subtitle="Welcome back. Pick up where you left off."
      footer={
        <>
          New here?{' '}
          <Link to="/register" className="text-foreground font-medium underline underline-offset-4">
            Create an account
          </Link>
        </>
      }
    >
      <Form {...form}>
        <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-5" noValidate>
          <FormField
            control={form.control}
            name="email"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Email</FormLabel>
                <FormControl>
                  <Input
                    type="email"
                    autoComplete="email"
                    placeholder="you@example.com"
                    className="h-11 rounded-lg"
                    {...field}
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="password"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Password</FormLabel>
                <FormControl>
                  <PasswordInput
                    autoComplete="current-password"
                    className="h-11 rounded-lg pr-11"
                    {...field}
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <p className="-mt-2 text-right text-sm">
            <Link
              to="/forgot-password"
              className="text-muted-foreground hover:text-foreground underline underline-offset-4"
            >
              Forgot your password?
            </Link>
          </p>
          <Button type="submit" size="lg" className="h-11 w-full" disabled={login.isPending}>
            {login.isPending ? <Loader2Icon className="animate-spin" aria-hidden="true" /> : null}
            {login.isPending ? 'Signing in…' : 'Sign in'}
          </Button>
        </form>
      </Form>
      {/* The other ways in, one group under the form; it takes no room when there is none. */}
      <div className="space-y-3 empty:hidden">
        {passkeys ? (
          <div className="space-y-2">
            <Button
              type="button"
              variant="outline"
              size="lg"
              className="h-11 w-full"
              disabled={passkey.isPending}
              onClick={() => passkey.mutate()}
            >
              Sign in with a passkey
            </Button>
            {passkey.isError && !passkeyPromptClosed(passkey.error) ? (
              <p role="alert" className="text-destructive text-sm">
                That passkey did not sign you in. Try again, or use your password.
              </p>
            ) : null}
          </div>
        ) : null}
        <Suspense fallback={null}>
          <GoogleSignIn outcome={google} />
        </Suspense>
      </div>
    </AuthLayout>
  );
}
