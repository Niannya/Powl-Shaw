import { z } from "zod";
import {
  createMarginBubbleInputSchema,
  readingTimeIntervalSchema,
  READING_ESSAY_MAX_PUBLIC_QUOTE_WORDS,
} from "../../dto/actions.ts";
import {
  cursorPageRequestSchema as page,
  cursorPageResponseSchema as paged,
} from "./pagination.ts";
import { liveReadingStatusSchema } from "./revocation.ts";
import { edit, reaction, ref, revision, timestamp, visibility, write } from "./shared.ts";

const book = z.strictObject({ bookSlug: ref });
const pageOfBook = page.extend(book.shape);
const chapterIndex = z.int().positive();
const count = z.int().nonnegative();
const summary = book.extend({
  bookRef: ref,
  title: ref,
  author: z.string(),
  status: liveReadingStatusSchema,
  enrolled: z.boolean(),
  contentRevision: revision,
  chapterCount: count,
  coverMediaRef: ref.nullish(),
  coverUrl: z.string().nullish(),
  description: z.string().optional(),
  editionNo: z.string().optional(),
  enrolledCount: count.optional(),
  bubbleCount: count.optional(),
  essayCount: count.optional(),
});
const chapter = z.strictObject({ chapterIndex, title: z.string(), bubbleCount: count });
export const readingLobbyInput = page.extend({ status: liveReadingStatusSchema.optional() });
export const readingLobbyOutput = paged(summary);
export const readingOverviewInput = pageOfBook.extend({
  includeProgress: z.literal("1").optional(),
});
export const readingOverviewOutput = summary
  .extend({
    description: z.string(),
    softDeleted: z.boolean(),
    viewerProgress: z
      .lazy(() => z.strictObject({ ...progress, revision, readingSeconds: count }))
      .optional(),
    chapters: paged(chapter),
  })
  .refine((b) => b.enrolled || (!b.softDeleted && b.viewerProgress === undefined));
export const readingEnrollInput = write.extend(book.shape);
export const readingEnrollOutput = book.extend({ bookRef: ref, enrolled: z.literal(true) });
export const readingMatrixInput = pageOfBook;
export const readingMatrixOutput = paged(
  z.strictObject({
    readerRef: ref,
    displayName: ref,
    chapterIndex,
    completed: z.boolean(),
    readingSeconds: count,
    avatarUrl: z.string().nullish(),
    completedChapterIndices: z.array(chapterIndex).optional(),
    totalMinutes: count.optional(),
  }),
);

// POST /book is a read. Page the account shelf and manifests independently of the chapter body.
export const readingBookInput = z.discriminatedUnion("kind", [
  page.extend({ kind: z.literal("shelf") }),
  pageOfBook.extend({ kind: z.literal("manifest") }),
  book.extend({ kind: z.literal("chapter"), chapterIndex, contentRevision: revision }),
]);
export const readingBookOutput = z.discriminatedUnion("kind", [
  paged(summary).extend({ kind: z.literal("shelf") }),
  paged(chapter).extend({
    kind: z.literal("manifest"),
    bookRef: ref,
    contentRevision: revision,
    coverMediaRef: ref.nullish(),
  }),
  chapter.extend({
    kind: z.literal("chapter"),
    bookRef: ref,
    contentRevision: revision,
    coverMediaRef: ref.nullish(),
    sanitizedHtml: z.string(),
    mediaRefs: z.array(ref),
  }),
]);
export const readingMediaInput = book
  .extend({
    mediaRef: ref,
    kind: z.enum(["cover", "thumbnail"]).optional(),
    width: z.enum(["240", "480"]).optional(),
  })
  .refine((input) => (input.kind === "thumbnail") === (input.width !== undefined));
// Binary success travels directly in the private no-store response body.
export const readingMediaOutput = z.instanceof(Uint8Array);

