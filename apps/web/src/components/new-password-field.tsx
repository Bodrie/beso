import { PASSWORD_RULES, unmetPasswordRules } from '@beso/shared';
import { cn } from 'cn';
import { CheckIcon, CircleIcon, XIcon } from 'lucide-react';
import type { Control, FieldPath, FieldValues } from 'react-hook-form';
import { PasswordInput } from '@/components/password-input';
import {
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  useFormField,
} from '@/components/ui/form';

type NewPasswordFieldProps<T extends FieldValues> = {
  control: Control<T>;
  name: FieldPath<T>;
  label: string;
  /** The input's classes, as the form's other fields carry them. */
  inputClassName?: string;
};

/**
 * The field where a password is chosen (registration, the reset link, Settings). The rules of
 * the shared schema show as a list that ticks itself off while the member types; as long as a
 * rule is open that list is the error (a refused submit turns its open lines red), so the
 * sentence the schema would add below is left out. Any other problem shows there as usual.
 */
export function NewPasswordField<T extends FieldValues>({
  control,
  name,
  label,
  inputClassName,
}: NewPasswordFieldProps<T>) {
  return (
    <FormField
      control={control}
      name={name}
      render={({ field }) => {
        const password = typeof field.value === 'string' ? field.value : '';
        return (
          <FormItem>
            <FormLabel>{label}</FormLabel>
            <FormControl>
              <PasswordInput autoComplete="new-password" className={inputClassName} {...field} />
            </FormControl>
            <PasswordRules password={password} />
            {unmetPasswordRules(password).length === 0 ? <FormMessage /> : null}
          </FormItem>
        );
      }}
    />
  );
}

/** The field's description: every rule with its state, for the eye and for a screen reader. */
function PasswordRules({ password }: { password: string }) {
  const { formDescriptionId, invalid } = useFormField();
  return (
    <ul id={formDescriptionId} className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-2">
      {PASSWORD_RULES.map((rule) => {
        const met = rule.test(password);
        const Icon = met ? CheckIcon : invalid ? XIcon : CircleIcon;
        return (
          <li
            key={rule.id}
            className={cn(
              'flex items-center gap-2',
              met ? 'text-success' : invalid ? 'text-destructive' : 'text-muted-foreground',
            )}
          >
            <Icon className="size-3.5 shrink-0" aria-hidden="true" />
            <span>
              {rule.label}
              <span className="sr-only">{met ? ': done' : ': missing'}</span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}
