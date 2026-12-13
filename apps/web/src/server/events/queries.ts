/**
 * P4 — 05 §3/§4 event volume, cycle wheel and event index projections.
 *
 * Public projections exclude sealed rows and use deterministic hash order
 * rather than submission chronology while entries are anonymous.
 */
import {
  toEventDto,
  toPublicWorkBylinesDto,
  toWorkIndexListEntryDto,
  type CycleWheelItemDto,
  type EventDto,
  type EventRow,
  type EventVolumeViewDto,
  type TrackVariant,
  type EventVolumeSectionDto,
  type WorkIndexListEntryDto,
  type WorkRow,
} from "@powlshaw/contracts";

import type { LibsqlClient } from "../db/index.ts";
import { blindOrderKey, isBlindEvent } from "../works/adjacent.ts";
import { loadWorkCreditsByWorkIds } from "../works/credits.ts";
import { readEventVisibility } from "./visibility.ts";

const STATUS_LABELS: Record<string, string> = {
  prep: "筹备",
  writing: "征稿",
  review: "评议",
  talk: "创作谈",
  archived: "归档",
};

const NUMERALS = ["壹", "贰", "叁", "肆", "伍", "陆", "柒", "捌", "玖", "拾"] as const;

function numeral(index: number): string {
  return NUMERALS[index] ?? String(index + 1);
}

export async function loadEventRowBySlug(
  client: LibsqlClient,
  slug: string,
): Promise<EventRow | null> {
  const result = await client.execute({
    sql: "SELECT * FROM events WHERE slug = ? AND taken_down_at IS NULL LIMIT 1",
    args: [slug],
  });
  return (result.rows[0] as unknown as EventRow | undefined) ?? null;
}

export async function getEventDto(client: LibsqlClient, slug: string): Promise<EventDto | null> {
  const row = await loadEventRowBySlug(client, slug);
  return row === null ? null : toEventDto(row);
}

export interface EventCounts {
  readonly workCount: number;
  readonly reviewCount: number;
  readonly longReviewCount: number;
  readonly hasHistory?: boolean;
}

export async function loadEventCountsById(
  client: LibsqlClient,
  eventId?: string,
): Promise<ReadonlyMap<string, EventCounts>> {
  const counts = await client.execute({
    sql: `WITH scope AS (
            SELECT id, blind_release_mode = 'at_deadline' OR CASE
              WHEN json_valid(capabilities_config_json) THEN COALESCE(
                json_extract(capabilities_config_json, '$.visibilityMode') = 'stage_anonymous', 0
              ) ELSE 0 END AS is_protected
              FROM events WHERE taken_down_at IS NULL ${eventId === undefined ? "" : "AND id = ?"}
          ), work_counts AS (
            SELECT es.event_id, COUNT(*) AS works
              FROM event_submissions es
              JOIN scope s ON s.id = es.event_id
              JOIN works w ON w.id = es.work_id
             WHERE es.advancement_status <> 'withdrawn'
               AND w.visibility IN ('published', 'members_only')
               AND (s.is_protected = 0 OR w.visibility = 'published')
             GROUP BY es.event_id
          ), review_counts AS (
            SELECT r.event_id, COUNT(*) FILTER (WHERE es.advancement_status IS NOT 'withdrawn') AS reviews,
            COUNT(*) FILTER (WHERE es.advancement_status IS NOT 'withdrawn' AND r.is_long_review=1) AS long_reviews,
            COUNT(*) FILTER (WHERE es.advancement_status='withdrawn') as history
              FROM reviews r
              JOIN scope s ON s.id = r.event_id
              LEFT JOIN event_submissions es ON es.id = r.submission_id AND es.event_id = r.event_id
              LEFT JOIN works w ON w.id = es.work_id
             WHERE r.deleted_at IS NULL AND (r.submission_id IS NULL OR (
               es.track_id=r.track_id AND w.visibility = 'published' AND NOT EXISTS (
                 SELECT 1 FROM work_authors wa WHERE wa.work_id = w.id AND wa.is_revealed <> 1
               )
             ))
             GROUP BY r.event_id
          )
          SELECT s.id, w.works, r.reviews, r.long_reviews, r.history FROM scope s
            LEFT JOIN work_counts w ON w.event_id = s.id
            LEFT JOIN review_counts r ON r.event_id = s.id`,
    args: eventId === undefined ? [] : [eventId],
  });
  return new Map(
    counts.rows.map((row) => [
      String(row["id"]),
      {
        workCount: Number(row["works"] ?? 0),
        reviewCount: Number(row["reviews"] ?? 0),
        longReviewCount: Number(row["long_reviews"] ?? 0),
        ...(Number(row?.["history"] ?? 0) > 0 ? { hasHistory: true } : {}),
      },
    ]),
  );
}

