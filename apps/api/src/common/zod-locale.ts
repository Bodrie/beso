import { z } from 'zod';

/**
 * `@beso/shared` is built with `zod/mini`, which brings no wording of its own (ADR 0030): an
 * issue a schema has no message for would read "Invalid input". The API answers those in
 * English, which is what a log and an API client want to read. Classic zod installs the same
 * wording with the first schema of its own that is built; saying it at start keeps the answers
 * from depending on which file happens to load first.
 */
export function installZodWording(): void {
  z.config(z.locales.en());
}
