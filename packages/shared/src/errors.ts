import * as z from 'zod/mini';

/** Stable, machine-readable error codes returned by the API. */
export const ERROR_CODES = [
  'VALIDATION_ERROR',
  'BAD_REQUEST',
  'UNAUTHORIZED',
  'FORBIDDEN',
  /** A 403 because the address is unconfirmed; the client refreshes once (it may have been confirmed in another browser). */
  'EMAIL_NOT_VERIFIED',
  /** A 403 because one of the two members blocked the other (ADR 0016). */
  'BLOCKED',
  /** A 403 at sign-in or refresh: an admin suspended the account (ADR 0016). */
  'SUSPENDED',
  'NOT_FOUND',
  'CONFLICT',
  'PAYLOAD_TOO_LARGE',
  'UNSUPPORTED_MEDIA_TYPE',
  'TOO_MANY_REQUESTS',
  'INTERNAL_ERROR',
  'SERVICE_UNAVAILABLE',
  /** The bot check could not be reached; registration is refused rather than waved through. */
  'CAPTCHA_UNAVAILABLE',
] as const;

export const errorCodeSchema = z.enum(ERROR_CODES);
export type ErrorCode = z.infer<typeof errorCodeSchema>;

/**
 * The one error envelope every API error uses.
 * `fields` maps an input path (e.g. "email", "address.city") to a message so
 * forms can attach errors to inputs. `requestId` matches the X-Request-Id header.
 */
export const apiErrorSchema = z.object({
  statusCode: z.number().check(z.int(), z.minimum(400), z.maximum(599)),
  code: errorCodeSchema,
  message: z.string(),
  fields: z.optional(z.record(z.string(), z.string())),
  requestId: z.optional(z.string()),
});

export type ApiError = z.infer<typeof apiErrorSchema>;
