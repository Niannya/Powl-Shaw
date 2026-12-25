import { desc, sql } from "drizzle-orm";
import {
  index,
  check,
  type AnySQLiteColumn,
  primaryKey,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

/** 03 §5.1 users */
export const users = sqliteTable(
  "users",
  {
    id: text("id").primaryKey(),
    username: text("username").notNull().unique(),
    passwordHash: text("password_hash").notNull(),
    role: text("role", { enum: ["member", "curator", "admin"] })
      .notNull()
      .default("member"),
    status: text("status", { enum: ["active", "suspended", "deactivated"] })
      .notNull()
      .default("active"),
    requirePreReview: integer("require_pre_review").notNull().default(0),
    resetTokenHash: text("reset_token_hash"),
    resetExpiresAt: text("reset_expires_at"),
    inboxRssTokenHash: text("inbox_rss_token_hash").unique(),
    isActive: integer("is_active").notNull().default(1),
    /** Public profile identity is independent of login credentials. */
    publicProfileSlug: text("public_profile_slug"),
    profileMergedSlugsJson: text("profile_merged_slugs_json").notNull().default("[]"),
    profileNickname: text("profile_nickname").notNull().default(""),
    profileSignature: text("profile_signature").notNull().default(""),
    profileAvatarKey: text("profile_avatar_key"),
    /** Nullable curated work-id list; NULL keeps the legacy public set. */
    profileWorkIdsJson: text("profile_work_ids_json"),
    profileVersion: integer("profile_version").notNull().default(0),
    profileBioMarkdown: text("profile_bio_markdown").notNull().default(""),
    profileHiddenAuthorIdsJson: text("profile_hidden_author_ids_json").notNull().default("[]"),
    profileHiddenWorkIdsJson: text("profile_hidden_work_ids_json").notNull().default("[]"),
    askboxEnabled: integer("askbox_enabled").notNull().default(1),
    askboxAnonymous: integer("askbox_anonymous").notNull().default(1),
    askboxIntro: text("askbox_intro").notNull().default(""),
    askboxAuthorId: text("askbox_author_id").references((): AnySQLiteColumn => authors.id, {
      onDelete: "set null",
    }),
    defaultMarkPublic: integer("default_mark_public").notNull().default(0),
    createdAt: text("created_at").notNull(),
  },
  (t) => [uniqueIndex("idx_users_public_profile_slug").on(t.publicProfileSlug)],
);

/** 03 §5.2 sessions */
export const sessions = sqliteTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    deviceLabel: text("device_label"),
    devicePlatform: text("device_platform"),
    appVersion: text("app_version"),
    lastSeenAt: text("last_seen_at"),
    sessionKind: text("session_kind", { enum: ["web", "device"] })
      .notNull()
      .default("web"),
    parentSessionId: text("parent_session_id").references((): AnySQLiteColumn => sessions.id, {
      onDelete: "cascade",
    }),
    expiresAt: text("expires_at").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    check("check_sessions_kind", sql`${t.sessionKind} IN ('web','device')`),
    index("idx_sessions_parent").on(t.parentSessionId),
    index("idx_sessions_user_id").on(t.userId),
    index("idx_sessions_expires_at").on(t.expiresAt),
  ],
);

/** 03 §5.3 invite_codes */
export const inviteCodes = sqliteTable("invite_codes", {
  id: text("id").primaryKey(),
  code: text("code").notNull().unique(),
  createdById: text("created_by_id")
    .notNull()
    .references(() => users.id, { onDelete: "restrict" }),
  batchLabel: text("batch_label").notNull(),
  maxUses: integer("max_uses").notNull().default(1),
  usedCount: integer("used_count").notNull().default(0),
  expiresAt: text("expires_at"),
  createdAt: text("created_at").notNull(),
});

/** 03 §5.4 authors */
export const authors = sqliteTable(
  "authors",
  {
    id: text("id").primaryKey(),
    slug: text("slug").notNull().unique(),
    displayName: text("display_name").notNull(),
    bioMarkdown: text("bio_markdown").notNull().default(""),
    claimedByUserId: text("claimed_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    isClaimable: integer("is_claimable").notNull().default(1),
    linkVisibility: text("link_visibility", { enum: ["public_grouped", "strictly_isolated"] })
      .notNull()
      .default("public_grouped"),
    allowRobotsIndex: integer("allow_robots_index").notNull().default(0),
    askboxEnabled: integer("askbox_enabled").notNull().default(1),
    askboxAllowAnonymous: integer("askbox_allow_anonymous").notNull().default(1),
    inboxRssTokenHash: text("inbox_rss_token_hash").unique(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    index("idx_authors_claimed_by").on(t.claimedByUserId),
    index("idx_authors_display_name").on(t.displayName),
  ],
);

/** 03 §5.5 pen_name_claims */
export const penNameClaims = sqliteTable(
  "pen_name_claims",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    authorId: text("author_id")
      .notNull()
      .references(() => authors.id, { onDelete: "cascade" }),
    targetWorkIdsJson: text("target_work_ids_json").notNull().default("[]"),
    requestedLinkVisibility: text("requested_link_visibility", {
      enum: ["public_grouped", "strictly_isolated"],
    })
      .notNull()
      .default("public_grouped"),
    proofNote: text("proof_note").notNull(),
    status: text("status", { enum: ["pending", "approved", "rejected"] })
      .notNull()
      .default("pending"),
    reviewedById: text("reviewed_by_id").references(() => users.id, { onDelete: "set null" }),
    reviewedAt: text("reviewed_at"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("uniq_pen_name_claims_pending")
      .on(t.userId, t.authorId, t.targetWorkIdsJson)
      .where(sql`${t.status} = 'pending'`),
    index("idx_pen_name_claims_author_status").on(t.authorId, t.status),
  ],
);

/** 03 §5.6 notifications */
export const notifications = sqliteTable(
  "notifications",
  {
    id: text("id").primaryKey(),
    recipientUserId: text("recipient_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    recipientAuthorId: text("recipient_author_id").references(() => authors.id, {
      onDelete: "set null",
    }),
    type: text("type", {
      enum: [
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
      ],
    }).notNull(),
    actorDisplay: text("actor_display").notNull(),
    targetType: text("target_type", {
      enum: ["work", "review", "askbox", "bubble", "comment", "claim", "salon_post", "event"],
    }).notNull(),
    targetId: text("target_id").notNull(),
    targetUrl: text("target_url").notNull(),
    excerpt: text("excerpt").notNull().default(""),
    createdAt: text("created_at").notNull(),
    readAt: text("read_at"),
  },
  (t) => [
    index("idx_notifications_user_unread").on(t.recipientUserId, t.readAt, desc(t.createdAt)),
    index("idx_notifications_cleanup").on(t.readAt, t.createdAt),
    index("idx_notifications_user_created").on(t.recipientUserId, desc(t.createdAt), desc(t.id)),
    index("idx_notifications_target").on(t.targetType, t.targetId),
  ],
);

export const userGrants = sqliteTable(
  "user_grants",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    grantKey: text("grant_key", {
      enum: ["events", "reading", "content", "members", "moderation"],
    }).notNull(),
    grantedById: text("granted_by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: text("created_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.grantKey] })],
);
