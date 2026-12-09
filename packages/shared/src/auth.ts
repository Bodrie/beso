import * as z from 'zod/mini';
import { tooLong } from './messages.js';
import {
  emailSchema,
  meResponseSchema,
  nameSchema,
  presetIdSchema,
  userPrivateSchema,
  usernameSchema,
} from './users.js';

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

/**
 * What a new password needs. One list for both sides: the forms tick the lines off while the
 * member types (`NewPasswordField` on the web) and `passwordSchema` refuses a password that
 * misses any. Letters and digits of every script count; a symbol is whatever is neither.
 */
export const PASSWORD_RULES = [
  {
    id: 'length',
    label: `At least ${PASSWORD_MIN_LENGTH} characters`,
    test: (password: string) => password.length >= PASSWORD_MIN_LENGTH,
  },
  {
    id: 'uppercase',
    label: 'One uppercase letter',
    test: (password: string) => /\p{Lu}/u.test(password),
  },
  { id: 'number', label: 'One number', test: (password: string) => /\p{Nd}/u.test(password) },
  {
    id: 'symbol',
    label: 'One symbol, like ! or #',
    test: (password: string) => /[^\p{L}\p{N}]/u.test(password),
  },
] as const;
export type PasswordRule = (typeof PASSWORD_RULES)[number];

/** The rules a password does not meet yet, in the order of the list. */
export const unmetPasswordRules = (password: string): PasswordRule[] =>
  PASSWORD_RULES.filter((rule) => !rule.test(password));

/** Everything that is missing in one sentence, so nobody fixes one rule to be told the next. */
const passwordProblem = (password: string): string =>
  `Your password needs ${new Intl.ListFormat('en-GB').format(
    unmetPasswordRules(password).map((rule) => rule.label.toLowerCase()),
  )}`;

/** A password being chosen: registration, a change, a reset. */
export const passwordSchema = z.string().check(
  z.maxLength(PASSWORD_MAX_LENGTH, tooLong(PASSWORD_MAX_LENGTH, 'Your password')),
  z.refine((password) => unmetPasswordRules(password).length === 0, {
    error: (issue) => passwordProblem(String(issue.input)),
  }),
);

/**
 * A password the account already has (signing in, confirming a change): never held to the rules
 * above, since an account keeps the password it was given before them, only to the length the
 * API is willing to hash.
 */
export const currentPasswordSchema = (missing = 'Enter your password') =>
  z
    .string()
    .check(
      z.minLength(1, missing),
      z.maxLength(PASSWORD_MAX_LENGTH, tooLong(PASSWORD_MAX_LENGTH, 'This password')),
    );

/**
 * What a "confirm with your password" answers to a member who has none yet (ADR 0028): an
 * account made by signing in with Google sets its first password through the mailed link.
 */
export const NO_PASSWORD_YET =
  'You have no password yet. Set one first: Settings → Password sends you a link.';

/** Which other ways in this server offers (ADR 0028); the sign-in page shows what is on. */
export const authProvidersSchema = z.object({ google: z.boolean() });
export type AuthProviders = z.infer<typeof authProvidersSchema>;

/**
 * Connecting Google from Settings starts with the password, like adding a passkey (ADR 0027):
 * a session alone must not be able to add a way in.
 */
export const googleLinkRequestSchema = z.object({ password: currentPasswordSchema() });
export type GoogleLinkRequest = z.infer<typeof googleLinkRequestSchema>;

/** Where the browser goes next to connect a Google account from Settings. */
export const googleLinkSchema = z.object({ url: z.string() });
export type GoogleLink = z.infer<typeof googleLinkSchema>;

/**
 * How a round trip to Google ended, as the page it lands on is told (`?google=<outcome>`):
 * the API redirects with one of these, the web has a sentence for each.
 */
export const GOOGLE_OUTCOMES = [
  'connected',
  'cancelled',
  'unverified',
  'exists',
  'taken',
  'suspended',
  'failed',
  'off',
] as const;
export type GoogleOutcome = (typeof GOOGLE_OUTCOMES)[number];

export const registerSchema = z.object({
  email: emailSchema,
  username: usernameSchema,
  name: nameSchema,
  password: passwordSchema,
  /** The bot-check token (Cloudflare Turnstile); required only where the API has a secret. */
  captchaToken: z.optional(z.string().check(z.maxLength(2048))),
  /**
   * From the invite link the visitor came by (F1): once the address is confirmed, the new member
   * follows whoever invited them. A code that no longer works is ignored, never an error.
   */
  inviteCode: z.optional(z.string().check(z.maxLength(64))),
  /** One of the free ready-made avatars, picked on the form; without it the initials show. */
  avatarPreset: z.optional(presetIdSchema),
});
export type RegisterInput = z.input<typeof registerSchema>;
export type RegisterData = z.output<typeof registerSchema>;

