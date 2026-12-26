import type { AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import { asc, desc, sql } from "drizzle-orm";
import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { authors, users } from "./identity";
import { works } from "./works";

/** 08 §5.1 salon_posts */
export const salonPosts = sqliteTable(
  "salon_posts",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    authorId: text("author_id").references(() => authors.id, { onDelete: "set null" }),
    displayName: text("display_name").notNull(),
    prefixTag: text("prefix_tag", {
      enum: ["漫谈", "手账", "摘句", "提案", "个人合集", "清单", "书单", "文章单"],
    }),
    channel: text("channel", { enum: ["notes", "threads"] })
      .notNull()
      .default("threads"),
    referencedWorkIdsJson: text("referenced_work_ids_json").notNull().default("[]"),
    collectionNotesJson: text("collection_notes_json").notNull().default("{}"),
    proposalStatus: text("proposal_status", { enum: ["open", "adopted", "archived"] }),
    title: text("title"),
    bodyMarkdown: text("body_markdown").notNull(),
    bodyHtml: text("body_html").notNull(),
    sourceWorkId: text("source_work_id").references(() => works.id, { onDelete: "set null" }),
    sourceRefJson: text("source_ref_json"),
    visibility: text("visibility", { enum: ["public", "members_only"] })
      .notNull()
      .default("public"),
    isPinned: integer("is_pinned").notNull().default(0),
    isCollapsed: integer("is_collapsed").notNull().default(0),
    collapsedReason: text("collapsed_reason"),
    repliesCount: integer("replies_count").notNull().default(0),
    deletedAt: text("deleted_at"),
    updatedAt: text("updated_at"),
    lastActivityAt: text("last_activity_at").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    index("idx_salon_posts_channel_act").on(
      t.channel,
      t.visibility,
      desc(t.isPinned),
      desc(t.lastActivityAt),
    ),
    index("idx_salon_posts_v3_channel_act")
      .on(t.channel, desc(t.isPinned), desc(t.lastActivityAt), desc(t.id))
      .where(sql`${t.deletedAt} IS NULL AND ${t.isCollapsed} = 0`),
    index("idx_salon_posts_source_work").on(t.sourceWorkId),
    index("idx_salon_posts_channel_created")
      .on(t.channel, t.visibility, desc(t.createdAt), asc(t.id))
      .where(sql`${t.deletedAt} IS NULL`),
    index("idx_salon_posts_vis_created")
      .on(t.visibility, desc(t.createdAt), asc(t.id))
      .where(sql`${t.deletedAt} IS NULL`),
    index("idx_salon_posts_collections")
      .on(t.channel, t.prefixTag, t.visibility, desc(t.isPinned), desc(t.createdAt))
      .where(sql`${t.deletedAt} IS NULL`),
  ],
);

/** 08 §5.2 salon_replies */
export const salonReplies = sqliteTable(
  "salon_replies",
  {
    id: text("id").primaryKey(),
    postId: text("post_id")
      .notNull()
      .references(() => salonPosts.id, { onDelete: "cascade" }),
    parentReplyId: text("parent_reply_id").references((): AnySQLiteColumn => salonReplies.id, {
      onDelete: "set null",
    }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    authorId: text("author_id").references(() => authors.id, { onDelete: "set null" }),
    displayName: text("display_name").notNull(),
    contentHtml: text("content_html").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    index("idx_salon_replies_post").on(t.postId, t.createdAt),
    index("idx_salon_replies_parent").on(t.parentReplyId),
  ],
);

/** 08 §5.3 lore_universes */
export const loreUniverses = sqliteTable("lore_universes", {
  id: text("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  descriptionMd: text("description_md").notNull().default(""),
  visibilityState: text("visibility_state", {
    enum: ["hidden", "teaser_gray_test", "public_open", "archived_readonly"],
  })
    .notNull()
    .default("teaser_gray_test"),
  leadUserIdsJson: text("lead_user_ids_json").notNull().default("[]"),
  grayTestUserIdsJson: text("gray_test_user_ids_json").notNull().default("[]"),
  eraAxisConfigJson: text("era_axis_config_json").notNull().default("[]"),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: text("created_at").notNull(),
});

/** 08 §5.4 lore_entries */
export const loreEntries = sqliteTable(
  "lore_entries",
  {
    id: text("id").primaryKey(),
    universeId: text("universe_id")
      .notNull()
      .references(() => loreUniverses.id, { onDelete: "restrict" }),
    parentId: text("parent_id").references((): AnySQLiteColumn => loreEntries.id, {
      onDelete: "restrict",
    }),
    slug: text("slug").notNull(),
    title: text("title").notNull(),
    aliasesJson: text("aliases_json").notNull().default("[]"),
    canonTier: text("canon_tier", { enum: ["canon", "apocrypha"] })
      .notNull()
      .default("apocrypha"),
    editPolicy: text("edit_policy", { enum: ["curators_only", "all_members"] })
      .notNull()
      .default("all_members"),
    infoboxJson: text("infobox_json").notNull().default("[]"),
    contentMarkdown: text("content_markdown").notNull().default(""),
    contentHtml: text("content_html").notNull().default(""),
    eraOrder: integer("era_order"),
    mapCoordJson: text("map_coord_json"),
    version: integer("version").notNull().default(1),
    updatedAt: text("updated_at").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [uniqueIndex("uniq_lore_entry_slug").on(t.universeId, t.slug)],
);

/** 08 §5.5 lore_revisions */
export const loreRevisions = sqliteTable(
  "lore_revisions",
  {
    id: text("id").primaryKey(),
    entryId: text("entry_id")
      .notNull()
      .references(() => loreEntries.id, { onDelete: "cascade" }),
    editorUserId: text("editor_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    editorDisplayName: text("editor_display_name").notNull(),
    snapshotTitle: text("snapshot_title").notNull(),
    snapshotAliasesJson: text("snapshot_aliases_json").notNull().default("[]"),
    snapshotParentId: text("snapshot_parent_id"),
    snapshotCanonTier: text("snapshot_canon_tier", { enum: ["canon", "apocrypha"] })
      .notNull()
      .default("apocrypha"),
    snapshotEraOrder: integer("snapshot_era_order"),
    snapshotMapCoordJson: text("snapshot_map_coord_json"),
    snapshotHtml: text("snapshot_html").notNull(),
    snapshotMarkdown: text("snapshot_markdown").notNull(),
    snapshotInfoboxJson: text("snapshot_infobox_json").notNull(),
    revisionNote: text("revision_note").notNull().default(""),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("idx_lore_revisions_entry").on(t.entryId, desc(t.createdAt))],
);

/** 08 §5.6 work_lore_links */
export const workLoreLinks = sqliteTable(
  "work_lore_links",
  {
    id: text("id").primaryKey(),
    entryId: text("entry_id")
      .notNull()
      .references(() => loreEntries.id, { onDelete: "cascade" }),
    workId: text("work_id")
      .notNull()
      .references(() => works.id, { onDelete: "cascade" }),
    linkSource: text("link_source", { enum: ["author_tagged", "auto_detected"] }).notNull(),
    isHiddenByAuthor: integer("is_hidden_by_author").notNull().default(0),
  },
  (t) => [uniqueIndex("uniq_work_lore").on(t.entryId, t.workId)],
);
