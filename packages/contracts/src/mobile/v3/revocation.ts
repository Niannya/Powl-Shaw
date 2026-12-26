import { z } from "zod";
import { ref, revision, timestamp } from "./shared.ts";

// Edge broadcasts contain neither a catalog slug nor any account metadata.
export const revocationEventSchema = z.strictObject({
  bookRef: ref,
  status: z.enum(["taken_down", "restored"]),
  revision,
});
export type RevocationEvent = z.infer<typeof revocationEventSchema>;

export const revocationSubscriptionGrantSchema = z.strictObject({
  url: z.url({ protocol: /^wss$/ }),
  ticket: z.string().min(1),
  expiresAt: timestamp,
});
export type RevocationSubscriptionGrant = z.infer<typeof revocationSubscriptionGrantSchema>;

export const liveReadingStatusSchema = z.enum(["recruiting", "active", "concluded"]);
// A soft deletion removes discovery and new enrollment, not an existing membership.
// A restored event prompts reconciliation. It is not an access grant.
export const readingBookStateSchema = z.discriminatedUnion("status", [
  z.strictObject({
    bookRef: ref,
    revision,
    status: z.literal("taken_down"),
    canRead: z.literal(false),
  }),
  z
    .strictObject({
      bookRef: ref,
      revision,
      status: liveReadingStatusSchema,
      softDeleted: z.boolean(),
      enrolled: z.boolean(),
      canRead: z.boolean(),
    })
    .refine((s) => !s.canRead || s.enrolled || (!s.softDeleted && s.status === "concluded")),
]);
export type ReadingBookStateV3 = z.infer<typeof readingBookStateSchema>;

function uniqueBookRefs(books: readonly { bookRef: string }[]) {
  return new Set(books.map((book) => book.bookRef)).size === books.length;
}

export const readingStatusInput = z.strictObject({
  books: z
    .array(z.strictObject({ bookRef: ref, revision }))
    .min(1)
    .max(100)
    .refine(uniqueBookRefs),
});
export const readingStatusOutput = z.strictObject({
  books: z.array(readingBookStateSchema).min(1).max(100).refine(uniqueBookRefs),
  subscription: revocationSubscriptionGrantSchema,
});
export type ReadingStatusRequestV3 = z.infer<typeof readingStatusInput>;
export type ReadingStatusResponseV3 = z.infer<typeof readingStatusOutput>;
