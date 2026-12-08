import {
  GOOGLE_OUTCOMES,
  authProvidersSchema,
  changePasswordSchema,
  googleLinkRequestSchema,
  loginSchema,
  passwordSchema,
  registerSchema,
  unmetPasswordRules,
} from './auth.js';

const messageOf = (result: { success: boolean; error?: { issues: { message: string }[] } }) =>
  result.error?.issues[0]?.message;

describe('registerSchema', () => {
  it('normalises email and username', () => {
    const data = registerSchema.parse({
      email: ' Bob@Example.com ',
      username: 'Bob_1',
      name: ' Bob ',
      password: 'Password123!',
    });

    expect(data).toEqual({
      email: 'bob@example.com',
      username: 'bob_1',
      name: 'Bob',
      password: 'Password123!',
    });
  });

  it('reports every invalid field', () => {
    const result = registerSchema.safeParse({
      email: 'x',
      username: 'a',
      name: '',
      password: 'short',
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(new Set(result.error.issues.map((issue) => issue.path[0]))).toEqual(
        new Set(['email', 'username', 'name', 'password']),
      );
    }
  });
});

describe('passwordSchema', () => {
  it('takes a password with eight characters, an uppercase letter, a number and a symbol', () => {
    for (const good of ['Password123!', 'Aa1!aaaa', 'Парола-2026', 'Correct Horse 9']) {
      expect(passwordSchema.safeParse(good).success, good).toBe(true);
    }
  });

  it.each([
    ['Aa1!aaa', ['length']],
    ['password123!', ['uppercase']],
    ['Password!!!!', ['number']],
    ['Password1234', ['symbol']],
    ['', ['length', 'uppercase', 'number', 'symbol']],
  ])('knows what %j still misses', (password, missing) => {
    expect(unmetPasswordRules(password).map((rule) => rule.id)).toEqual(missing);
    expect(passwordSchema.safeParse(password).success).toBe(false);
  });

  it('names everything that is missing in one sentence', () => {
    expect(messageOf(passwordSchema.safeParse('password'))).toBe(
      'Your password needs one uppercase letter, one number and one symbol, like ! or #',
    );
    expect(messageOf(passwordSchema.safeParse('Password1234'))).toBe(
      'Your password needs one symbol, like ! or #',
    );
    expect(messageOf(passwordSchema.safeParse('abc'))).toBe(
      'Your password needs at least 8 characters, one uppercase letter, one number and one symbol, like ! or #',
    );
  });

  it('says a password is too long in plain words', () => {
    expect(messageOf(passwordSchema.safeParse(`Aa1!${'x'.repeat(125)}`))).toBe(
      'Your password is too long (maximum 128 characters)',
    );
  });
});

describe('loginSchema', () => {
  it('requires a password but does not enforce the password policy', () => {
    const empty = loginSchema.safeParse({ email: 'a@b.co', password: '' });
    expect(empty.success).toBe(false);
    expect(messageOf(empty)).toBe('Enter your password');
    expect(loginSchema.safeParse({ email: 'a@b.co', password: 'x' }).success).toBe(true);
  });

  it('refuses a password longer than any account can have, in plain words', () => {
    const result = loginSchema.safeParse({ email: 'a@b.co', password: 'x'.repeat(129) });
    expect(messageOf(result)).toBe('This password is too long (maximum 128 characters)');
  });
});

describe('changePasswordSchema', () => {
  it('wants a new password that differs from the current one', () => {
    const result = changePasswordSchema.safeParse({
      currentPassword: 'Password123!',
      newPassword: 'Password123!',
    });
    expect(messageOf(result)).toBe('Your new password must be different from your current one');
  });
});

describe('sign in with Google (ADR 0028)', () => {
  it('asks for the password to connect, without the rules for a new one', () => {
    expect(messageOf(googleLinkRequestSchema.safeParse({}))).toBeDefined();
    expect(messageOf(googleLinkRequestSchema.safeParse({ password: '' }))).toBe(
      'Enter your password',
    );
    expect(googleLinkRequestSchema.safeParse({ password: 'old' }).success).toBe(true);
  });

  it('says which ways in are on, and names every way a round trip can end', () => {
    expect(authProvidersSchema.parse({ google: true, later: 'ignored' })).toEqual({ google: true });
    expect(authProvidersSchema.safeParse({}).success).toBe(false);
    // One word each: they travel in an address (`?google=<word>`).
    for (const outcome of GOOGLE_OUTCOMES) expect(outcome).toMatch(/^[a-z]+$/);
    expect(new Set(GOOGLE_OUTCOMES).size).toBe(GOOGLE_OUTCOMES.length);
  });
});
