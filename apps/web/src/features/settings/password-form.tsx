import { zodResolver } from '@hookform/resolvers/zod';
import { SAME_PASSWORD, currentPasswordSchema, passwordSchema } from '@beso/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Loader2Icon } from 'lucide-react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import * as z from 'zod/mini';
import { NewPasswordField } from '@/components/new-password-field';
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
import { useCurrentUser } from '@/features/auth/current-user';
import { applyApiErrors } from '@/features/auth/form-errors';
import { updateMe } from '@/features/auth/use-me';
import { changePassword } from '@/lib/api/auth';

const formSchema = z
  .object({
    currentPassword: currentPasswordSchema('Enter your current password'),
    newPassword: passwordSchema,
    confirmPassword: z.string(),
  })
  .check(
    z.refine((value) => value.newPassword !== value.currentPassword, {
      message: SAME_PASSWORD,
      path: ['newPassword'],
    }),
    z.refine((value) => value.confirmPassword === value.newPassword, {
      message: 'The passwords do not match',
      path: ['confirmPassword'],
    }),
  );
type FormValues = z.infer<typeof formSchema>;

const EMPTY: FormValues = { currentPassword: '', newPassword: '', confirmPassword: '' };

export function PasswordForm() {
  const me = useCurrentUser();
  const queryClient = useQueryClient();
  const form = useForm<FormValues>({ resolver: zodResolver(formSchema), defaultValues: EMPTY });
  const change = useMutation({
    mutationFn: ({ currentPassword, newPassword }: FormValues) =>
      changePassword({ currentPassword, newPassword }),
  });

  const onSubmit = (values: FormValues) => {
    change.mutate(values, {
      onSuccess: () => {
        // Whoever asked for another address knew the old password, so the server drops a
        // change that was waiting; the Email card must not go on showing it.
        const cancelled = me.pendingEmail !== null;
        if (cancelled) updateMe(queryClient, (user) => ({ ...user, pendingEmail: null }));
        toast.success(
          cancelled
            ? 'Password changed. Other devices were signed out, and the change of email address that was waiting is cancelled.'
            : 'Password changed. Other devices were signed out.',
        );
        form.reset(EMPTY);
      },
      onError: (error) => applyApiErrors(error, form.setError, ['currentPassword', 'newPassword']),
    });
  };

  return (
    <Form {...form}>
      <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4" noValidate>
        <FormField
          control={form.control}
          name="currentPassword"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Current password</FormLabel>
              <FormControl>
                <PasswordInput autoComplete="current-password" className="pr-11" {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <NewPasswordField
          control={form.control}
          name="newPassword"
          label="New password"
          inputClassName="pr-11"
        />
        <FormField
          control={form.control}
          name="confirmPassword"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Confirm new password</FormLabel>
              <FormControl>
                <PasswordInput autoComplete="new-password" className="pr-11" {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <Button type="submit" disabled={change.isPending}>
          {change.isPending ? <Loader2Icon className="animate-spin" aria-hidden="true" /> : null}
          {change.isPending ? 'Changing…' : 'Change password'}
        </Button>
      </form>
    </Form>
  );
}
