import { desc, sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { users } from "./identity";
import { readingEnrollments } from "./reading";

// Migrations 0015 and 0016 set the physical WITHOUT ROWID layout.

export const mobileStreams = sqliteTable(
  "mobile_streams",
  {
    id: text("id").primaryKey(),
    kind: text("kind", { enum: ["book", "user"] }).notNull(),
    scopeRef: text("scope_ref").notNull(),
    epoch: integer("epoch").notNull().default(1),
    headSeq: integer("head_seq").notNull().default(0),
    floorSeq: integer("floor_seq").notNull().default(0),
    bulk: integer("bulk").notNull().default(0),
  },
  (t) => [
    check("check_mobile_streams_kind", sql`${t.kind} IN ('book','user')`),
    check("check_mobile_streams_bulk", sql`${t.bulk} IN (0,1)`),
    uniqueIndex("uniq_mobile_stream_scope").on(t.kind, t.scopeRef),
  ],
);

export const mobileChanges = sqliteTable(
  "mobile_changes",
  {
    streamId: text("stream_id")
      .notNull()
      .references(() => mobileStreams.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    entityKind: text("entity_kind").notNull(),
    entityRef: text("entity_ref").notNull(),
    rootRef: text("root_ref"),
    op: text("op", { enum: ["upsert", "delete", "reset"] }).notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    check("check_mobile_changes_op", sql`${t.op} IN ('upsert','delete','reset')`),
    primaryKey({ columns: [t.streamId, t.seq] }),
  ],
);

export const mobileCircleFeed = sqliteTable(
  "mobile_circle_feed",
  {
    seq: integer("seq").primaryKey({ autoIncrement: true }),
    kind: text("kind").notNull(),
    entityRef: text("entity_ref").notNull(),
    rootRef: text("root_ref"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("idx_mobile_circle_feed_kind_seq").on(t.kind, desc(t.seq))],
);

export const mobileMutationReceipts = sqliteTable(
  "mobile_mutation_receipts",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    operationId: text("operation_id").notNull(),
    digest: text("digest").notNull(),
    responseJson: text("response_json").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.operationId] }),
    index("idx_mobile_receipts_created").on(t.createdAt),
  ],
);

export const mobileSessionCodes = sqliteTable(
  "mobile_session_codes",
  {
    codeHash: text("code_hash").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    deviceLabel: text("device_label").notNull(),
    expiresAt: text("expires_at").notNull(),
    consumedAt: text("consumed_at"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    index("idx_mobile_codes_expires").on(t.expiresAt),
    index("idx_mobile_codes_user").on(t.userId),
  ],
);

export const localReadingShares = sqliteTable(
  "local_reading_shares",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    bookIdentity: text("book_identity").notNull(),
    policyMask: integer("policy_mask").notNull().default(0),
    revision: integer("revision").notNull().default(1),
    title: text("title"),
    author: text("author"),
    publisher: text("publisher"),
    isbn: text("isbn"),
    progress: real("progress"),
    readingSeconds: integer("reading_seconds"),
    finishedAt: text("finished_at"),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    check(
      "check_local_reading_shares_policy_mask",
      sql`typeof(${t.policyMask})='integer' AND ${t.policyMask} BETWEEN 0 AND 127`,
    ),
    check(
      "check_local_reading_shares_title",
      sql`(${t.policyMask} & 1) != 0 OR ${t.title} IS NULL`,
    ),
    check(
      "check_local_reading_shares_author",
      sql`(${t.policyMask} & 2) != 0 OR ${t.author} IS NULL`,
    ),
    check(
      "check_local_reading_shares_publisher",
      sql`(${t.policyMask} & 4) != 0 OR ${t.publisher} IS NULL`,
    ),
    check("check_local_reading_shares_isbn", sql`(${t.policyMask} & 8) != 0 OR ${t.isbn} IS NULL`),
    check(
      "check_local_reading_shares_progress",
      sql`(${t.policyMask} & 16) != 0 OR ${t.progress} IS NULL`,
    ),
    check(
      "check_local_reading_shares_reading_seconds",
      sql`(${t.policyMask} & 32) != 0 OR ${t.readingSeconds} IS NULL`,
    ),
    check(
      "check_local_reading_shares_finished_at",
      sql`(${t.policyMask} & 64) != 0 OR ${t.finishedAt} IS NULL`,
    ),
    uniqueIndex("uniq_local_share_book").on(t.userId, t.bookIdentity),
    uniqueIndex("uniq_local_share_owner").on(t.id, t.userId),
  ],
);

