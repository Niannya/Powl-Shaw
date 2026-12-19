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

/** Named rounds stay in the current edition, including completed ones, until the last round closes. */
export function activeEditions(
  rows: readonly Pick<EventRow, "category" | "status" | "edition_number">[],
) {
  return new Set(
    rows.flatMap((row) =>
      row.category === "powlshaw_main" && row.edition_number !== null && row.status !== "archived"
        ? [row.edition_number]
        : [],
    ),
  );
}
export async function currentNamedRound(
  client: LibsqlClient,
  row: Pick<EventRow, "category" | "edition_number" | "status" | "round_code"> & {
    readonly id?: string;
    readonly parent_event_id?: string | null;
  },
) {
  if (!row.round_code) return false;
  if (row.category === "powlshaw_main" && row.edition_number !== null) {
    if (row.status !== "archived") return true;
    const peer = await client.execute({
      sql: "SELECT 1 FROM events WHERE category='powlshaw_main' AND edition_number=? AND status<>'archived' AND taken_down_at IS NULL LIMIT 1",
      args: [row.edition_number],
    });
    return peer.rows.length > 0;
  }
  if (row.category === "special_event" && row.id) {
    const rootId = row.parent_event_id ?? row.id;
    const series = await client.execute({
      sql: "SELECT status FROM events WHERE (id = ? OR parent_event_id = ?) AND taken_down_at IS NULL",
      args: [rootId, rootId],
    });
    if (series.rows.length <= 1) return row.status !== "archived";
    return series.rows.some((r) => String(r["status"]) !== "archived");
  }
  return false;
}

function formatRoundDisplayTitle(title: string, roundCode: string | null): string {
  if (!roundCode) return title;
  const trimmed = roundCode.trim();
  if (!trimmed || title.includes(trimmed)) return title;
  return `${title}·${trimmed}`;
}

export async function getEventDto(
  client: LibsqlClient,
  slug: string,
): Promise<(EventDto & { editionActive?: boolean }) | null> {
  const row = await loadEventRowBySlug(client, slug);
  if (!row) return null;
  return (await currentNamedRound(client, row))
    ? {
        ...toEventDto(row),
        editionActive: true,
        title: formatRoundDisplayTitle(row.title, row.round_code),
      }
    : toEventDto(row);
}

export interface EventCounts {
  readonly workCount: number;
  readonly reviewCount: number;
  readonly hasHistory?: boolean;
}

// Keep the same eligible works for individual events and merged editions.
const VISIBLE_WORKS_SQL = `
  SELECT es.event_id, es.work_id, s.edition_number
    FROM event_submissions es
    JOIN scope s ON s.id = es.event_id
    JOIN works w ON w.id = es.work_id
   WHERE es.advancement_status <> 'withdrawn'
     AND w.visibility IN ('published', 'members_only')
     AND (s.is_protected = 0 OR w.visibility = 'published')`;

function eventScopeSql(eventIds?: readonly string[]): string {
  return `SELECT id, edition_number, blind_release_mode = 'at_deadline' OR CASE
            WHEN json_valid(capabilities_config_json) THEN COALESCE(
              json_extract(capabilities_config_json, '$.visibilityMode') = 'stage_anonymous', 0
            ) ELSE 0 END AS is_protected
          FROM events WHERE taken_down_at IS NULL
          ${eventIds ? "AND id IN (" + eventIds.map(() => "?").join(", ") + ")" : ""}`;
}

export async function loadEventCountsById(
  client: LibsqlClient,
  eventIds?: readonly string[],
): Promise<ReadonlyMap<string, EventCounts>> {
  if (eventIds?.length === 0) return new Map();
  const counts = await client.execute({
    sql: `WITH scope AS (${eventScopeSql(eventIds)}),
          visible_works AS (${VISIBLE_WORKS_SQL}),
          work_counts AS (
            SELECT event_id, COUNT(*) AS works FROM visible_works GROUP BY event_id
          ), review_counts AS (
            SELECT r.event_id, COUNT(*) FILTER (WHERE es.advancement_status IS NOT 'withdrawn') AS reviews,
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
          SELECT s.id, w.works, r.reviews, r.history FROM scope s
            LEFT JOIN work_counts w ON w.event_id = s.id
            LEFT JOIN review_counts r ON r.event_id = s.id`,
    args: eventIds ? [...eventIds] : [],
  });
  return new Map(
    counts.rows.map((row) => [
      String(row["id"]),
      {
        workCount: Number(row["works"] ?? 0),
        reviewCount: Number(row["reviews"] ?? 0),
        ...(Number(row?.["history"] ?? 0) > 0 ? { hasHistory: true } : {}),
      },
    ]),
  );
}

