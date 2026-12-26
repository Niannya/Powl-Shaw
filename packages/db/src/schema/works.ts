import type { AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { asc, desc, sql } from "drizzle-orm";
import { authors, users } from "./identity";
import { loreUniverses } from "./salon-lore";
import { events } from "./events";

/** 04 §5.1 works */
export const works = sqliteTable(
  "works",
  {
    id: text("id").primaryKey(),
    slug: text("slug").notNull().unique(),
    title: text("title").notNull(),
    subtitleHook: text("subtitle_hook").notNull().default(""),
    structureMode: text("structure_mode", { enum: ["single", "multi_chapter"] })
      .notNull()
      .default("single"),
    tocJson: text("toc_json").notNull().default("[]"),
    contentHtml: text("content_html").notNull().default(""),
    contentDocJson: text("content_doc_json"),
    sidenotesJson: text("sidenotes_json").notNull().default("[]"),
    wordCount: integer("word_count").notNull().default(0),
    layoutPreset: text("layout_preset", {
      enum: [
        "classic_book",
        "ancient_sidenotes",
        "quiet_poetry",
        "dossier_archive",
        "typewriter_mono",
        "red_hash_manuscript",
        "stage_script",
        "parallel_columns",
        "pdf_spread",
        "long_gallery",
      ],
    })
      .notNull()
      .default("classic_book"),
    typographyConfigJson: text("typography_config_json").notNull().default("{}"),
    rawCustomCss: text("raw_custom_css").notNull().default(""),
    compiledScopedCss: text("compiled_scoped_css").notNull().default(""),
    colorSchemePolicy: text("color_scheme_policy", {
      enum: ["follow_site", "light_only", "custom_only"],
    })
      .notNull()
      .default("follow_site"),
    bgmMetaJson: text("bgm_meta_json"),
    attachmentKeysJson: text("attachment_keys_json").notNull().default("[]"),
    motifTag: text("motif_tag").notNull().default(""),
    draftOwnerUserId: text("draft_owner_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    folioListed: integer("folio_listed").notNull().default(0),
    folioPinned: integer("folio_pinned").notNull().default(0),
    folioStatus: text("folio_status", { enum: ["completed", "serializing", "wip"] })
      .notNull()
      .default("completed"),
    loreUniverseId: text("lore_universe_id").references(() => loreUniverses.id, {
      onDelete: "set null",
    }),
    visibility: text("visibility", {
      enum: ["draft", "pending_review", "submitted_sealed", "published", "members_only"],
    })
      .notNull()
      .default("draft"),
    allowRobotsIndex: integer("allow_robots_index").notNull().default(0),
    needsSearchReindex: integer("needs_search_reindex").notNull().default(0),
    version: integer("version").notNull().default(1),
    initialPublishedAt: text("initial_published_at"),
    contentUpdatedAt: text("content_updated_at"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    index("idx_works_v3_catalog_sort")
      .on(t.visibility, desc(sql`COALESCE(${t.initialPublishedAt},${t.createdAt})`), desc(t.slug))
      .where(sql`${t.visibility} = 'published'`),
    index("idx_works_v3_folio_sort")
      .on(
        t.folioListed,
        t.visibility,
        desc(t.folioPinned),
        desc(sql`COALESCE(${t.initialPublishedAt},${t.createdAt})`),
        desc(t.slug),
      )
      .where(sql`${t.folioListed} = 1`),
    index("idx_works_visibility_pub").on(t.visibility, desc(t.initialPublishedAt)),
    index("idx_works_recent_public")
      .on(desc(t.initialPublishedAt), desc(t.createdAt), asc(t.id))
      .where(sql`${t.visibility} = 'published'`),
    index("idx_works_folio_pub").on(t.folioListed, t.visibility, desc(t.initialPublishedAt)),
    index("idx_works_folio_pinned_pub").on(
      t.folioListed,
      t.visibility,
      desc(t.folioPinned),
      desc(t.initialPublishedAt),
    ),
    index("idx_works_universe").on(t.loreUniverseId),
    index("idx_works_needs_reindex")
      .on(t.contentUpdatedAt)
      .where(sql`${t.needsSearchReindex} = 1`),
  ],
);

/** 04 §5.7 work_chapters */
export const workChapters = sqliteTable(
  "work_chapters",
  {
    id: text("id").primaryKey(),
    workId: text("work_id")
      .notNull()
      .references(() => works.id, { onDelete: "cascade" }),
    slug: text("slug").notNull(),
    title: text("title").notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    contentHtml: text("content_html").notNull().default(""),
    contentDocJson: text("content_doc_json"),
    sidenotesJson: text("sidenotes_json").notNull().default("[]"),
    wordCount: integer("word_count").notNull().default(0),
    version: integer("version").notNull().default(1),
    visibility: text("visibility", { enum: ["draft", "published", "members_only"] })
      .notNull()
      .default("draft"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("uniq_work_chapter_slug").on(t.workId, t.slug),
    index("idx_work_chapters_order").on(t.workId, t.sortOrder),
  ],
);

/** 04 §5.2 work_authors */
export const workAuthors = sqliteTable(
  "work_authors",
  {
    id: text("id").primaryKey(),
    workId: text("work_id")
      .notNull()
      .references(() => works.id, { onDelete: "cascade" }),
    authorId: text("author_id")
      .notNull()
      .references(() => authors.id, { onDelete: "restrict" }),
    sortOrder: integer("sort_order").notNull().default(0),
    role: text("role", { enum: ["owner", "coauthor"] })
      .notNull()
      .default("owner"),
    coauthorPostscriptMd: text("coauthor_postscript_md").notNull().default(""),
    stageAliasCode: text("stage_alias_code"),
    isRevealed: integer("is_revealed").notNull().default(1),
  },
  (t) => [
    uniqueIndex("uniq_work_author").on(t.workId, t.authorId),
    index("idx_work_authors_author").on(t.authorId, t.workId, t.isRevealed),
  ],
);

/** 04 §5.3 work_revisions */
export const workRevisions = sqliteTable(
  "work_revisions",
  {
    id: text("id").primaryKey(),
    workId: text("work_id")
      .notNull()
      .references(() => works.id, { onDelete: "cascade" }),
    chapterId: text("chapter_id").references(() => workChapters.id, { onDelete: "set null" }),
    editorUserId: text("editor_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    snapshotTitle: text("snapshot_title").notNull(),
    snapshotHtml: text("snapshot_html").notNull(),
    snapshotRawCustomCss: text("snapshot_raw_custom_css").notNull().default(""),
    snapshotScopedCss: text("snapshot_scoped_css").notNull().default(""),
    snapshotSidenotesJson: text("snapshot_sidenotes_json").notNull().default("[]"),
    snapshotTypographyConfigJson: text("snapshot_typography_config_json").notNull().default("{}"),
    snapshotDocJson: text("snapshot_doc_json"),
    isMilestone: integer("is_milestone").notNull().default(0),
    changeNote: text("change_note").notNull().default(""),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    index("idx_work_revisions_work_chapter").on(t.workId, t.chapterId, desc(t.createdAt)),
    index("idx_work_revisions_retention").on(
      t.workId,
      t.chapterId,
      t.isMilestone,
      desc(t.createdAt),
    ),
  ],
);

/** 04 §5.4 work_relations */
export const workRelations = sqliteTable(
  "work_relations",
  {
    id: text("id").primaryKey(),
    eventId: text("event_id").references(() => events.id, { onDelete: "set null" }),
    relationType: text("relation_type", { enum: ["exchange_pair", "variant"] })
      .notNull()
      .default("exchange_pair"),
    sourceWorkId: text("source_work_id")
      .notNull()
      .references(() => works.id, { onDelete: "cascade" }),
    derivedWorkId: text("derived_work_id")
      .notNull()
      .references(() => works.id, { onDelete: "cascade" }),
    paragraphAlignmentJson: text("paragraph_alignment_json").notNull().default("[]"),
  },
  (t) => [
    index("idx_work_relations_source").on(t.sourceWorkId),
    index("idx_work_relations_derived").on(t.derivedWorkId),
  ],
);

/** 04 §5.5 work_marks */
export const workMarks = sqliteTable(
  "work_marks",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    authorId: text("author_id").references(() => authors.id, { onDelete: "set null" }),
    targetType: text("target_type", { enum: ["work", "reading_book"] }).notNull(),
    targetId: text("target_id").notNull(),
    liked: integer("liked").notNull().default(0),
    readStatus: text("read_status", { enum: ["wish", "reading", "done"] }),
    tagsJson: text("tags_json").notNull().default("[]"),
    shortMemo: text("short_memo").notNull().default(""),
    isPublic: integer("is_public").notNull().default(1),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("uniq_work_mark").on(t.userId, t.targetType, t.targetId),
    index("idx_work_marks_target_public").on(t.targetType, t.targetId, t.isPublic, t.readStatus),
  ],
);

/** 04 §5.6 comments */
export const comments = sqliteTable(
  "comments",
  {
    id: text("id").primaryKey(),
    workId: text("work_id")
      .notNull()
      .references(() => works.id, { onDelete: "cascade" }),
    userId: text("user_id").references(() => users.id, { onDelete: "set null" }),
    authorId: text("author_id").references(() => authors.id, { onDelete: "set null" }),
    displayName: text("display_name").notNull(),
    isWorkAuthorAnon: integer("is_work_author_anon").notNull().default(0),
    parentCommentId: text("parent_comment_id").references((): AnySQLiteColumn => comments.id, {
      onDelete: "set null",
    }),
    contentHtml: text("content_html").notNull(),
    hasHeimuSpoiler: integer("has_heimu_spoiler").notNull().default(0),
    deletedAt: text("deleted_at"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    index("idx_comments_work").on(t.workId, t.createdAt),
    index("idx_comments_parent").on(t.parentCommentId),
    index("idx_comments_created_live")
      .on(desc(t.createdAt), desc(t.id))
      .where(sql`${t.deletedAt} IS NULL AND ${t.hasHeimuSpoiler} = 0`),
  ],
);

/** 04 §5.8 work_drafts */
export const workDrafts = sqliteTable(
  "work_drafts",
  {
    id: text("id").primaryKey(),
    workId: text("work_id")
      .notNull()
      .references(() => works.id, { onDelete: "cascade" }),
    chapterId: text("chapter_id").references(() => workChapters.id, { onDelete: "cascade" }),
    editorUserId: text("editor_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    draftTitle: text("draft_title").notNull().default(""),
    draftDocJson: text("draft_doc_json"),
    draftRawCss: text("draft_raw_css").notNull().default(""),
    draftSidenotesJson: text("draft_sidenotes_json").notNull().default("[]"),
    baseVersion: integer("base_version").notNull().default(1),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("uniq_work_drafts_single")
      .on(t.workId, t.editorUserId)
      .where(sql`${t.chapterId} IS NULL`),
    uniqueIndex("uniq_work_drafts_chapter")
      .on(t.workId, t.chapterId, t.editorUserId)
      .where(sql`${t.chapterId} IS NOT NULL`),
  ],
);
