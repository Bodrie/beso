import { loginSchema } from '@beso/shared';
import { installZodWording } from './zod-locale.js';

describe('the wording of issues without a message', () => {
  it("is zod's English for the shared schemas, which bring none", () => {
    // This file builds no classic schema, so nothing but the call installs the wording.
    const wrongType = { email: 5, password: 'x' };
    expect(loginSchema.safeParse(wrongType).error?.issues[0]?.message).toBe('Invalid input');

    installZodWording();

    expect(loginSchema.safeParse(wrongType).error?.issues[0]?.message).toMatch(/expected string/);
  });
});