/**
 * Counts for one edition volume. Unlike summing `loadEventCountsById`, a work
 * that advances through several rounds of the same edition is counted once,
 * matching the reader's deduplicated volume view. Reviews keep the per-source
 * visibility rules: withdrawn submissions, unpublished works and works with any
 * unrevealed author are excluded.
 */
export async function loadEditionCounts(
  client: LibsqlClient,
  eventIds: readonly string[],
): Promise<EventCounts> {
  if (eventIds.length === 0) {
    return { workCount: 0, reviewCount: 0, longReviewCount: 0 };
  }
  const placeholders = eventIds.map(() => "?").join(", ");
  const result = await client.execute({
    sql: `WITH scope AS (
            SELECT id, blind_release_mode = 'at_deadline' OR CASE
              WHEN json_valid(capabilities_config_json) THEN COALESCE(
                json_extract(capabilities_config_json, '$.visibilityMode') = 'stage_anonymous', 0
              ) ELSE 0 END AS is_protected
              FROM events WHERE id IN (${placeholders}) AND taken_down_at IS NULL
          ), work_counts AS (
            SELECT COUNT(DISTINCT es.work_id) AS works
              FROM event_submissions es
              JOIN scope s ON s.id = es.event_id
              JOIN works w ON w.id = es.work_id
             WHERE es.advancement_status <> 'withdrawn'
               AND w.visibility IN ('published', 'members_only')
               AND (s.is_protected = 0 OR w.visibility = 'published')
          ), review_counts AS (
            SELECT COUNT(*) FILTER (WHERE es.advancement_status IS NOT 'withdrawn') AS reviews,
            COUNT(*) FILTER (WHERE es.advancement_status IS NOT 'withdrawn' AND r.is_long_review=1) AS long_reviews,
            COUNT(*) FILTER (WHERE es.advancement_status='withdrawn') as history
              FROM reviews r
              JOIN scope s ON s.id = r.event_id
              LEFT JOIN event_submissions es ON es.id = r.submission_id AND es.event_id = r.event_id
              LEFT JOIN works w ON w.id = es.work_id
             WHERE r.deleted_at IS NULL AND (r.submission_id IS NULL OR (
               es.track_id=r.track_id AND w.visibility = 'published' AND NOT EXISTS (
                 SELECT 1 FROM work_authors wa WHERE wa.work_id = w.id AND wa.is_revealed <> 1
               )
             ))
          )
          SELECT w.works, r.reviews, r.long_reviews, r.history
            FROM work_counts w CROSS JOIN review_counts r`,
    args: [...eventIds],
  });
  const row = result.rows[0];
  return {
    workCount: Number(row?.["works"] ?? 0),
    reviewCount: Number(row?.["reviews"] ?? 0),
    longReviewCount: Number(row?.["long_reviews"] ?? 0),
    ...(Number(row?.["history"] ?? 0) > 0 ? { hasHistory: true } : {}),
  };
}

export interface ReviewsIndexItem {
  readonly eventSlug: string;
  readonly eventTitle: string;
  readonly category: "powlshaw_main" | "special_event";
  readonly displayCode: string;
  readonly status: string;
  readonly workCount: number;
  readonly reviewCount: number;
  readonly longReviewCount: number;
  readonly href: string;
}

export interface ReviewsIndexView {
  readonly currentEvents: readonly ReviewsIndexItem[];
  readonly mainEvents: readonly ReviewsIndexItem[];
  readonly specialEvents: readonly ReviewsIndexItem[];
}

function displayCode(row: EventRow): string {
  const edition = row.edition_number === null ? "" : `第${numeral(row.edition_number - 1)}届`;
  return edition.trim();
}

/** `legacy-<n>` is the canonical main-edition volume slug. */
export function isMainEditionSlug(slug: string): boolean {
  return /^legacy-\d+$/u.test(slug);
}

/**
 * Whether an event is a friendship (友谊赛/外场) companion of its edition.
 * Friendship events keep their own standalone pages and are read as part of the
 * archived volume, but they are not competitive rounds and never become their
 * own catalogue row.
 */
export function isFriendshipEvent(event: {
  readonly slug: string;
  readonly category: string;
}): boolean {
  return event.category !== "powlshaw_main" && event.slug.endsWith("-friendship");
}

/**
 * Only archived competitive rounds and archived friendship companions belong
 * to a closed edition, even if an ongoing event shares the edition number.
 */