export const circleBookLists = sqliteTable(
  "circle_book_lists",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    visibility: text("visibility", { enum: ["public", "members_only", "private_self"] })
      .notNull()
      .default("public"),
    revision: integer("revision").notNull().default(1),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    deletedAt: text("deleted_at"),
  },
  (t) => [
    index("idx_circle_book_lists_user").on(t.userId, t.updatedAt, t.id),
    uniqueIndex("uniq_circle_book_list_owner").on(t.id, t.userId),
  ],
);

export const circleBookListItems = sqliteTable(
  "circle_book_list_items",
  {
    listId: text("list_id").notNull(),
    shareId: text("share_id").notNull(),
    userId: text("user_id").notNull(),
    sortOrder: integer("sort_order").notNull(),
    recommendation: text("recommendation").notNull().default(""),
    addedAt: text("added_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.listId, t.shareId] }),
    foreignKey({
      columns: [t.listId, t.userId],
      foreignColumns: [circleBookLists.id, circleBookLists.userId],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.shareId, t.userId],
      foreignColumns: [localReadingShares.id, localReadingShares.userId],
    }).onDelete("cascade"),
    uniqueIndex("uniq_circle_book_list_sort").on(t.listId, t.sortOrder),
    index("idx_circle_book_list_items_share").on(t.shareId),
  ],
);

export const localReadingExcerpts = sqliteTable(
  "local_reading_excerpts",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    shareId: text("share_id").notNull(),
    quoteText: text("quote_text").notNull(),
    noteText: text("note_text").notNull().default(""),
    visibility: text("visibility", { enum: ["public", "members_only", "private_self"] }).notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    check(
      "check_local_reading_excerpts_quote_text",
      sql`typeof(${t.quoteText})='text' AND instr(${t.quoteText},char(0))=0 AND length(${t.quoteText})<=300`,
    ),
    check(
      "check_local_reading_excerpts_note_text",
      sql`typeof(${t.noteText})='text' AND instr(${t.noteText},char(0))=0 AND length(${t.noteText})<=1000`,
    ),
    check(
      "check_local_reading_excerpts_visibility",
      sql`${t.visibility} IN ('public','members_only','private_self')`,
    ),
    foreignKey({
      columns: [t.shareId, t.userId],
      foreignColumns: [localReadingShares.id, localReadingShares.userId],
    }).onDelete("cascade"),
    index("idx_local_excerpts_share").on(t.shareId, t.userId),
    index("idx_local_excerpts_user").on(t.userId, t.updatedAt),
  ],
);

export const localExcerptReplies = sqliteTable(
  "local_excerpt_replies",
  {
    id: text("id").primaryKey(),
    excerptId: text("excerpt_id")
      .notNull()
      .references(() => localReadingExcerpts.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    body: text("body").notNull(),
    createdAt: text("created_at").notNull(),
    deletedAt: text("deleted_at"),
  },
  (t) => [
    index("idx_local_replies_excerpt").on(t.excerptId, t.createdAt),
    index("idx_local_replies_user").on(t.userId),
  ],
);

export const localExcerptReactions = sqliteTable(
  "local_excerpt_reactions",
  {
    excerptId: text("excerpt_id")
      .notNull()
      .references(() => localReadingExcerpts.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    reaction: text("reaction").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.excerptId, t.userId] }),
    index("idx_local_reactions_user").on(t.userId),
  ],
);

export const readingTimeDays = sqliteTable(
  "reading_time_days",
  {
    enrollmentId: text("enrollment_id")
      .notNull()
      .references(() => readingEnrollments.id, { onDelete: "cascade" }),
    dayUtc: integer("day_utc").notNull(),
    spansJson: text("spans_json").notNull(),
    coveredSeconds: integer("covered_seconds").notNull(),
  },
  (t) => [
    check("check_reading_time_days_covered_seconds", sql`${t.coveredSeconds} BETWEEN 0 AND 86400`),
    primaryKey({ columns: [t.enrollmentId, t.dayUtc] }),
  ],
);
