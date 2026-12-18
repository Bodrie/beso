import { useMutation, useQueryClient } from '@tanstack/react-query';
import type {
  ForgotPasswordInput,
  LoginInput,
  RegisterInput,
  ResetPasswordInput,
  VerifyEmailInput,
} from '@beso/shared';
import { toast } from 'sonner';
import {
  forgotPassword,
  login,
  logout,
  register,
  resendVerification,
  resetPassword,
  verifyEmail,
} from '@/lib/api/auth';
import { announceSessionChange, endSession, startSession } from './use-me';

export function useLogin() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: LoginInput) => login(input),
    onSuccess: (me) => startSession(queryClient, me),
  });
}

/**
 * Signs in with a passkey (ADR 0027). The ceremony and its library load when the button is
 * pressed: the sign-in page is the first paint and carries none of it.
 */
export function usePasskeySignIn() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => (await import('./passkeys')).signInWithPasskey(),
    onSuccess: (me) => startSession(queryClient, me),
  });
}

/**
 * The member closed the browser's passkey prompt, or let it run out: nothing went wrong, so
 * nothing is said. (The library keeps the browser's own error name.)
 */
export const passkeyPromptClosed = (error: unknown): boolean =>
  error instanceof Error && (error.name === 'NotAllowedError' || error.name === 'AbortError');

export function useRegister() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: RegisterInput) => register(input),
    onSuccess: (me) => startSession(queryClient, me),
  });
}

/** Continues the session only when the API says this browser held it; otherwise nothing changes. */
export function useVerifyEmail() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: VerifyEmailInput) => verifyEmail(input),
    onSuccess: ({ user }) => {
      if (user) startSession(queryClient, { user });
    },
  });
}

export function useResendVerification() {
  return useMutation({ mutationFn: () => resendVerification() });
}

export function useForgotPassword() {
  return useMutation({ mutationFn: (input: ForgotPasswordInput) => forgotPassword(input) });
}

export function useResetPassword() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: ResetPasswordInput) => resetPassword(input),
    onSuccess: (me) => startSession(queryClient, me),
  });
}

/**
 * Only the server's answer ends the session: it deletes it and clears the cookies. A sign-out
 * that did not get through (no connection, the API down) leaves the member signed in and says
 * so, instead of showing the sign-in page over a session that is still open, which the other
 * tabs and the next reload would find again (audit 2026-12-18).
 */
export function useLogout() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => logout(),
    onSuccess: () => {
      endSession(queryClient, { deliberate: true });
      announceSessionChange();
    },
    onError: () => toast.error('Could not sign out. Check your connection and try again.'),
  });
}