export function isEditionCompanionEvent(event: {
  readonly slug: string;
  readonly category: string;
  readonly status: string;
  readonly edition_number: number | null;
}): boolean {
  if (event.edition_number === null || event.status !== "archived") return false;
  if (isFriendshipEvent(event)) return true;
  return event.category === "powlshaw_main" && event.status === "archived";
}

export interface EditionSelectorRow {
  readonly id: string;
  readonly slug: string;
  readonly editionNumber: number | null;
  readonly workCount: number;
  readonly createdAt: string;
  /** Preference hint: a main round always wins over its friendship companion. */
  readonly category?: string;
}

/**
 * One deterministic row per edition. The canonical `legacy-<n>` activity wins;
 * otherwise the same-edition activity with the most visible works wins, with
 * slug/id tie-breaks so wheel selection and `activeWheelId` cannot diverge.
 */
export function selectEditionEntry<T extends EditionSelectorRow>(
  rows: readonly T[],
  editionNumber: number,
): T | undefined {
  const candidates = rows.filter((row) => row.editionNumber === editionNumber);
  const canonical = candidates.find((row) => row.slug === `legacy-${editionNumber}`);
  if (canonical !== undefined) return canonical;
  // Direct numeric URLs must resolve even when the edition has not published a
  // work yet (a freshly opened or demo edition). Callers that build the wheel
  // pre-filter `workCount > 0`, so this fallback never adds empty editions to
  // navigation; it only keeps `/powlshaw/<n>` from 404ing while the site itself
  // links to it.
  const withWorks = candidates.filter((row) => row.workCount > 0);
  const pool = withWorks.length > 0 ? withWorks : candidates;
  return [...pool].sort(
    (a, b) =>
      Number(b.category === "powlshaw_main") - Number(a.category === "powlshaw_main") ||
      b.workCount - a.workCount ||
      b.createdAt.localeCompare(a.createdAt) ||
      a.slug.localeCompare(b.slug) ||
      a.id.localeCompare(b.id),
  )[0];
}

export async function loadEditionEventIds(
  client: LibsqlClient,
  event: Pick<EventRow, "id" | "slug" | "category" | "status" | "edition_number">,
): Promise<string[]> {
  // A friendship page is a standalone legacy surface: old bookmarks and links
  // keep their own event. A main round (or a child round) still aggregates the
  // whole closed volume, friendship included.
  if (isFriendshipEvent(event)) return [event.id];
  if (!isEditionCompanionEvent(event)) return [event.id];
  const result = await client.execute({
    sql: `SELECT id, slug, category, status, edition_number
            FROM events WHERE edition_number = ? AND taken_down_at IS NULL
           ORDER BY id ASC`,
    args: [event.edition_number],
  });
  const ids: string[] = [];
  for (const row of result.rows) {
    const candidate = {
      slug: String(row["slug"] ?? ""),
      category: String(row["category"] ?? ""),
      status: String(row["status"] ?? ""),
      edition_number: row["edition_number"] === null ? null : Number(row["edition_number"]),
    };
    if (!isEditionCompanionEvent(candidate)) continue;
    ids.push(String(row["id"]));
  }
  return ids.length > 0 ? ids : [event.id];
}

/**
 * Independent `/reviews` overview (`06 §2`): both event categories, grouped by
 * category, with counts computed server-side and no viewer identity.
 */
export async function getReviewsIndexView(client: LibsqlClient): Promise<ReviewsIndexView> {
  const result = await client.execute({
    sql: `SELECT * FROM events WHERE taken_down_at IS NULL
           ORDER BY sort_order ASC, created_at ASC`,
  });
  const rows = result.rows as unknown as EventRow[];
  const currentEvents: ReviewsIndexItem[] = [];
  const mainEvents: ReviewsIndexItem[] = [];
  const specialEvents: ReviewsIndexItem[] = [];
  const countsById = await loadEventCountsById(client);
  for (const row of rows) {
    const counts = countsById.get(row.id);
    if (!counts || (row.status === "archived" && counts.reviewCount === 0)) continue;
    const item: ReviewsIndexItem = {
      eventSlug: row.slug,
      eventTitle: row.title,
      category: row.category,
      displayCode: displayCode(row),
      status: row.status,
      workCount: counts.workCount,
      reviewCount: counts.reviewCount,
      longReviewCount: counts.longReviewCount,
      href: `/reviews/${row.slug}`,
    };
    if (row.status !== "archived") currentEvents.push(item);
    else if (row.category === "powlshaw_main") mainEvents.push(item);
    else specialEvents.push(item);
  }
  return { currentEvents, mainEvents, specialEvents };
}

