import { z } from "zod";
import {
  cursorPageRequestSchema as page,
  cursorPageResponseSchema as paged,
} from "./pagination.ts";
import { ref, revision, timestamp, visibility, write } from "./shared.ts";

export const powlshawBulletinsInput = page;
export const powlshawBulletinsOutput = paged(
  z.strictObject({
    bulletinRef: ref,
    title: ref,
    bodyMarkdown: z.string(),
    pinned: z.boolean(),
    publishedAt: timestamp,
  }),
);
const salonKind = z.enum(["folio", "note", "thread"]);
const post = z.strictObject({
  postRef: ref,
  kind: salonKind,
  title: ref.nullable(),
  author: ref,
  visibility,
  createdAt: timestamp,
  revision,
});
export const powlshawSalonListInput = page.extend({ kind: salonKind.optional() });
export const powlshawSalonListOutput = paged(post);
export const powlshawSalonDetailInput = page.extend({ postRef: ref });
export const powlshawSalonDetailOutput = post.extend({
  bodyMarkdown: z.string(),
  replies: paged(
    z.strictObject({
      replyRef: ref,
      parentRef: ref.nullable(),
      author: ref,
      bodyMarkdown: z.string(),
      createdAt: timestamp,
    }),
  ),
});
const bodyMarkdown = z.string().trim().min(1);
export const powlshawSalonNotesInput = write.extend({
  title: z.string().trim().max(160).nullish(),
  bodyMarkdown,
  visibility,
  authorSlug: ref.nullish(),
  localExcerpt: z.boolean().optional(),
  quoteSource: z
    .strictObject({
      targetType: z.enum(["work", "work_chapter", "book_chapter"]),
      slug: ref,
      chapterSlug: ref.nullish(),
      chapterIndex: z.int().positive().nullish(),
      contentRevision: revision,
      textVersion: z.literal(1),
      paragraphIndex: z.int().nonnegative(),
      offsetStart: z.int().nonnegative(),
      offsetEnd: z.int().positive(),
      quoteText: z
        .string()
        .min(1)
        .refine((s) => Array.from(s).length <= 1000),
    })
    .refine((q) => q.offsetEnd > q.offsetStart)
    .nullish(),
});
export const powlshawSalonReplyInput = write.extend({
  postRef: ref,
  parentRef: ref.optional(),
  bodyMarkdown,
});
const work = z.strictObject({
  slug: ref,
  title: ref,
  penNames: z.array(ref).min(1).max(12),
  visibility: z.enum(["published", "members_only"]),
  revision,
});
export const powlshawLibraryCatalogInput = page.extend({
  eventSlug: ref.optional(),
  query: ref.optional(),
});
export const powlshawLibraryCatalogOutput = paged(work);
export const powlshawLibraryWorkInput = z.strictObject({ slug: ref, chapterSlug: ref.optional() });
export const powlshawLibraryWorkOutput = work.extend({
  allowBookshelf: z.literal(false),
  chapterSlug: ref.nullable(),
  sanitizedHtml: z.string(),
  hasHeimuSpoiler: z.boolean(),
});
