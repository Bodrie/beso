import { randomBytes } from 'node:crypto';
import { NO_PASSWORD_YET } from '@beso/shared';
import argon2 from 'argon2';
import { validationError } from '../common/errors.js';

export function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, { type: argon2.argon2id });
}

export function verifyPassword(hash: string, password: string): Promise<boolean> {
  return argon2.verify(hash, password);
}

/**
 * What every "confirm with your password" does: a wrong password is an error on that field,
 * and so is having none (an account made through Google, ADR 0028), in words that say how to
 * get one.
 */
export async function assertPassword(
  hash: string | null,
  password: string,
  field: string,
): Promise<void> {
  if (hash === null) throw validationError({ [field]: NO_PASSWORD_YET });
  if (!(await verifyPassword(hash, password))) throw validationError({ [field]: 'Wrong password' });
}

let dummyHashPromise: Promise<string> | undefined;

/** Verified against when the email is unknown, so timing does not reveal whether an account exists. */
export function dummyPasswordHash(): Promise<string> {
  dummyHashPromise ??= hashPassword(randomBytes(32).toString('hex'));
  return dummyHashPromise;
}
