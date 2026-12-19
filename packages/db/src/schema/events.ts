import type { TrackVariant } from "@powlshaw/contracts";
import type { AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import { index, integer, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";
import { authors, users } from "./identity";
import { works } from "./works";

/** 05 §5.1 events */
export const events = sqliteTable(
  "events",
  {
    id: text("id").primaryKey(),
    parentEventId: text("parent_event_id").references((): AnySQLiteColumn => events.id, {
      onDelete: "restrict",
    }),
    slug: text("slug").notNull().unique(),
    title: text("title").notNull(),
    category: text("category", { enum: ["powlshaw_main", "special_event"] }).notNull(),
    editionNumber: integer("edition_number"),
    roundCode: text("round_code"),
    status: text("status", { enum: ["prep", "writing", "review", "talk", "archived"] })
      .notNull()
      .default("prep"),
    version: integer("version").notNull().default(1),
    cronNotifiedFlags: integer("cron_notified_flags").notNull().default(0),
    blindReleaseMode: text("blind_release_mode", { enum: ["immediate", "at_deadline"] })
      .notNull()
      .default("immediate"),
    /** 征稿开关；NULL = legacy row, fall back to the status-derived value. */
    intakeOpen: integer("intake_open"),
    /** 允许写评开关；NULL = legacy row, fall back to `status = 'review'`. */
    reviewOpen: integer("review_open"),
    /** 可恢复撤下：非空即从所有公开读面隐去，status/归档不变。 */
    takenDownAt: text("taken_down_at"),
    takenDownReason: text("taken_down_reason"),

    requireSubmissionAudit: integer("require_submission_audit").notNull().default(0),
    enablePassTicket: integer("enable_pass_ticket").notNull().default(0),
    capabilitiesConfigJson: text("capabilities_config_json").notNull().default("{}"),
    activeRuleSnapshotId: text("active_rule_snapshot_id"),
    manifestoMarkdown: text("manifesto_markdown").notNull().default(""),
    errataLogJson: text("errata_log_json").notNull().default("[]"),
    writingDeadlineAt: text("writing_deadline_at"),
    reviewDeadlineAt: text("review_deadline_at"),
    emblemAssetKey: text("emblem_asset_key", {
      enum: ["vermilion", "lacquer", "mist", "amber", "crimson"],
    }),
    accentKey: text("accent_key", {
      enum: ["shiqing", "tenghuang", "tuorong", "canglv", "jiangzi", "zheshi"],
    }),
    coverNumeral: text("cover_numeral"),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("idx_events_parent").on(t.parentEventId, t.sortOrder, t.createdAt)],
);

/** 05 §5.2 event_tracks */
export const eventTracks = sqliteTable(
  "event_tracks",
  {
    id: text("id").primaryKey(),
    eventId: text("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    trackVariant: text("track_variant").$type<TrackVariant>().notNull().default("special"),
    isOutOfCompBucket: integer("is_out_of_comp_bucket").notNull().default(0),
    isTeaRoom: integer("is_tea_room").notNull().default(0),
    sortOrder: integer("sort_order").notNull().default(0),
  },
  (t) => [uniqueIndex("uniq_event_track_slug").on(t.eventId, t.slug)],
);

/** 05 §5.3 event_judges — I-10 nullable FK + partial unique index */
export const eventJudges = sqliteTable(
  "event_judges",
  {
    id: text("id").primaryKey(),
    eventId: text("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    userId: text("user_id").references(() => users.id, { onDelete: "set null" }),
    authorId: text("author_id").references(() => authors.id, { onDelete: "set null" }),
    judgePersonaAlias: text("judge_persona_alias").notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("uniq_event_judge")
      .on(t.eventId, t.userId)
      .where(sql`${t.userId} IS NOT NULL`),
    index("idx_event_judges_user")
      .on(t.userId, t.eventId)
      .where(sql`${t.userId} IS NOT NULL`),
    index("idx_event_judges_author")
      .on(t.authorId)
      .where(sql`${t.authorId} IS NOT NULL`),
  ],
);

/** 05 §5.6 rule_snapshots */
export const ruleSnapshots = sqliteTable("rule_snapshots", {
  id: text("id").primaryKey(),
  eventId: text("event_id")
    .notNull()
    .references(() => events.id, { onDelete: "restrict" }),
  versionTag: text("version_tag").notNull(),
  baseClonedFromId: text("base_cloned_from_id").references(
    (): AnySQLiteColumn => ruleSnapshots.id,
    {
      onDelete: "set null",
    },
  ),
  schemaJson: text("schema_json").notNull(),
  createdAt: text("created_at").notNull(),
});

/** 05 §5.7 event_match_groups */
export const eventMatchGroups = sqliteTable(
  "event_match_groups",
  {
    id: text("id").primaryKey(),
    eventId: text("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    groupCode: text("group_code").notNull(),
    title: text("title").notNull(),
    rosterSlotsJson: text("roster_slots_json").notNull().default("[]"),
    bpLogJson: text("bp_log_json").notNull().default("{}"),
    isSettled: integer("is_settled").notNull().default(0),
    overriddenByCurator: integer("overridden_by_curator").notNull().default(0),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: text("created_at").notNull(),
  },
  (t) => [uniqueIndex("uniq_event_match_group_code").on(t.eventId, t.groupCode)],
);

/** 05 §5.4 event_submissions */
export const eventSubmissions = sqliteTable(
  "event_submissions",
  {
    id: text("id").primaryKey(),
    eventId: text("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "restrict" }),
    trackId: text("track_id")
      .notNull()
      .references(() => eventTracks.id, { onDelete: "restrict" }),
    matchGroupId: text("match_group_id").references(() => eventMatchGroups.id, {
      onDelete: "set null",
    }),
    workId: text("work_id")
      .notNull()
      .references(() => works.id, { onDelete: "restrict" }),
    statusHistoryJson: text("status_history_json").notNull().default("[]"),
    initialSubmittedAt: text("initial_submitted_at").notNull(),
    advancementStatus: text("advancement_status", {
      enum: ["none", "passed", "finalist", "loss_once", "eliminated", "withdrawn"],
    })
      .notNull()
      .default("none"),
    factionKey: text("faction_key", { enum: ["faction_a", "faction_b"] }),
    isCoachAmbush: integer("is_coach_ambush").notNull().default(0),
    awardedPoints: real("awarded_points"),
    decidedById: text("decided_by_id").references(() => users.id, { onDelete: "set null" }),
    decidedAt: text("decided_at"),
    manualResultLabel: text("manual_result_label"),
    selectedKeywordsJson: text("selected_keywords_json").notNull().default("[]"),
    pinnedRuleSnapshotId: text("pinned_rule_snapshot_id").references(() => ruleSnapshots.id, {
      onDelete: "restrict",
    }),
    chosenTraitsResultJson: text("chosen_traits_result_json"),
    mapOrSandboxMetaJson: text("map_or_sandbox_meta_json"),
    sortOrder: integer("sort_order").notNull().default(0),
    // Renewal 0008 — curator mail intake provenance. NULL for every row a
    // writer submits themselves; the operator id is audit-only and stripped
    // from the sovereign archive. The partial unique index is declared below.
    intakeOperatorUserId: text("intake_operator_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    intakeIdempotencyKey: text("intake_idempotency_key"),
    intakeBatchId: text("intake_batch_id"),
    intakeContentHash: text("intake_content_hash"),
  },
  (t) => [
    uniqueIndex("uniq_submission_track").on(t.eventId, t.workId, t.trackId),
    uniqueIndex("uniq_active_submission")
      .on(t.eventId, t.workId)
      .where(sql`${t.advancementStatus} <> 'withdrawn'`),
    index("idx_submissions_match_group").on(t.matchGroupId, t.initialSubmittedAt),
    uniqueIndex("uniq_event_submissions_intake_key")
      .on(t.eventId, t.intakeIdempotencyKey)
      .where(sql`${t.intakeIdempotencyKey} IS NOT NULL`),
    index("idx_event_submissions_intake_operator")
      .on(t.intakeOperatorUserId)
      .where(sql`${t.intakeOperatorUserId} IS NOT NULL`),
    index("idx_event_submissions_work").on(t.workId, t.eventId),
  ],
);

/** 05 §5.5 event_participations */
export const eventParticipations = sqliteTable("event_participations", {
  id: text("id").primaryKey(),
  eventId: text("event_id")
    .notNull()
    .references(() => events.id, { onDelete: "cascade" }),
  userId: text("user_id").references(() => users.id, { onDelete: "set null" }),
  authorId: text("author_id").references(() => authors.id, { onDelete: "set null" }),
  displayAlias: text("display_alias").notNull(),
  participationType: text("participation_type", {
    enum: [
      "keyword_nomination",
      "prompt_proposal",
      "prompt_vote",
      "blind_draw_assignment",
      "author_homage_guess",
      "cowrite_team_glossary",
    ],
  }).notNull(),
  payloadJson: text("payload_json").notNull(),
  overriddenByCurator: integer("overridden_by_curator").notNull().default(0),
  updatedAt: text("updated_at").notNull(),
});

/** 05 §5.8 event_match_votes — voter_user_id must never be serialized */
export const eventMatchVotes = sqliteTable(
  "event_match_votes",
  {
    id: text("id").primaryKey(),
    eventId: text("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    matchGroupId: text("match_group_id")
      .notNull()
      .references(() => eventMatchGroups.id, { onDelete: "cascade" }),
    submissionId: text("submission_id")
      .notNull()
      .references(() => eventSubmissions.id, { onDelete: "cascade" }),
    voterUserId: text("voter_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("uniq_match_submission_voter").on(t.submissionId, t.voterUserId),
    index("idx_match_votes_group_sub").on(t.matchGroupId, t.submissionId),
    index("idx_match_votes_event_voter").on(t.eventId, t.voterUserId),
  ],
);
