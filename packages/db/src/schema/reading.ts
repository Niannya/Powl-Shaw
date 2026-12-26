import type { AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import { desc } from "drizzle-orm";
import { index, integer, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { authors, users } from "./identity";

/** 07 §5.1 margin_bubbles — I-11 three target types */
export const marginBubbles = sqliteTable(
  "margin_bubbles",
  {
    id: text("id").primaryKey(),
    targetType: text("target_type", { enum: ["work", "work_chapter", "book_chapter"] }).notNull(),
    targetId: text("target_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    authorId: text("author_id").references(() => authors.id, { onDelete: "set null" }),
    displayName: text("display_name").notNull(),
    quoteExact: text("quote_exact").notNull(),
    quotePrefix: text("quote_prefix").notNull().default(""),
    quoteSuffix: text("quote_suffix").notNull().default(""),
    paragraphIndex: integer("paragraph_index").notNull().default(0),
    charOffsetStart: integer("char_offset_start").notNull().default(0),
    charOffsetEnd: integer("char_offset_end").notNull().default(0),
    noteText: text("note_text").notNull().default(""),
    visibility: text("visibility", { enum: ["co_reading_shared", "private_self"] })
      .notNull()
      .default("co_reading_shared"),
    repliesCount: integer("replies_count").notNull().default(0),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    index("idx_bubbles_target").on(t.targetType, t.targetId, t.createdAt),
    index("idx_margin_bubbles_target_created").on(t.targetType, t.targetId, t.createdAt, t.id),
    index("idx_bubbles_user").on(t.userId, t.visibility),
  ],
);

/** 07 §5.1a margin_bubble_replies */
export const marginBubbleReplies = sqliteTable(
  "margin_bubble_replies",
  {
    id: text("id").primaryKey(),
    bubbleId: text("bubble_id")
      .notNull()
      .references(() => marginBubbles.id, { onDelete: "cascade" }),
    parentReplyId: text("parent_reply_id").references(
      (): AnySQLiteColumn => marginBubbleReplies.id,
      {
        onDelete: "set null",
      },
    ),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    authorId: text("author_id").references(() => authors.id, { onDelete: "set null" }),
    displayName: text("display_name").notNull(),
    contentText: text("content_text").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    index("idx_bubble_replies_bubble").on(t.bubbleId, t.createdAt),
    index("idx_bubble_replies_parent").on(t.parentReplyId),
  ],
);

/** 07 §5.1b margin_bubble_reactions */
export const marginBubbleReactions = sqliteTable(
  "margin_bubble_reactions",
  {
    id: text("id").primaryKey(),
    bubbleId: text("bubble_id")
      .notNull()
      .references(() => marginBubbles.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    displayName: text("display_name").notNull(),
    kind: text("kind", { enum: ["clever", "agree"] }).notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("uniq_bubble_reaction").on(t.bubbleId, t.userId, t.kind),
    index("idx_bubble_reactions_bubble").on(t.bubbleId, t.kind),
  ],
);

/** 07 §5.2 reading_books */
export const readingBooks = sqliteTable("reading_books", {
  id: text("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  title: text("title").notNull(),
  bookAuthor: text("book_author").notNull(),
  introMarkdown: text("intro_markdown").notNull().default(""),
  scheduleWeeksJson: text("schedule_weeks_json").notNull().default("[]"),
  status: text("status", { enum: ["recruiting", "active", "concluded", "taken_down"] })
    .notNull()
    .default("recruiting"),
  accessMode: text("access_mode", { enum: ["enrolled_only", "concluded_members_readonly"] })
    .notNull()
    .default("enrolled_only"),
  copyrightBasis: text("copyright_basis", {
    enum: ["public_domain", "licensed", "club_internal_study"],
  }).notNull(),
  copyrightNote: text("copyright_note").notNull().default(""),
  takenDownAt: text("taken_down_at"),
  /** Ordinary program suspension — independent of the copyright takedown above. */
  deletedFromStatus: text("deleted_from_status"),
  deletedAt: text("deleted_at"),
  totalChapters: integer("total_chapters").notNull().default(0),
  contentRevision: integer("content_revision").notNull().default(1),
  uploadedById: text("uploaded_by_id")
    .notNull()
    .references(() => users.id, { onDelete: "restrict" }),
  createdAt: text("created_at").notNull(),
});

/** 07 §5.3 reading_chapters */
export const readingChapters = sqliteTable(
  "reading_chapters",
  {
    id: text("id").primaryKey(),
    bookId: text("book_id")
      .notNull()
      .references(() => readingBooks.id, { onDelete: "cascade" }),
    chapterIndex: integer("chapter_index").notNull(),
    title: text("title").notNull(),
    sanitizedHtml: text("sanitized_html").notNull(),
    wordCount: integer("word_count").notNull().default(0),
    sharedBubbleCount: integer("shared_bubble_count").notNull().default(0),
  },
  (t) => [uniqueIndex("uniq_book_chapter").on(t.bookId, t.chapterIndex)],
);

/** 07 §5.4 reading_enrollments */
export const readingEnrollments = sqliteTable(
  "reading_enrollments",
  {
    id: text("id").primaryKey(),
    bookId: text("book_id")
      .notNull()
      .references(() => readingBooks.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    authorId: text("author_id").references(() => authors.id, { onDelete: "set null" }),
    lastChapterIndex: integer("last_chapter_index").notNull().default(1),
    lastScrollParagraph: integer("last_scroll_paragraph").notNull().default(0),
    currentChapterIndex: integer("current_chapter_index").notNull().default(1),
    currentScrollParagraph: integer("current_scroll_paragraph").notNull().default(0),
    currentScrollRatio: real("current_scroll_ratio").notNull().default(0),
    lastReadAt: text("last_read_at").notNull().default(""),
    readingSeconds: integer("reading_seconds").notNull().default(0),
    readingTimeThrough: integer("reading_time_through").notNull().default(0),
    completedChaptersJson: text("completed_chapters_json").notNull().default("[]"),
    spoilerLockEnabled: integer("spoiler_lock_enabled").notNull().default(0),
    enrolledAt: text("enrolled_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("uniq_reading_enrollment").on(t.bookId, t.userId),
    index("idx_reading_enrollments_book_progress").on(
      t.bookId,
      desc(t.lastChapterIndex),
      desc(t.id),
    ),
    index("idx_reading_enrollments_user").on(t.userId, t.bookId),
  ],
);

/** 07 §5.5 reading_essays */
export const readingEssays = sqliteTable(
  "reading_essays",
  {
    id: text("id").primaryKey(),
    bookId: text("book_id")
      .notNull()
      .references(() => readingBooks.id, { onDelete: "cascade" }),
    authorId: text("author_id")
      .notNull()
      .references(() => authors.id, { onDelete: "restrict" }),
    title: text("title").notNull(),
    contentHtml: text("content_html").notNull(),
    contentDocJson: text("content_doc_json").notNull().default("{}"),
    hasSpoilerWarning: integer("has_spoiler_warning").notNull().default(0),
    maxSpoilerChapterIndex: integer("max_spoiler_chapter_index"),
    likesCount: integer("likes_count").notNull().default(0),
    visibility: text("visibility", { enum: ["public", "members_only"] })
      .notNull()
      .default("public"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    index("idx_reading_essays_book_vis").on(t.bookId, t.visibility, desc(t.createdAt)),
    index("idx_reading_essays_author").on(t.authorId, t.visibility, desc(t.createdAt)),
  ],
);

/** V6+ co-reading cross-device bookmarks (`reading_bookmarks`, table #52) */
export const readingBookmarks = sqliteTable(
  "reading_bookmarks",
  {
    id: text("id").primaryKey(),
    bookId: text("book_id")
      .notNull()
      .references(() => readingBooks.id, { onDelete: "cascade" }),
    chapterId: text("chapter_id")
      .notNull()
      .references(() => readingChapters.id, { onDelete: "cascade" }),
    chapterIndex: integer("chapter_index").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    paragraphIndex: integer("paragraph_index").notNull().default(0),
    charOffset: integer("char_offset").notNull().default(0),
    quoteSnippet: text("quote_snippet").notNull().default(""),
    noteLabel: text("note_label").notNull().default(""),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    index("idx_reading_bookmarks_book_user").on(t.bookId, t.userId, t.createdAt),
    uniqueIndex("uniq_reading_bookmark_anchor").on(t.chapterId, t.userId, t.paragraphIndex),
  ],
);
