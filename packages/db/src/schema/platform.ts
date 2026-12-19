import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { users } from "./identity";

/** 01 §5.1 site_settings */
export const siteSettings = sqliteTable("site_settings", {
  key: text("key").primaryKey(),
  valueJson: text("value_json").notNull(),
  updatedById: text("updated_by_id").references(() => users.id, { onDelete: "set null" }),
  updatedAt: text("updated_at").notNull(),
});

/** 01 §5.2 legacy_redirects */
export const legacyRedirects = sqliteTable("legacy_redirects", {
  oldPath: text("old_path").primaryKey(),
  newPath: text("new_path").notNull(),
  statusCode: integer("status_code").notNull().default(301),
  createdAt: text("created_at").notNull(),
});

/** 01 §5.3 auth_rate_limits */
export const authRateLimits = sqliteTable(
  "auth_rate_limits",
  {
    scopeKey: text("scope_key").primaryKey(),
    failureCount: integer("failure_count").notNull().default(0),
    windowStartedAt: text("window_started_at").notNull(),
    lockedUntil: text("locked_until"),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [index("idx_auth_rate_limits_updated").on(t.updatedAt)],
);

/** 01 §5.7 action_rate_limits */
export const actionRateLimits = sqliteTable(
  "action_rate_limits",
  {
    scopeKey: text("scope_key").primaryKey(),
    actionType: text("action_type", {
      enum: [
        "auth_register",
        "auth_register_untrusted",
        "auth_login",
        "auth_reset",
        "auth_reset_untrusted",
        "auth_change_password",
        "admin_reset_code",
        "askbox_submit",
        "askbox_submit_target",
        "askbox_reply",
        "comment_create",
        "work_comment",
        "review_write",
        "review_second",
        "postscript_create",
        "bubble_write",
        "bubble_reply",
        "bubble_withdraw",
        "bubble_reaction",
        "reading_bubble_reveal",
        "salon_write",
        "salon_post",
        "salon_post_update",
        "salon_reply",
        "salon_delete",
        "work_save",
        "work_draft_save",
        "work_publish",
        "work_withdraw",
        "work_preview",
        "upload_presign",
        "work_mark",
        "claim_submit",
        "vote_cast",
        "report_submit",
        "author_profile_update",
        "avatar_upload",
        "pen_name_write",
        "rss_token_rotate",
        "bookmark_write",
      ],
    }).notNull(),
    hitCount: integer("hit_count").notNull().default(0),
    windowStartedAt: text("window_started_at").notNull(),
    expiresAt: text("expires_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [index("idx_action_rate_limits_expires").on(t.expiresAt)],
);

/** 01 §5.4 upload_jobs */
export const uploadJobs = sqliteTable(
  "upload_jobs",
  {
    id: text("id").primaryKey(),
    uploaderUserId: text("uploader_user_id").references(() => users.id, { onDelete: "set null" }),
    purpose: text("purpose", {
      enum: [
        "avatar",
        "work_docx",
        "work_media",
        "work_pdf",
        "lore_media",
        "reading_book",
        "reviews_xlsx",
      ],
    }).notNull(),
    targetEntityId: text("target_entity_id"),
    stagingKey: text("staging_key").notNull().unique(),
    expectedMime: text("expected_mime").notNull(),
    declaredBytes: integer("declared_bytes").notNull(),
    maxBytes: integer("max_bytes").notNull(),
    status: text("status", { enum: ["pending_upload", "processing", "committed", "failed"] })
      .notNull()
      .default("pending_upload"),
    processingStartedAt: text("processing_started_at"),
    attemptCount: integer("attempt_count").notNull().default(0),
    progressJson: text("progress_json"),
    stagedMediaKeysJson: text("staged_media_keys_json"),
    resultJson: text("result_json"),
    errorMessage: text("error_message"),
    expiresAt: text("expires_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    index("idx_upload_jobs_user_status").on(t.uploaderUserId, t.status),
    index("idx_upload_jobs_expires").on(t.expiresAt),
  ],
);

/** 01 §5.6 media_assets */
export const mediaAssets = sqliteTable(
  "media_assets",
  {
    id: text("id").primaryKey(),
    ownerType: text("owner_type", {
      enum: ["user", "work", "lore", "reading_book", "private_drawer"],
    }).notNull(),
    ownerId: text("owner_id").notNull(),
    fileName: text("file_name").notNull(),
    storageKey: text("storage_key").notNull().unique(),
    mimeType: text("mime_type").notNull(),
    byteSize: integer("byte_size").notNull(),
    sha256: text("sha256").notNull(),
    scope: text("scope", { enum: ["published", "draft_only"] })
      .notNull()
      .default("published"),
    chapterIndex: integer("chapter_index"),
    isBright: integer("is_bright").notNull().default(0),
    status: text("status", { enum: ["staged", "active", "deleted"] })
      .notNull()
      .default("staged"),
    uploadedByUserId: text("uploaded_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("idx_media_assets_route").on(t.ownerType, t.ownerId, t.fileName),
    index("idx_media_assets_orphan").on(t.status, t.createdAt),
  ],
);

/** 01 §5.5 search_documents (rowid aligned with search_documents_fts) */
export const searchDocuments = sqliteTable(
  "search_documents",
  {
    rowid: integer("rowid").primaryKey(),
    docType: text("doc_type", {
      enum: ["work", "work_chapter", "review", "essay", "lore", "salon", "book_chapter"],
    }).notNull(),
    entityId: text("entity_id").notNull(),
    relatedWorkId: text("related_work_id"),
    visibilityScope: text("visibility_scope").notNull(),
    isSpoilerZone: integer("is_spoiler_zone").notNull().default(0),
    plainExcerptText: text("plain_excerpt_text").notNull().default(""),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("uniq_search_doc").on(t.docType, t.entityId),
    index("idx_search_vis").on(t.visibilityScope, t.docType),
    index("idx_search_related_work").on(t.relatedWorkId),
  ],
);

/** Governance append-only audit log (`admin_audit_logs`, table #53) */
export const adminAuditLogs = sqliteTable(
  "admin_audit_logs",
  {
    id: text("id").primaryKey(),
    actorUserId: text("actor_user_id").references(() => users.id, { onDelete: "set null" }),
    action: text("action").notNull(),
    targetType: text("target_type").notNull(),
    targetId: text("target_id").notNull(),
    metadataJson: text("metadata_json").notNull().default("{}"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    index("idx_admin_audit_logs_created").on(t.createdAt),
    index("idx_admin_audit_logs_actor").on(t.actorUserId, t.createdAt),
    index("idx_admin_audit_logs_target").on(t.targetType, t.targetId, t.createdAt),
  ],
);
