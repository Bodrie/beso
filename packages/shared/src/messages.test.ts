import * as z from 'zod/mini';
import { tooLong, tooShort } from './messages.js';
import { emailSchema, nameSchema, usernameSchema } from './users.js';

const messageOf = (result: { success: boolean; error?: { issues: { message: string }[] } }) =>
  result.error?.issues[0]?.message;

describe('limit wording', () => {
  it('names the thing and the limit', () => {
    expect(tooLong(500, 'Your post')).toBe('Your post is too long (maximum 500 characters)');
    expect(tooShort(3, 'Your username')).toBe('Your username is too short (minimum 3 characters)');
    expect(tooLong(1)).toBe('This is too long (maximum 1 character)');
  });

  it('is what the fields of a form answer with', () => {
    expect(messageOf(emailSchema.safeParse(`${'a'.repeat(250)}@b.co`))).toBe(
      'This email address is too long (maximum 254 characters)',
    );
    expect(messageOf(usernameSchema.safeParse('ab'))).toBe(
      'Your username is too short (minimum 3 characters)',
    );
    expect(messageOf(nameSchema.safeParse('x'.repeat(81)))).toBe(
      'Your name is too long (maximum 80 characters)',
    );
  });
});

describe('the safety net for limits without a message', () => {
  it("never lets zod's developer wording reach a form", () => {
    expect(messageOf(z.string().check(z.maxLength(128)).safeParse('x'.repeat(129)))).toBe(
      'This is too long (maximum 128 characters)',
    );
    expect(messageOf(z.string().check(z.minLength(2)).safeParse('x'))).toBe(
      'This is too short (minimum 2 characters)',
    );
  });

  it('leaves a message a schema spells out alone', () => {
    expect(messageOf(z.string().check(z.maxLength(3, 'Keep it short')).safeParse('long'))).toBe(
      'Keep it short',
    );
  });

  it('leaves every other kind of issue to the wording that is installed', () => {
    // The mini build brings no wording of its own (E1): a browser answers zod's bare default.
    expect(messageOf(z.string().safeParse(undefined))).toBe('Invalid input');
    // The API installs the English one (`common/zod-locale.ts`), and the net stays out of its way.
    z.config(z.locales.en());
    try {
      expect(messageOf(z.string().safeParse(undefined))).toMatch(/expected string/);
      expect(messageOf(z.number().check(z.maximum(5)).safeParse(6))).toMatch(/expected number/);
      expect(messageOf(z.string().check(z.maxLength(128)).safeParse('x'.repeat(129)))).toBe(
        'This is too long (maximum 128 characters)',
      );
    } finally {
      z.config({ localeError: undefined });
    }
  });
});