export const loginSchema = z.object({
  email: emailSchema,
  password: currentPasswordSchema(),
});
export type LoginInput = z.input<typeof loginSchema>;
export type LoginData = z.output<typeof loginSchema>;

/** What the forms and the API answer when the "new" password is the one already in use. */
export const SAME_PASSWORD = 'Your new password must be different from your current one';

/** Change the own password; every other session is signed out, the current one stays. */
export const changePasswordSchema = z
  .object({
    currentPassword: currentPasswordSchema('Enter your current password'),
    newPassword: passwordSchema,
  })
  .check(
    z.refine((value) => value.currentPassword !== value.newPassword, {
      message: SAME_PASSWORD,
      path: ['newPassword'],
    }),
  );
export type ChangePasswordInput = z.input<typeof changePasswordSchema>;
export type ChangePasswordData = z.output<typeof changePasswordSchema>;

/** Opaque single-use tokens from the links we mail (verify address, reset password). */
const emailTokenSchema = z
  .string()
  .check(
    z.trim(),
    z.minLength(1, 'The link is incomplete'),
    z.maxLength(200, 'This link is not valid'),
  );

export const verifyEmailSchema = z.object({ token: emailTokenSchema });
export type VerifyEmailInput = z.input<typeof verifyEmailSchema>;

/**
 * The address is confirmed either way. `user` is set only when this browser already held a
 * session of that account, which then continues verified; null means "now sign in". The link
 * alone never signs a browser in: whoever registered the address could have planted it.
 */
export const verifyEmailResponseSchema = z.object({ user: z.nullable(userPrivateSchema) });
export type VerifyEmailResponse = z.infer<typeof verifyEmailResponseSchema>;

/** Always answered the same way, whether or not the address belongs to an account. */
export const forgotPasswordSchema = z.object({ email: emailSchema });
export type ForgotPasswordInput = z.input<typeof forgotPasswordSchema>;

export const resetPasswordSchema = z.object({
  token: emailTokenSchema,
  newPassword: passwordSchema,
});
export type ResetPasswordInput = z.input<typeof resetPasswordSchema>;
export type ResetPasswordData = z.output<typeof resetPasswordSchema>;

/** The reset form asks twice; only `token` and `newPassword` travel to the API. */
export const resetPasswordFormSchema = z
  .extend(resetPasswordSchema, { confirmPassword: z.string() })
  .check(
    z.refine((value) => value.newPassword === value.confirmPassword, {
      message: 'The passwords do not match',
      path: ['confirmPassword'],
    }),
  );
export type ResetPasswordFormInput = z.input<typeof resetPasswordFormSchema>;

/** Returned by register, login, refresh and GET /auth/me. Tokens travel in httpOnly cookies. */
export const authResponseSchema = meResponseSchema;
export type AuthResponse = z.infer<typeof authResponseSchema>;

// --- email change and sessions (ADR 0010 amendment, D1) ------------------------

/** Settings → Email: the new address waits for the link mailed to it; the password proves the owner asked. */
export const changeEmailSchema = z.object({
  newEmail: emailSchema,
  password: currentPasswordSchema(),
});
export type ChangeEmailInput = z.input<typeof changeEmailSchema>;
export type ChangeEmailData = z.output<typeof changeEmailSchema>;

export const confirmEmailChangeSchema = z.object({ token: emailTokenSchema });
export type ConfirmEmailChangeInput = z.input<typeof confirmEmailChangeSchema>;

/** The address the account answers to from now on. */
export const confirmEmailChangeResponseSchema = z.object({ email: z.string() });
export type ConfirmEmailChangeResponse = z.infer<typeof confirmEmailChangeResponseSchema>;

/** One signed-in device, as the sessions list shows it; `current` is the caller's own. */
export const sessionSchema = z.object({
  id: z.uuid(),
  browser: z.nullable(z.string()),
  os: z.nullable(z.string()),
  /** Masked: the last part is hidden. */
  ip: z.nullable(z.string()),
  createdAt: z.iso.datetime(),
  lastUsedAt: z.iso.datetime(),
  current: z.boolean(),
});
export type Session = z.infer<typeof sessionSchema>;

export const sessionListSchema = z.object({
  items: z.array(sessionSchema),
  nextCursor: z.nullable(z.string()),
});
export type SessionList = z.infer<typeof sessionListSchema>;
