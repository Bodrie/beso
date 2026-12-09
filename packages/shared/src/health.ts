import * as z from 'zod/mini';

/** Shape produced by @nestjs/terminus for GET /health. */
const healthIndicatorSchema = z.catchall(
  z.object({ status: z.enum(['up', 'down', 'degraded']) }),
  z.unknown(),
);

export const healthResponseSchema = z.object({
  status: z.enum(['ok', 'error', 'degraded', 'shutting_down']),
  info: z.optional(z.record(z.string(), healthIndicatorSchema)),
  error: z.optional(z.record(z.string(), healthIndicatorSchema)),
  details: z.record(z.string(), healthIndicatorSchema),
});

export type HealthResponse = z.infer<typeof healthResponseSchema>;
