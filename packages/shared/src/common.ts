import { z } from 'zod';
import { tooLong } from './messages.js';

/**
 * Ids coming from clients (params, bodies, socket payloads). Lower-cased so that keys built
 * from them as text (`direct_key`) and in-memory comparisons agree with what Postgres stores.
 */
export const uuidSchema = z.uuid().toLowerCase();

/**
 * Optional free-text fields: trimmed, empty becomes null so there is one "unset" state. `what`
 * names the field in the message of a text that is too long ("Your bio").
 */
export function optionalText(max: number, what: string) {
  return z
    .string()
    .trim()
    .max(max, tooLong(max, what))
    .transform((value) => (value === '' ? null : value));
}