export type CycleWheelItem = CycleWheelItemDto;

function wheelItem(row: EventRow, isCurrent: boolean, index: number): CycleWheelItem {
  return {
    slug: row.slug,
    href: `/events/${row.slug}`,
    category: row.category,
    primaryGlyph: row.cover_numeral ?? numeral(index),
    superscriptYear:
      row.edition_number === null ? row.created_at.slice(0, 4) : String(row.edition_number),
    accessibleLabel: `${row.title}·${STATUS_LABELS[row.status] ?? row.status}`,
    status: row.status,
    isCurrent,
  };
}

/**
 * CycleWheel (`05 §3.1`, D74): a 7-slot window [-2..+4] that loops over the
 * sorted event list and includes a dashed seam when the window wraps.
 */
export async function getCycleWheelItems(
  client: LibsqlClient,
  options: { readonly now?: Date; readonly windowSize?: number } = {},
): Promise<readonly CycleWheelItem[]> {
  const size = Math.max(1, Math.min(options.windowSize ?? 7, 9));
  const result = await client.execute({
    sql: "SELECT * FROM events WHERE taken_down_at IS NULL ORDER BY sort_order ASC, created_at ASC",
  });
  const rows = result.rows as unknown as EventRow[];
  if (rows.length === 0) return [];

  const liveIndex = rows.findLastIndex((row) => row.status !== "archived");
  const currentIndex = liveIndex < 0 ? rows.length - 1 : liveIndex;
  const before = Math.floor(size / 2);
  const items: CycleWheelItem[] = [];
  for (let offset = -before; offset < size - before; offset += 1) {
    const index = (((currentIndex + offset) % rows.length) + rows.length) % rows.length;
    const row = rows[index]!;
    items.push(wheelItem(row, index === currentIndex, index));
  }
  return items;
}

