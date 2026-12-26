import { z } from "zod";
import { cursorPageRequestSchema, cursorPageResponseSchema } from "./pagination.ts";
import { empty, ref, timestamp, write } from "./shared.ts";

export const inboxSummaryInput = empty;
export const inboxSummaryOutput = z.strictObject({ unreadCount: z.int().nonnegative() });
export const inboxListInput = cursorPageRequestSchema.extend({
  filter: z.enum(["all", "unread"]).optional(),
  authorSlug: ref.optional(),
});
export const inboxListOutput = cursorPageResponseSchema(
  z.strictObject({
    notificationRef: ref,
    type: z.enum([
      "work_reviewed",
      "review_cited",
      "postscript_added",
      "askbox_question",
      "askbox_answer",
      "askbox_request",
      "askbox_decision",
      "askbox_unpublish",
      "bubble_replied",
      "comment_replied",
      "salon_replied",
      "claim_decided",
      "event_deadline_reminder",
    ]),
    actorDisplay: z.string(),
    targetType: z.enum([
      "work",
      "review",
      "askbox",
      "bubble",
      "comment",
      "claim",
      "salon_post",
      "event",
    ]),
    targetUrl: z.string().regex(/^\/(?![\/\\])/),
    excerpt50: z.string().max(50),
    createdAt: timestamp,
    isRead: z.boolean(),
    recipientAuthor: z.strictObject({ slug: ref, displayName: ref }).nullable(),
  }),
).extend(inboxSummaryOutput.shape);
export const inboxReadInput = z.union([
  write.extend({ all: z.literal(true) }),
  write.extend({ notificationRefs: z.array(ref).min(1).max(100) }),
]);