export const readingLocatorSchema = z.strictObject({
  chapterIndex,
  paragraphIndex: count,
  offsetUtf16: count,
  scrollRatio: z.number().min(0).max(1).optional(),
});
const intervals = z.array(readingTimeIntervalSchema.strict()).max(24);
const progress = {
  currentLocator: readingLocatorSchema,
  furthestLocator: readingLocatorSchema,
  chapterCompletions: z
    .array(chapterIndex)
    .max(2000)
    .refine((ids) => new Set(ids).size === ids.length),
};
const bookWrite = write.extend(book.shape);
export const readingSyncInput = bookWrite.extend({ ...progress, readingTimeIntervals: intervals });
export type ReadingSyncInputV3 = z.infer<typeof readingSyncInput>;
export const readingSyncOutput = book.extend({ ...progress, revision, creditedSeconds: count });
export const readingTimeInput = bookWrite.extend({ readingTimeIntervals: intervals.min(1) });
export const readingTimeOutput = book.extend({ creditedSeconds: count });
export const readingBookmarksInput = pageOfBook;
export const readingBookmarksOutput = paged(
  z.strictObject({ bookmarkRef: ref, locator: readingLocatorSchema, createdAt: timestamp }),
);
export const readingBookmarkSetInput = reaction.extend({
  ...book.shape,
  locator: readingLocatorSchema,
});
export const readingBookmarkSetOutput = z.strictObject({ bookmarked: z.boolean() });

export const readingBubblesInput = pageOfBook.extend({ chapterIndex, readerRef: ref.optional() });
// Reuse the whole-chapter (-1) and quote-range invariants on both sides of the wire.
const bubble = createMarginBubbleInputSchema
  .safeExtend({ targetType: z.literal("book_chapter") })
  .strict();
export const readingBubbleCreateInput = bubble.safeExtend(write.shape);
export const readingBubblesOutput = paged(
  bubble.safeExtend({
    bubbleRef: ref,
    readerRef: ref,
    displayName: ref,
    parentRef: ref.nullable(),
    revision,
    createdAt: timestamp,
    cleverCount: count,
    agreeCount: count,
    authorAvatarUrl: z.string().nullish(),
    isMine: z.boolean().optional(),
    likeCount: count.optional(),
    viewerLiked: z.boolean().optional(),
    rootRef: ref.optional(),
  }),
);
export const readingBubbleWithdrawInput = edit.extend({ bubbleRef: ref });
export const readingBubbleReplyInput = write.extend({
  bubbleRef: ref,
  noteText: z.string().trim().min(1).max(2000),
});
export const readingBubbleReactInput = reaction.extend({
  bubbleRef: ref,
  kind: z.enum(["clever", "agree"]),
});

const essayHeader = z.strictObject({
  title: z.string().trim().min(1).max(200),
  authorSlug: ref,
  hasSpoilerWarning: z.boolean(),
  visibility: visibility.or(z.literal("draft")),
});
// Plain-text blocks make the aggregate quote budget verifiable without an HTML parser.
// The server must still recount the final rendered document before publication.
export const readingEssaySchema = essayHeader
  .extend({
    blocks: z
      .array(z.strictObject({ kind: z.enum(["paragraph", "quote"]), text: z.string() }))
      .min(1),
    quotedOriginalWordsCount: count,
  })
  .refine(
    (essay) => {
      if (essay.visibility !== "public") return true;
      let remaining = READING_ESSAY_MAX_PUBLIC_QUOTE_WORDS;
      if (essay.quotedOriginalWordsCount > remaining) return false;
      for (const block of essay.blocks) {
        if (block.kind !== "quote") continue;
        if (block.text.length > remaining * 2) return false;
        remaining -= Array.from(block.text).length;
        if (remaining < 0) return false;
      }
      return true;
    },
    { path: ["quotedOriginalWordsCount"], message: "Public essay quote limit exceeded" },
  );
export const readingEssaysInput = pageOfBook;
const essayProjection = {
  authorAvatarUrl: z.string().nullish(),
  authorName: z.string().optional(),
  body: z.string().optional(),
  excerpt: z.string().optional(),
  quoteCountChars: count.optional(),
};
export const readingEssaysOutput = paged(
  essayHeader.extend({ ...essayProjection, essayRef: ref, updatedAt: timestamp, revision }),
);
export const readingEssayDetailInput = z.strictObject({ essayRef: ref });
export const readingEssayDetailOutput = readingEssaySchema.safeExtend({
  ...essayProjection,
  bookRef: ref.optional(),
  essayRef: ref,
  updatedAt: timestamp,
  revision,
});
export const readingEssaySaveInput = readingEssaySchema
  .safeExtend({ ...edit.shape, bookSlug: ref, essayRef: ref.optional() })
  .refine((e) => e.essayRef !== undefined || e.expectedRevision === 0);
