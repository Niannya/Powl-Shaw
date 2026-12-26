import { z } from "zod";

// Continue strictly after (sortKey, id) in the same order and filter.
// A tie on the primary sort key must never skip the next row.
export const compositeCursorSchema = z.strictObject({
  sortKey: z.union([z.int(), z.string().min(1).max(256)]),
  id: z.string().min(1).max(256),
});
export type CompositeCursor = z.infer<typeof compositeCursorSchema>;
export const cursorPageRequestSchema = z.strictObject({
  cursor: compositeCursorSchema.nullish(),
  limit: z.int().min(1).max(100).optional(),
});
export type CursorPageRequest = z.infer<typeof cursorPageRequestSchema>;
export type CursorPageResponse<T> = { items: T[]; nextCursor: CompositeCursor | null };
export function cursorPageResponseSchema<T extends z.ZodType>(item: T) {
  return z.strictObject({
    items: z.array(item).max(100),
    nextCursor: compositeCursorSchema.nullable(),
  });
}
