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
// A display line may join twelve 24-character pen names with separators.
const displayByline = z
  .string()
  .trim()
  .min(1)
  .refine((s) => Array.from(s).length <= 512);
const salonKind = z.enum(["folio", "note", "thread"]);
const salonSourceWork = z.strictObject({
  slug: ref,
  title: ref,
  penName: displayByline,
  visibility: z.enum(["published", "members_only"]),
  isPublic: z.boolean(),
  chapterSlug: ref.optional(),
});
const salonLinkedWork = z.strictObject({
  slug: ref,
  title: ref,
  penName: displayByline,
  trackLabel: z.string().optional(),
});
const post = z.strictObject({
  postRef: ref,
  kind: salonKind,
  title: ref.nullable(),
  author: displayByline,
  authorAvatarUrl: z.string().nullable().optional(),
  visibility,
  isPublic: z.boolean().optional(),
  createdAt: timestamp,
  revision,
  summary: z.string().optional(),
  replyCount: z.int().nonnegative().optional(),
  lastReplyAt: timestamp.nullable().optional(),
  pinned: z.boolean().optional(),
  categoryLabel: z.string().optional(),
  sanitizedHtml: z.string(),
  bodyMarkdown: z.string(),
  prefixTag: z.string().nullable().optional(),
  folioType: z.enum(["official_work", "personal_work", "personal_collection"]).optional(),
  workSlug: ref.optional(),
  quoteText: z.string().optional(),
  sourceWork: salonSourceWork.nullable().optional(),
  linkedWorks: z.array(salonLinkedWork).optional(),
  publishedMonth: z
    .string()
    .regex(/^\d{4}-(?:0[1-9]|1[0-2])$/u)
    .optional(),
  likeCount: z.int().nonnegative(),
  viewerLiked: z.boolean(),
});
export const powlshawSalonListInput = page.extend({
  sort: z.enum(["recent", "reply"]).optional(),
  kind: salonKind.optional(),
  month: z
    .string()
    .regex(/^\d{4}-(?:0[1-9]|1[0-2])$/u)
    .optional(),
});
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
      authorAvatarUrl: z.string().nullable().optional(),
    }),
  ),
});
const bodyMarkdown = z.string().trim().min(1);
export const powlshawSalonNotesInput = write.extend({
  kind: z.enum(["note", "thread"]).default("note"),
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
  parentReplyId: ref.optional(),
  bodyMarkdown,
});
const work = z.strictObject({
  slug: ref,
  title: ref,
  penNames: z.array(ref).min(1).max(12),
  editionSlug: z.string().optional(),
  ordinal: z.string().optional(),
  trackLabel: z.string().optional(),
  penName: displayByline.optional(),
  wordCount: z.int().nonnegative().optional(),
  visibility: z.enum(["published", "members_only"]),
  revision,
});
export const powlshawLibraryCatalogInput = page.extend({
  eventSlug: ref.optional(),
  query: ref.optional(),
});
const edition = z.strictObject({
  id: ref,
  slug: ref,
  title: ref,
  editionNumber: z.string(),
  kind: z.enum(["contest", "event"]),
  theme: z.string(),
  workCount: z.int().nonnegative(),
});
export const powlshawLibraryCatalogOutput = paged(work).extend({
  editions: z.array(edition).optional(),
});
export const powlshawLibraryWorkInput = z.strictObject({ slug: ref, chapterSlug: ref.optional() });
export const powlshawLibraryWorkOutput = work.extend({
  allowBookshelf: z.literal(false),
  chapterSlug: ref.nullable(),
  sanitizedHtml: z.string(),
  hasHeimuSpoiler: z.boolean(),
  subtitle: z.string().optional(),
  editionTitle: z.string().optional(),
  updatedStampLabel: z.string().nullable().optional(),
  toc: z.array(
    z.strictObject({
      slug: ref,
      title: ref,
      ordinal: z.int().nonnegative(),
      wordCount: z.int().nonnegative().optional(),
      isCurrent: z.boolean(),
    }),
  ),
  currentChapter: z
    .strictObject({
      slug: ref,
      title: ref,
      ordinal: z.int().nonnegative(),
      prevChapterSlug: ref.nullable(),
      nextChapterSlug: ref.nullable(),
    })
    .nullable(),
  sidenotes: z.array(
    z.strictObject({
      id: ref,
      anchorText: z.string().optional(),
      label: z.string().optional(),
      body: z.string(),
      authorName: z.string().optional(),
    }),
  ),
  backlinks: z.array(
    z.strictObject({
      id: ref,
      kind: z.enum(["folio", "event", "thread", "note"]),
      title: ref,
      subtitle: z.string().optional(),
      targetSlug: ref.optional(),
      trackSlug: ref.optional(),
      postId: ref.optional(),
    }),
  ),
  adjacent: z.strictObject({
    prev: z.strictObject({ slug: ref, title: ref, penName: displayByline }).nullable(),
    next: z.strictObject({ slug: ref, title: ref, penName: displayByline }).nullable(),
  }),
  comments: z.array(
    z.strictObject({
      id: ref,
      authorName: ref,
      authorAvatarUrl: z.string().nullable().optional(),
      body: z.string(),
      createdAt: z.string(),
    }),
  ),
});
