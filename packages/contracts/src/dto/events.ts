import type { EventEmblemAssetKey, TrackVariant, WorkVisibility } from "../constants.ts";
import type {
  EventAdvancementStatus,
  EventCategory,
  EventJudgeRow,
  EventRow,
  EventStatus,
  EventSubmissionRow,
  EventTrackRow,
} from "../entities/events.ts";

const internalCollectionLabel = "[内部馆藏篇目 · 受邀登录后可见]" as const;
const ulid = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

export interface EventErratumDto {
  reason: string;
  changesSummary: string;
}

function toErrataDtos(text: string): EventErratumDto[] {
  const entries = readJson(text);
  if (!Array.isArray(entries)) return [];

  const result: EventErratumDto[] = [];
  for (const entry of entries) {
    if (
      isRecord(entry) &&
      typeof entry.reason === "string" &&
      typeof entry.changesSummary === "string"
    ) {
      result.push({ reason: entry.reason, changesSummary: entry.changesSummary });
    }
  }
  return result;
}

const safeThreadIdPattern = /^[a-zA-Z0-9_-]{1,64}$/;

function extractTalkSummaryThreadId(capabilitiesText: string): string | null {
  const parsed = readJson(capabilitiesText);
  if (!isRecord(parsed) || typeof parsed.talkSummaryThreadId !== "string") {
    return null;
  }
  const trimmed = parsed.talkSummaryThreadId.trim();
  if (!safeThreadIdPattern.test(trimmed)) {
    return null;
  }
  return trimmed;
}

/**
 * Public/editorial event DTO (`05 §3`, `D73`, `D75`).
 * V6 events share the `core` vermilion accent zone; experimental BP/snapshot fields are omitted.
 */
export interface EventDto {
  slug: string;
  title: string;
  category: EventCategory;
  editionNumber: number | null;
  roundCode: string | null;
  status: EventStatus;
  manifestoMarkdown: string;
  writingDeadlineAt: string | null;
  reviewDeadlineAt: string | null;
  emblemAssetKey: EventEmblemAssetKey | null;
  coverNumeral: string | null;
  /** Optional `/salon/threads/[id]` Creator Talk summary thread reference (`05 §3.1`, `D75`). */
  talkSummaryThreadId: string | null;
  intakeOpen?: boolean;
  reviewOpen?: boolean;
  parentEventId?: string | null;
  errata: EventErratumDto[];
}

export function toEventDto(row: EventRow): EventDto {
  const takenDown = row.taken_down_at !== null && row.taken_down_at !== undefined;
  const intakeOpen =
    !takenDown &&
    (row.intake_open !== null && row.intake_open !== undefined
      ? row.intake_open !== 0
      : row.status === "writing" || row.status === "review");
  const reviewOpen =
    !takenDown &&
    (row.review_open !== null && row.review_open !== undefined
      ? row.review_open === 1
      : row.status === "writing" || row.status === "review" || row.status === "talk");
  return {
    slug: row.slug,
    title: row.title,
    category: row.category,
    editionNumber: row.edition_number,
    roundCode: row.round_code,
    status: row.status,
    manifestoMarkdown: row.manifesto_markdown,
    writingDeadlineAt: row.writing_deadline_at,
    reviewDeadlineAt: row.review_deadline_at,
    emblemAssetKey: row.emblem_asset_key,
    coverNumeral: row.cover_numeral,
    talkSummaryThreadId: extractTalkSummaryThreadId(row.capabilities_config_json),
    intakeOpen,
    reviewOpen,
    parentEventId: row.parent_event_id ?? null,
    errata: row.status === "archived" ? toErrataDtos(row.errata_log_json) : [],
  };
}

export interface EventTrackDto {
  slug: string;
  name: string;
  variant: TrackVariant;
  isTeaRoom: boolean;
}

export function toEventTrackDto(row: EventTrackRow): EventTrackDto {
  return {
    slug: row.slug,
    name: row.name,
    variant: row.track_variant,
    isTeaRoom: row.is_tea_room === 1,
  };
}

export interface EventJudgeDto {
  judgePersonaAlias: string;
}

export function toEventJudgeDto(row: EventJudgeRow): EventJudgeDto {
  return { judgePersonaAlias: row.judge_persona_alias };
}

export type EventListingAudience = "guest" | "member";

/** Visibility of a joined work as checked on the server, not a request-provided value. */
export interface EventListingWork {
  slug: string;
  visibility: WorkVisibility;
}

export interface EventInternalWorkPlaceholderDto {
  kind: "internal_collection";
  label: typeof internalCollectionLabel;
}

function listingAccess(
  visibility: WorkVisibility,
  audience: EventListingAudience,
): "visible" | "internal_collection" | "hidden" {
  if (visibility === "published") return "visible";
  if (visibility === "members_only") {
    return audience === "member" ? "visible" : "internal_collection";
  }
  // Sealed and nonpublished drafts are absent, not denormalized into placeholders.
  return "hidden";
}

export type EventSubmissionDto =
  | EventInternalWorkPlaceholderDto
  | {
      kind: "work";
      workSlug: string;
      title: string;
      advancementStatus: Exclude<EventAdvancementStatus, "withdrawn">;
      resultLabel: string | null;
    };

/** The caller filters and stably shuffles blind rows by the required hash, never by time. */
export function toEventSubmissionDto(
  row: EventSubmissionRow,
  work: EventListingWork & { title: string; isRevealed: boolean },
  audience: EventListingAudience,
): EventSubmissionDto | null {
  const access = listingAccess(work.visibility, audience);
  if (row.advancement_status === "withdrawn" || access === "hidden") return null;
  if (access === "internal_collection") {
    return { kind: "internal_collection", label: internalCollectionLabel };
  }
  // Work slugs come from the route contract; never let a raw ULID stand in as a fallback.
  if (work.slug.length === 0 || ulid.test(work.slug)) return null;

  return {
    kind: "work",
    workSlug: work.slug,
    title: work.title,
    advancementStatus: work.isRevealed ? row.advancement_status : "none",
    resultLabel: work.isRevealed ? row.manual_result_label : null,
  };
}
