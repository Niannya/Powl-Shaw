import type { EventEmblemAssetKey, TrackVariant } from "../constants.ts";

/** Storage rows for 05 §5 (4 active + 4 D73 dormant tables). JSON TEXT stays serialized. */
export type EventCategory = "powlshaw_main" | "special_event";
export type EventStatus = "prep" | "writing" | "review" | "talk" | "archived";
export type EventBlindReleaseMode = "immediate" | "at_deadline";
export type EventAdvancementStatus =
  "none" | "passed" | "finalist" | "loss_once" | "eliminated" | "withdrawn";

/** events (active in V6.0; `active_rule_snapshot_id` & `accent_key` are dormant and kept null). */
export interface EventRow {
  id: string;
  parent_event_id: string | null;
  slug: string;
  title: string;
  category: EventCategory;
  edition_number: number | null;
  round_code: string | null;
  status: EventStatus;
  /** A null override inherits the legacy stage until an operator makes an explicit choice. */
  intake_open: 0 | 1 | null;
  review_open: 0 | 1 | null;
  taken_down_at: string | null;
  taken_down_reason: string | null;
  version: number;
  cron_notified_flags: number;
  blind_release_mode: EventBlindReleaseMode;
  require_submission_audit: 0 | 1;
  enable_pass_ticket: 0 | 1;
  capabilities_config_json: string;
  /** Dormant under D73; always `null` in V6.0. */
  active_rule_snapshot_id: string | null;
  manifesto_markdown: string;
  errata_log_json: string;
  writing_deadline_at: string | null;
  review_deadline_at: string | null;
  emblem_asset_key: EventEmblemAssetKey | null;
  /** Dormant under D73/D74; V6 events use `core` vermilion zone. */
  accent_key: string | null;
  cover_numeral: string | null;
  sort_order: number;
  created_at: string;
}

/** event_tracks (active in V6.0; `track_variant` includes `'literary'` per D69). */
export interface EventTrackRow {
  id: string;
  event_id: string;
  slug: string;
  name: string;
  track_variant: TrackVariant;
  is_out_of_comp_bucket: 0 | 1;
  is_tea_room: 0 | 1;
  sort_order: number;
}

/** event_judges (active in V6.0; `user_id` is NULLABLE ON DELETE SET NULL with partial unique index). */
export interface EventJudgeRow {
  id: string;
  event_id: string;
  user_id: string | null;
  author_id: string | null;
  judge_persona_alias: string;
  sort_order: number;
  created_at: string;
}

/** event_submissions (active in V6.0; experimental columns remain null/default under D73). */
export interface EventSubmissionRow {
  /** Internal history of withdrawal and resumption on this track. */
  status_history_json?: string;
  id: string;
  event_id: string;
  track_id: string;
  /** Dormant under D73; always `null` in V6.0. */
  match_group_id: string | null;
  work_id: string;
  initial_submitted_at: string;
  advancement_status: EventAdvancementStatus;
  /** Dormant under D73; always `null` in V6.0. */
  faction_key: string | null;
  /** Dormant under D73; always `0` in V6.0. */
  is_coach_ambush: 0 | 1;
  awarded_points: number | null;
  decided_by_id: string | null;
  decided_at: string | null;
  manual_result_label: string | null;
  selected_keywords_json: string;
  /** Dormant under D73; always `null` in V6.0. */
  pinned_rule_snapshot_id: string | null;
  /** Dormant under D73; always `null` in V6.0. */
  chosen_traits_result_json: string | null;
  /** Dormant under D73; always `null` in V6.0. */
  map_or_sandbox_meta_json: string | null;
  sort_order: number;
}

/** @deprecated D73 dormant table — schema preserved, zero read/write in V6.0. */
export interface EventParticipationRow {
  id: string;
  event_id: string;
  user_id: string | null;
  author_id: string | null;
  display_alias: string;
  participation_type: string;
  payload_json: string;
  overridden_by_curator: 0 | 1;
  updated_at: string;
}

/** @deprecated D73 dormant table — schema preserved, zero read/write in V6.0. */
export interface RuleSnapshotRow {
  id: string;
  event_id: string;
  version_tag: string;
  base_cloned_from_id: string | null;
  schema_json: string;
  created_at: string;
}

/** @deprecated D73 dormant table — schema preserved, zero read/write in V6.0. */
export interface EventMatchGroupRow {
  id: string;
  event_id: string;
  group_code: string;
  title: string;
  roster_slots_json: string;
  bp_log_json: string;
  is_settled: 0 | 1;
  overridden_by_curator: 0 | 1;
  sort_order: number;
  created_at: string;
}

/** @deprecated D73 dormant table — schema preserved, zero read/write in V6.0. */
export interface EventMatchVoteRow {
  id: string;
  event_id: string;
  match_group_id: string;
  submission_id: string;
  voter_user_id: string;
  created_at: string;
}