export async function getEventVolumeView(
  client: LibsqlClient,
  options: {
    readonly eventSlug: string;
    readonly trackSlug?: string;
    readonly audience?: "guest" | "member";
  },
): Promise<EventVolumeViewDto | null> {
  const eventRow = await loadEventRowBySlug(client, options.eventSlug);
  if (eventRow === null) return null;

  const audience = options.audience ?? "guest";
  const nowIso = new Date().toISOString();
  const eventIds = await loadEditionEventIds(client, eventRow);
  const eventIdSql = eventIds.map(() => "?").join(", ");

  const sourceEventResult = await client.execute({
    sql: `SELECT * FROM events WHERE id IN (${eventIdSql})`,
    args: eventIds,
  });
  const sourceEvents = new Map<string, EventRow>();
  for (const row of sourceEventResult.rows) {
    sourceEvents.set(String(row["id"]), row as unknown as EventRow);
  }
  sourceEvents.set(eventRow.id, eventRow);
  const blindByEvent = new Map<string, boolean>();
  for (const [eventId, sourceEvent] of sourceEvents) {
    blindByEvent.set(eventId, isBlindEvent(sourceEvent, nowIso));
  }

  const submissions = await client.execute({
    sql: `WITH dedup AS (
            SELECT w.*, es.advancement_status, es.selected_keywords_json, es.event_id AS source_event_id,
                   et.sort_order AS track_order,
                   et.slug AS track_slug, et.name AS track_name,
                   et.track_variant AS track_variant,
                   ROW_NUMBER() OVER (
                     PARTITION BY w.id,et.slug
                     ORDER BY es.advancement_status='withdrawn',et.sort_order ASC, et.slug ASC, es.sort_order ASC
                   ) AS dedup_rank
              FROM event_submissions es
              JOIN works w ON w.id = es.work_id
              JOIN event_tracks et ON et.id = es.track_id
             WHERE es.event_id IN (${eventIdSql})
               AND w.visibility IN ('published', 'members_only')
               AND (? IS NULL OR et.slug = ?)
          )
          SELECT * FROM dedup
           WHERE dedup_rank = 1
           ORDER BY track_order ASC, track_slug ASC, initial_published_at ASC, id ASC`,
    args: [...eventIds, options.trackSlug ?? null, options.trackSlug ?? null],
  });
  const workIds = submissions.rows.map((row) => String(row["id"]));
  const credits = await loadWorkCreditsByWorkIds(client, workIds);

  type VolumeBucket = { header: EventVolumeSectionDto; entries: WorkIndexListEntryDto[] };
  const sectionsByKey = new Map<string, VolumeBucket>();
  const keywords = new Set<string>();

  const blindByWork = new Map<string, boolean>();
  for (const row of submissions.rows) {
    const workId = String(row["id"]);
    const sourceEventId = String(row["source_event_id"] ?? eventRow.id);
    const sourceBlind = blindByEvent.get(sourceEventId) ?? isBlindEvent(eventRow, nowIso);
    const hiddenCredit = (credits.get(workId) ?? []).some(({ credit }) => credit.is_revealed !== 1);
    blindByWork.set(workId, sourceBlind || hiddenCredit);
  }
  const anyBlind = [...blindByWork.values()].some(Boolean);
  const rows = anyBlind
    ? submissions.rows
        .map((row) => ({
          row,
          key: blindOrderKey(String(row["source_event_id"] ?? eventRow.id), String(row["id"])),
        }))
        .sort(
          (a, b) =>
            Number(a.row["track_order"]) - Number(b.row["track_order"]) ||
            String(a.row["track_slug"]).localeCompare(String(b.row["track_slug"])) ||
            a.key.localeCompare(b.key),
        )
        .map(({ row }) => row)
    : submissions.rows;
  for (const row of rows) {
    const work = row as unknown as WorkRow;
    const trackSlug = String(row["track_slug"]);
    const sourceEventId = String(row["source_event_id"] ?? eventRow.id);
    const sourceEvent = sourceEvents.get(sourceEventId) ?? eventRow;
    const rowBlind = blindByWork.get(work.id) ?? false;
    // A guest D22 placeholder must not depend on the private byline being available.
    const bylines =
      work.visibility === "members_only" && audience === "guest"
        ? { kind: "signed" as const, authors: [] }
        : toPublicWorkBylinesDto(
            work.visibility === "members_only" ? { ...work, visibility: "published" } : work,
            credits.get(work.id) ?? [],
          );
    if (bylines === null) continue;
    const key = trackSlug;
    let bucket = sectionsByKey.get(key);
    if (bucket === undefined) {
      bucket = {
        header: {
          sectionKey: key,
          roundCode: null,
          title: String(row["track_name"]),
          trackVariant: row["track_variant"] as TrackVariant,
          entries: [],
        },
        entries: [],
      };
      sectionsByKey.set(key, bucket);
    }
    const entry = toWorkIndexListEntryDto({
      indexLabel: String(bucket.entries.length + 1),
      work,
      bylines,
      trackVariant: row["track_variant"] as TrackVariant,
      trackName: String(row["track_name"]),
      publishedDateLabel:
        rowBlind || work.initial_published_at === null
          ? null
          : work.initial_published_at.slice(0, 7),
      eventBadge: {
        slug: eventRow.slug,
        title: eventRow.title,
        editionNumber: eventRow.edition_number,
        roundCode: null,
      },
      reviewsHref: null,
      audience,
    });
    if (entry === null) continue;
    if (row["advancement_status"] === "withdrawn") {
      bucket.entries.push(
        "slug" in entry
          ? {
              ...entry,
              withdrawn: true,
              reviewsHref: `/reviews/${eventRow.slug}?track=${encodeURIComponent(trackSlug)}`,
            }
          : entry,
      );
      continue;
    }
    bucket.entries.push(entry);
    if (work.visibility === "members_only" && audience === "guest") continue;
    const selected = row["selected_keywords_json"];
    const sourceVisibility = readEventVisibility(sourceEvent.capabilities_config_json);
    if (!rowBlind && sourceVisibility.allowOfflineKeywordsDisplay && typeof selected === "string") {
      try {
        const parsed = JSON.parse(selected) as unknown;
        if (Array.isArray(parsed)) {
          for (const keyword of parsed) {
            if (typeof keyword === "string" && keyword.trim().length > 0) keywords.add(keyword);
          }
        }
      } catch {
        // A malformed legacy keyword list never blocks the volume.
      }
    }
  }

  const sections: EventVolumeSectionDto[] = [...sectionsByKey.values()].map(
    ({ header, entries }) => ({ ...header, entries }),
  );
  const eventCounts = await loadEventCountsById(client);
  const reviewCount = eventIds.reduce(
    (total, eventId) => total + (eventCounts.get(eventId)?.reviewCount ?? 0),
    0,
  );
  return {
    event: toEventDto(eventRow),
    wheelItems: await getCycleWheelItems(client),
    keywords: [...keywords],
    sections,
    reviewsHref:
      eventRow.status !== "archived" ||
      reviewCount > 0 ||
      eventIds.some((id) => eventCounts.get(id)?.hasHistory)
        ? `/reviews/${eventRow.slug}`
        : null,
    reviewCount,
    anthologyWorkSlugs: [],
  };
}
