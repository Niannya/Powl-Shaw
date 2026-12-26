import type { AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";
import { authors, users } from "./identity";
import { eventJudges, eventSubmissions, eventTracks, events } from "./events";
import { works } from "./works";

/** 06 §5.1 reviews */
export const reviews = sqliteTable(
  "reviews",
  {
    id: text("id").primaryKey(),
    eventId: text("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "restrict" }),
    trackId: text("track_id")
      .notNull()
      .references(() => eventTracks.id, { onDelete: "restrict" }),
    submissionId: text("submission_id").references(() => eventSubmissions.id, {
      onDelete: "set null",
    }),
    judgeId: text("judge_id").references(() => eventJudges.id, { onDelete: "set null" }),
    judgeDisplayName: text("judge_display_name").notNull().default(""),
    asSelf: integer("as_self").notNull().default(0),
    lastEditorId: text("last_editor_id").references(() => users.id, { onDelete: "set null" }),
    editHistoryJson: text("edit_history_json").notNull().default("[]"),
    reviewerUserId: text("reviewer_user_id").references(() => users.id, { onDelete: "set null" }),
    bodyMarkdown: text("body_markdown").notNull(),
    bodyHtml: text("body_html").notNull(),
    passVote: text("pass_vote", { enum: ["pass", "fail", "abstain"] }),
    importDedupHash: text("import_dedup_hash"),
    version: integer("version").notNull().default(1),
    deletedAt: text("deleted_at"),
    updatedAt: text("updated_at").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("uniq_reviews_submission_judge")
      .on(t.submissionId, t.judgeId)
      .where(
        sql`${t.submissionId} IS NOT NULL AND ${t.judgeId} IS NOT NULL AND ${t.deletedAt} IS NULL`,
      ),
    uniqueIndex("uniq_reviews_tearoom_import")
      .on(t.eventId, t.trackId, t.importDedupHash)
      .where(
        sql`${t.submissionId} IS NULL AND ${t.importDedupHash} IS NOT NULL AND ${t.deletedAt} IS NULL`,
      ),
    uniqueIndex("uniq_reviews_submission_vote")
      .on(t.submissionId, t.reviewerUserId)
      .where(
        sql`${t.submissionId} IS NOT NULL AND ${t.reviewerUserId} IS NOT NULL AND ${t.passVote} IS NOT NULL AND ${t.deletedAt} IS NULL`,
      ),
    index("idx_reviews_event_live")
      .on(t.eventId, t.trackId, t.createdAt)
      .where(sql`${t.deletedAt} IS NULL`),
    index("idx_reviews_event_reviewer")
      .on(t.eventId, t.reviewerUserId)
      .where(sql`${t.deletedAt} IS NULL`),
    index("idx_reviews_reviewer_live")
      .on(t.reviewerUserId, t.eventId)
      .where(sql`${t.deletedAt} IS NULL`),
    index("idx_reviews_judge_live")
      .on(t.judgeId)
      .where(sql`${t.deletedAt} IS NULL AND ${t.judgeId} IS NOT NULL`),
    index("idx_reviews_submission_live")
      .on(t.submissionId, t.eventId, t.trackId)
      .where(sql`${t.deletedAt} IS NULL`),
  ],
);

/** 06 §5.2 review_citations */
export const reviewCitations = sqliteTable(
  "review_citations",
  {
    id: text("id").primaryKey(),
    fromReviewId: text("from_review_id")
      .notNull()
      .references(() => reviews.id, { onDelete: "cascade" }),
    toReviewId: text("to_review_id").references(() => reviews.id, { onDelete: "set null" }),
    quotedExcerpt: text("quoted_excerpt").notNull(),
    quotePrefix: text("quote_prefix").notNull().default(""),
    quoteSuffix: text("quote_suffix").notNull().default(""),
    targetParagraphIndex: integer("target_paragraph_index").notNull().default(0),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    index("idx_citations_to").on(t.toReviewId),
    index("idx_citations_from").on(t.fromReviewId),
  ],
);

/** 06 §5.3 review_postscripts */
export const reviewPostscripts = sqliteTable(
  "review_postscripts",
  {
    id: text("id").primaryKey(),
    reviewId: text("review_id")
      .notNull()
      .references(() => reviews.id, { onDelete: "cascade" }),
    parentPostscriptId: text("parent_postscript_id").references(
      (): AnySQLiteColumn => reviewPostscripts.id,
      { onDelete: "set null" },
    ),
    userId: text("user_id").references(() => users.id, { onDelete: "set null" }),
    authorId: text("author_id").references(() => authors.id, { onDelete: "set null" }),
    displayAlias: text("display_alias").notNull(),
    isWorkAuthor: integer("is_work_author").notNull().default(0),
    contentText: text("content_text").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    index("idx_postscripts_review").on(t.reviewId, t.createdAt),
    index("idx_postscripts_parent").on(t.parentPostscriptId),
  ],
);

/** 06 §5.4 askbox_items — no muted_for_author_ids_json (I-06) */
export const askboxItems = sqliteTable(
  "askbox_items",
  {
    id: text("id").primaryKey(),
    recipientUserId: text("recipient_user_id").references(() => users.id, { onDelete: "restrict" }),
    groupRef: text("group_ref"),
    sendKey: text("send_key"),
    answerByline: text("answer_byline"),
    allowPublic: integer("allow_public").notNull().default(1),
    isListed: integer("is_listed").notNull().default(0),
    archivedAt: text("archived_at"),
    requestVersion: integer("request_version"),
    editedAt: text("edited_at"),
    scopeType: text("scope_type", { enum: ["event_talk", "author_room"] }).notNull(),
    targetEventId: text("target_event_id").references(() => events.id, { onDelete: "set null" }),
    targetAuthorId: text("target_author_id").references(() => authors.id, { onDelete: "set null" }),
    targetWorkId: text("target_work_id").references(() => works.id, { onDelete: "set null" }),
    senderAuthorId: text("sender_author_id").references(() => authors.id, { onDelete: "set null" }),
    senderUserId: text("sender_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    senderDisplayName: text("sender_display_name"),
    isAnonymous: integer("is_anonymous").notNull().default(0),
    questionText: text("question_text").notNull(),
    answerMarkdown: text("answer_markdown"),
    answerHtml: text("answer_html"),
    answeredById: text("answered_by_id").references(() => users.id, { onDelete: "set null" }),
    version: integer("version").notNull().default(1),
    status: text("status", {
      enum: [
        "pending_private",
        "answered_private",
        "withdrawn",
        "answered_held",
        "answered_public",
        "archived_hidden",
        "reported",
      ],
    })
      .notNull()
      .default("pending_private"),
    answeredAt: text("answered_at"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("uniq_askbox_send").on(t.senderUserId, t.sendKey),
    uniqueIndex("uniq_askbox_delivery").on(t.groupRef, t.recipientUserId),
    index("idx_askbox_inbox").on(t.recipientUserId, t.status, t.createdAt),
    index("idx_askbox_sent").on(t.senderUserId, t.createdAt),
    index("idx_askbox_public").on(t.isListed, t.status, t.answeredAt),
    index("idx_askbox_author_status").on(t.targetAuthorId, t.status),
    index("idx_askbox_event_status").on(t.targetEventId, t.status),
    index("idx_askbox_work_status").on(t.targetWorkId, t.status),
  ],
);

/** 06 §5.5 review_seconds */
export const reviewSeconds = sqliteTable(
  "review_seconds",
  {
    reviewId: text("review_id")
      .notNull()
      .references(() => reviews.id, { onDelete: "cascade" }),
    judgeId: text("judge_id")
      .notNull()
      .references(() => eventJudges.id, { onDelete: "cascade" }),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.reviewId, t.judgeId] }),
    index("idx_review_seconds_judge").on(t.judgeId),
  ],
);

/** 06 §5.6 askbox_mutes */
export const askboxMutes = sqliteTable(
  "askbox_mutes",
  {
    ownerUserId: text("owner_user_id").references(() => users.id, { onDelete: "cascade" }),
    authorId: text("author_id").references(() => authors.id, { onDelete: "cascade" }),
    mutedUserId: text("muted_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.authorId, t.mutedUserId] }),
    uniqueIndex("uniq_askbox_account_mute")
      .on(t.ownerUserId, t.mutedUserId)
      .where(sql`${t.authorId} IS NULL`),
    index("idx_askbox_mute_owner").on(t.ownerUserId, t.mutedUserId),
  ],
);
