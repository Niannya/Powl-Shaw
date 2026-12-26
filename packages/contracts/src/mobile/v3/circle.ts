import { z } from "zod";
import { hasVisibleText } from "../../text-validation.ts";
import {
  cursorPageRequestSchema as page,
  cursorPageResponseSchema as paged,
} from "./pagination.ts";
import { edit, reaction, ref, revision, timestamp, visibility, write } from "./shared.ts";

export const policyMaskSchema = z.int().min(0).max(127);
const policyBits = {
  title: 1,
  author: 2,
  publisher: 4,
  isbn: 8,
  progress: 16,
  readingSeconds: 32,
  finishedAt: 64,
} as const;
const metadata = z.strictObject({
  policyMask: policyMaskSchema,
  title: z.string().nullish(),
  author: z.string().nullish(),
  publisher: z.string().nullish(),
  isbn: z.string().nullish(),
  progress: z.number().min(0).max(1).nullish(),
  readingSeconds: z.int().nonnegative().nullish(),
  finishedAt: timestamp.nullish(),
});
// Mirror 0015 on reads as well as writes, including nested cards in a list or feed.
export const sharedBookMetadataSchema = metadata.refine(
  (data) =>
    (Object.keys(policyBits) as (keyof typeof policyBits)[]).every(
      (key) => data[key] == null || (data.policyMask & policyBits[key]) !== 0,
    ),
  { message: "Book metadata exceeds policyMask" },
);
const bookCard = sharedBookMetadataSchema.safeExtend({
  kind: z.literal("book"),
  shareId: ref,
  revision,
});
const privacy = visibility.or(z.literal("private_self"));
const list = z.strictObject({
  kind: z.literal("list"),
  title: ref,
  description: z.string(),
  visibility: privacy,
});
const listItem = z.strictObject({ shareId: ref, recommendation: z.string() });
const listCard = list.extend({
  listId: ref,
  revision,
  items: z.array(listItem.extend({ book: sharedBookMetadataSchema })).min(1),
});
export const circleShareSchema = z.discriminatedUnion("kind", [bookCard, listCard]);
export type CircleShareV3 = z.infer<typeof circleShareSchema>;
export const circleSharesInput = page.extend({ kind: z.enum(["book", "list"]).optional() });
export const circleSharesOutput = paged(circleShareSchema);
export const circleShareSaveInput = z.discriminatedUnion("kind", [
  sharedBookMetadataSchema.safeExtend({
    ...edit.shape,
    kind: z.literal("book"),
    bookIdentity: ref,
    reuseMatching: z.boolean().optional(),
  }),
  list
    .extend({ ...edit.shape, listId: ref.optional(), items: z.array(listItem).min(1).max(100) })
    .refine(
      (l) =>
        (l.listId !== undefined || l.expectedRevision === 0) &&
        new Set(l.items.map((i) => i.shareId)).size === l.items.length,
    ),
]);

const excerpt = z.strictObject({
  shareId: ref,
  quoteText: z.string().refine((s) => !s.includes("\0") && Array.from(s).length <= 300),
  noteText: z.string().refine((s) => !s.includes("\0") && Array.from(s).length <= 1000),
  visibility: privacy,
});
const excerptCard = excerpt.extend({
  excerptRef: ref,
  revision,
  createdAt: timestamp,
  author: ref,
  book: sharedBookMetadataSchema,
});
export const circleExcerptsInput = page.extend({ shareId: ref.optional() });
export const circleExcerptsOutput = paged(excerptCard);
export const circleExcerptSaveInput = excerpt
  .extend({ ...edit.shape, excerptRef: ref.optional() })
  .refine(
    (e) =>
      (e.excerptRef !== undefined || e.expectedRevision === 0) &&
      (hasVisibleText(e.quoteText) || hasVisibleText(e.noteText)),
  );
const interaction = { excerptRef: ref, entityKind: z.enum(["excerpt", "list"]).optional() };
export const circleExcerptReplyInput = write.extend({
  ...interaction,
  body: z.string().trim().min(1).max(1000).refine(hasVisibleText),
});
export const circleExcerptReactInput = reaction.extend({
  ...interaction,
  entityKind: z.enum(["excerpt", "list", "salon"]).optional(),
});
const entity = z.strictObject({ kind: z.enum(["bubble", "excerpt", "list"]), entityRef: ref });
export const circleValidateInput = z.strictObject({ refs: z.array(entity).max(100) });
export const circleValidateOutput = z.strictObject({ valid: z.array(entity).max(100) });
export const circleFeedInput = page.extend({ kind: entity.shape.kind.optional() });
const activity = z.strictObject({
  entityRef: ref,
  createdAt: timestamp,
  author: ref,
  authorAvatarUrl: z.string().nullish(),
  bookCoverUrl: z.string().nullish(),
  likeCount: z.int().nonnegative().optional(),
  viewerLiked: z.boolean().optional(),
  replyCount: z.int().nonnegative().optional(),
  replies: z
    .array(
      z.strictObject({
        id: ref,
        authorName: ref,
        authorAvatarUrl: z.string().nullish(),
        body: z.string(),
        createdAt: timestamp,
      }),
    )
    .max(20)
    .optional(),
});
export const circleFeedOutput = paged(
  z.discriminatedUnion("kind", [
    activity.extend({
      kind: z.literal("bubble"),
      bookSlug: ref,
      chapterIndex: z.int().positive(),
      quote: z.string(),
      note: z.string(),
    }),
    activity.extend({ kind: z.literal("excerpt"), excerpt: excerptCard.extend({ visibility }) }),
    activity.extend({ kind: z.literal("list"), list: listCard.extend({ visibility }) }),
  ]),
);