/** Reviews belong to a single event. Only works need deduplication across rounds. */
export async function loadEditionWorkCounts(
  client: LibsqlClient,
  eventIds: readonly string[],
): Promise<ReadonlyMap<number, number>> {
  if (eventIds.length === 0) return new Map();
  const result = await client.execute({
    sql: `WITH scope AS (${eventScopeSql(eventIds)}),
          visible_works AS (${VISIBLE_WORKS_SQL})
          SELECT edition_number, COUNT(DISTINCT work_id) AS works
            FROM visible_works GROUP BY edition_number`,
    args: [...eventIds],
  });
  return new Map(result.rows.map((row) => [Number(row["edition_number"]), Number(row["works"])]));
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
  event: Pick<EventRow, "id" | "slug" | "category" | "status" | "edition_number"> & {
    readonly parent_event_id?: string | null;
  },
): Promise<string[]> {
  // A friendship page is a standalone legacy surface: old bookmarks and links
  // keep their own event. A main round (or a child round) still aggregates the
  // whole closed volume, friendship included.
  if (isFriendshipEvent(event)) return [event.id];

  // Multi-round special event series (e.g. PawlkMon Go rounds linked by `parent_event_id`):
  // once every round in the series is archived, merge all rounds into one archived volume.
  if (event.category === "special_event") {
    if (event.status !== "archived") return [event.id];
    const rootId = event.parent_event_id ?? event.id;
    const series = await client.execute({
      sql: `SELECT id, status FROM events
             WHERE (id = ? OR parent_event_id = ?)
               AND category = 'special_event'
               AND taken_down_at IS NULL
             ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END, sort_order ASC, created_at ASC, id ASC`,
      args: [rootId, rootId, rootId],
    });
    if (series.rows.length <= 1) return [event.id];
    if (series.rows.some((row) => String(row["status"]) !== "archived")) return [event.id];
    return series.rows.map((row) => String(row["id"]));
  }

  if (!isEditionCompanionEvent(event)) return [event.id];
  const result = await client.execute({
    sql: `SELECT id, slug, category, status, edition_number,round_code
            FROM events WHERE edition_number = ? AND taken_down_at IS NULL
           ORDER BY sort_order ASC, id ASC`,
    args: [event.edition_number],
  });
  if (
    result.rows.some(
      (row) =>
        row["category"] === "powlshaw_main" && row["status"] !== "archived" && row["round_code"],
    )
  )
    return [event.id];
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
  const currentRound = await currentNamedRound(client, eventRow);
  const eventIds = currentRound ? [eventRow.id] : await loadEditionEventIds(client, eventRow);
  const eventIdSql = eventIds.map(() => "?").join(", ");

  const isSingleEvent = eventIds.length === 1 && eventIds[0] === eventRow.id;
  const [sourceEventResult, submissions, eventCounts, wheelItems] = await Promise.all([
    isSingleEvent
      ? Promise.resolve(null)
      : client.execute({
          sql: `SELECT * FROM events WHERE id IN (${eventIdSql})`,
          args: eventIds,
        }),
    client.execute({
      sql: `WITH dedup AS (
              SELECT w.id, w.slug, w.title, w.subtitle_hook, w.motif_tag,
                     w.word_count, w.visibility, w.initial_published_at, w.created_at,
                     es.advancement_status, es.manual_result_label, es.selected_keywords_json, es.event_id AS source_event_id,
                     src.sort_order AS round_order, src.created_at AS round_created_at,
                     et.sort_order AS track_order,
                     et.slug AS track_slug, et.name AS track_name,
                     et.track_variant AS track_variant,
                     ROW_NUMBER() OVER (
                       PARTITION BY COALESCE(NULLIF(trim(src.round_code), ''), src.id), w.id, et.slug
                       ORDER BY es.advancement_status='withdrawn',et.sort_order ASC, et.slug ASC, es.sort_order ASC
                     ) AS dedup_rank
                FROM event_submissions es
                JOIN works w ON w.id = es.work_id
                JOIN events src ON src.id=es.event_id
                JOIN event_tracks et ON et.id = es.track_id
               WHERE es.event_id IN (${eventIdSql})
                 AND w.visibility IN ('published', 'members_only')
                 AND (? IS NULL OR et.slug = ?)
            )
            SELECT * FROM dedup
             WHERE dedup_rank = 1
             ORDER BY round_order ASC, round_created_at ASC, track_order ASC, track_slug ASC, initial_published_at ASC, id ASC`,
      args: [...eventIds, options.trackSlug ?? null, options.trackSlug ?? null],
    }),
    loadEventCountsById(client, eventIds),
    getCycleWheelItems(client),
  ]);
  const sourceEvents = new Map<string, EventRow>();
  if (sourceEventResult !== null) {
    for (const row of sourceEventResult.rows) {
      sourceEvents.set(String(row["id"]), row as unknown as EventRow);
    }
  }
  sourceEvents.set(eventRow.id, eventRow);
  const blindByEvent = new Map<string, boolean>();
  for (const [eventId, sourceEvent] of sourceEvents) {
    blindByEvent.set(eventId, isBlindEvent(sourceEvent, nowIso));
  }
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
            Number(a.row["round_order"] ?? 0) - Number(b.row["round_order"] ?? 0) ||
            String(a.row["round_created_at"] ?? "").localeCompare(
              String(b.row["round_created_at"] ?? ""),
            ) ||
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
    const round =
      eventIds.length > 1
        ? sourceEvent.round_code?.trim() ||
          (eventRow.category === "special_event" ? sourceEvent.title : null)
        : null;
    const key = round ? trackSlug + ":" + round : trackSlug;
    let bucket = sectionsByKey.get(key);
    if (bucket === undefined) {
      bucket = {
        header: {
          sectionKey: key,
          roundCode: round,
          title: (round ? round + "·" : "") + String(row["track_name"]),
          trackVariant: row["track_variant"] as TrackVariant,
          entries: [],
        },
        entries: [],
      };
      sectionsByKey.set(key, bucket);
    }
    const rawAdvancement = String(row["advancement_status"] ?? "none");
    const advancementStatus =
      rawAdvancement === "passed" ||
      rawAdvancement === "finalist" ||
      rawAdvancement === "loss_once" ||
      rawAdvancement === "eliminated"
        ? rawAdvancement
        : "none";
    const manualResultLabel =
      typeof row["manual_result_label"] === "string" && row["manual_result_label"].trim().length > 0
        ? row["manual_result_label"].trim()
        : null;
    const entry = toWorkIndexListEntryDto({
      indexLabel: String(bucket.entries.length + 1),
      work,
      bylines,
      trackVariant: row["track_variant"] as TrackVariant,
      trackName: String(row["track_name"]),
      advancementStatus: rowBlind ? "none" : advancementStatus,
      manualResultLabel: rowBlind ? null : manualResultLabel,
      isFinalist: !rowBlind && advancementStatus === "finalist",
      publishedDateLabel:
        rowBlind || work.initial_published_at === null
          ? null
          : work.initial_published_at.slice(0, 7),
      eventBadge: {
        slug: sourceEvent.slug,
        title: sourceEvent.title,
        editionNumber: eventRow.edition_number,
        roundCode: sourceEvent.round_code,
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
  const reviewCount = eventIds.reduce(
    (total, eventId) => total + (eventCounts.get(eventId)?.reviewCount ?? 0),
    0,
  );
  return {
    event: currentRound
      ? {
          ...toEventDto(eventRow),
          title: formatRoundDisplayTitle(eventRow.title, eventRow.round_code),
        }
      : toEventDto(eventRow),
    wheelItems,
    keywords: [...keywords],
    sections,
    reviewsHref:
      eventRow.status !== "archived" ||
      eventRow.review_open === 1 ||
      reviewCount > 0 ||
      eventIds.some((id) => eventCounts.get(id)?.hasHistory)
        ? `/reviews/${eventRow.slug}`
        : null,
    reviewCount,
    anthologyWorkSlugs: [],
  };
}
