import * as z from 'zod/mini';
import { tooLong } from './messages.js';

/**
 * Ids coming from clients (params, bodies, socket payloads). Lower-cased so that keys built
 * from them as text (`direct_key`) and in-memory comparisons agree with what Postgres stores.
 */
export const uuidSchema = z.uuid().check(z.toLowerCase());

/**
 * Optional free-text fields: trimmed, empty becomes null so there is one "unset" state. `what`
 * names the field in the message of a text that is too long ("Your bio").
 */
export function optionalText(max: number, what: string) {
  return z.pipe(
    z.string().check(z.trim(), z.maxLength(max, tooLong(max, what))),
    z.transform((value) => (value === '' ? null : value)),
  );
}
