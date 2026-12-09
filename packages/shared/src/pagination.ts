import * as z from 'zod/mini';

/** Cursor-paginated list. `nextCursor` is opaque; pass it back as `?cursor=`. */
export function paginatedSchema<T extends z.ZodMiniType>(item: T) {
  return z.object({
    items: z.array(item),
    nextCursor: z.nullable(z.string()),
  });
}

export type Paginated<T> = { items: T[]; nextCursor: string | null };

/** Query parameters shared by every cursor-paginated list. */
export const cursorQuerySchema = z.object({
  limit: z._default(z.coerce.number().check(z.int(), z.minimum(1), z.maximum(50)), 20),
  cursor: z.optional(z.string().check(z.minLength(1), z.maxLength(200))),
});
export type CursorQuery = z.output<typeof cursorQuerySchema>;
