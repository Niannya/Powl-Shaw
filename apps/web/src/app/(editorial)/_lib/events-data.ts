import "server-only";

import { cacheLife, cacheTag } from "next/cache";
import { connection } from "next/server";
import {
  CACHE_TAGS,
  EVENT_ACTIVITY_META,
  type EventCategory,
  type EventRow,
  type EventVolumeViewDto,
} from "@powlshaw/contracts";
import type { CycleWheelItem } from "@/components/primitives/CycleWheel";
import { getOptionalServerActor } from "@/app/(editorial)/desk/_data";
import { listEventAskboxPublicItems, type AskboxPublicItem } from "@/server/askbox/queries";
import { getDatabase } from "@/server/db";
import { getEventVolumeView, selectEditionEntry } from "@/server/events/queries";

export interface EventCatalogEntry {
  readonly id: string;
  readonly parentEventId: string | null;
  readonly slug: string;
  readonly title: string;
  readonly category: EventCategory;
  readonly editionNumber: number | null;
  readonly roundCode: string | null;
  readonly status: EventRow["status"];
  readonly coverNumeral: string | null;
  readonly createdAt: string;
  readonly sortOrder: number;
  readonly workCount: number;
}

export type EventPublicAskboxEntry = AskboxPublicItem;

export interface EventVolumePageBundle {
  readonly volume: EventVolumeViewDto;
  readonly editionActive?: boolean;
  readonly wheelItems: readonly CycleWheelItem[];
  readonly activeWheelId: string;
  readonly anthologySlugs: readonly string[];
  readonly askboxItems: readonly EventPublicAskboxEntry[];
  readonly isBlindImmediate: boolean;
}

const SEASON_GLYPHS = [
  [/友谊|friendship/iu, "友"],
  [/人月|human[-\s]+moon/iu, "月"],
  [/舒适圈|破壁|comfort[-\s]+zone/iu, "破"],
  [/实验室|writing[-\s]+lab/iu, "实"],
  [/虚构|fiction/iu, "虚"],
  [/冬|winter/iu, "冬"],
  [/夏|summer/iu, "夏"],
  [/秋|autumn|fall/iu, "秋"],
  [/春|spring/iu, "春"],
] as const;

function activityYear(row: EventCatalogEntry): number {
  const meta = EVENT_ACTIVITY_META[row.slug];
  if (meta !== undefined) return meta.year;
  const match = /(20\d{2})/u.exec(`${row.title} ${row.slug}`);
  return Number.parseInt(match?.[1] ?? row.createdAt.slice(0, 4), 10) || 0;
}

function extractSeasonGlyph(row: EventCatalogEntry): string {
  if (row.coverNumeral?.trim()) return row.coverNumeral.trim();
  const meta = EVENT_ACTIVITY_META[row.slug];
  if (meta !== undefined) return meta.season;

  const theme = `${row.title} ${row.slug}`;
  const matched = SEASON_GLYPHS.find(([pattern]) => pattern.test(theme));
  if (matched) return matched[1];

  const title = row.title
    .trim()
    .replace(/^(?:(?:第[0-9一二三四五六七八九十百]+届破晓|20\d{2}年?)[·\s]*)+/u, "");
  return /(?!第)\p{L}/u.exec(title)?.[0] ?? "活";
}

/**
 * Standalone current events need a real season glyph: when the title has no
 * season marker, fall back to the creation month rather than taking an
 * arbitrary first character from the title.
 */
function currentSeasonGlyph(row: EventCatalogEntry): string {
  const glyph = row.coverNumeral?.trim();
  if (glyph) return glyph;
  const meta = EVENT_ACTIVITY_META[row.slug];
  if (meta !== undefined) return meta.season;

  const theme = `${row.title} ${row.slug}`;
  const matched = SEASON_GLYPHS.find(([pattern]) => pattern.test(theme));
  if (matched) return matched[1];

  const month = Number.parseInt(row.createdAt.slice(5, 7), 10);
  if (!Number.isFinite(month)) return "活";
  if (month >= 3 && month <= 5) return "春";
  if (month >= 6 && month <= 8) return "夏";
  if (month >= 9 && month <= 11) return "秋";
  return "冬";
}

function extractTwoDigitYear(row: EventCatalogEntry): string | undefined {
  const meta = EVENT_ACTIVITY_META[row.slug];
  if (meta !== undefined) return String(meta.year).slice(2);

  // Migrated legacy rows share an import timestamp, not a historical event date.
  if (/^legacy-\d+(?:-|$)/.test(row.slug)) return undefined;
  const fromSlug = /(20\d{2})/.exec(row.slug);
  if (fromSlug?.[1]) return fromSlug[1].slice(2);
  const fromTitle = /(20\d{2})/.exec(row.title);
  if (fromTitle?.[1]) return fromTitle[1].slice(2);
  // A standalone event may carry no year in its slug or title; its creation
  // stamp is then the only real date on record (migrated legacy rows were
  // excluded above because their stamp is the import date).
  const fromCreatedAt = /^(20\d{2})/.exec(row.createdAt);
  if (fromCreatedAt?.[1]) return fromCreatedAt[1].slice(2);
  return undefined;
}

/** Current-period controls select the same event by shareable query string. */
function currentPeriodHref(category: EventCategory, slug: string): string {
  const path = category === "powlshaw_main" ? "/powlshaw/current" : "/events/current";
  return `${path}?${new URLSearchParams({ e: slug })}`;
}

// D82. A round or season may have multiple open slots. Keep the large
// numeral/glyph intact and distinguish only coinciding labels in superscript.
function labelCurrentSlots(items: CycleWheelItem[], rows: readonly EventCatalogEntry[]) {
  const rounds = new Map(rows.map((row) => [row.slug, row.roundCode?.trim()]));
  const counts = new Map<string, number>();
  const key = (item: CycleWheelItem) => JSON.stringify([item.label, item.sup]);
  for (const item of items) counts.set(key(item), (counts.get(key(item)) ?? 0) + 1);
  const sequence = new Map<string, number>();
  const used = new Set<string>();
  return items.map((item) => {
    const group = key(item);
    if (counts.get(group) === 1) return item;
    const index = (sequence.get(group) ?? 0) + 1;
    sequence.set(group, index);
    const round = rounds.get(item.id);
    const suffix =
      round && /^[a-z][a-z0-9]{0,3}$/iu.test(round) && !used.has(group + round)
        ? round
        : String(index);
    used.add(group + suffix);
    return { ...item, sup: item.sup ? `${item.sup}·${suffix}` : suffix };
  });
}

interface WheelItemOptions {
  readonly scope?: "archive" | "current";
}

function buildCategoryWheelItems(
  rows: readonly EventCatalogEntry[],
  category: EventCategory,
  options: WheelItemOptions = {},
): CycleWheelItem[] {
  const scope = options.scope ?? "archive";

  if (category === "powlshaw_main") {
    const eligible = rows;
    if (scope === "current") {
      // The current period is one slot per live event, keyed by its own slug:
      // two rounds of the same edition must stay independently addressable.
      // Only the archive below aggregates rows into an edition.
      const numbered = eligible
        .filter((row) => row.editionNumber !== null)
        .sort(
          (a, b) =>
            b.editionNumber! - a.editionNumber! ||
            a.sortOrder - b.sortOrder ||
            a.createdAt.localeCompare(b.createdAt) ||
            a.slug.localeCompare(b.slug),
        );
      const singles = eligible
        .filter((row) => row.editionNumber === null)
        .sort(
          (a, b) =>
            b.createdAt.localeCompare(a.createdAt) ||
            b.sortOrder - a.sortOrder ||
            a.slug.localeCompare(b.slug),
        );
      return [...numbered, ...singles].map((row) => {
        const sup = row.editionNumber === null ? extractTwoDigitYear(row) : undefined;
        return {
          id: row.slug,
          label:
            row.editionNumber === null
              ? currentSeasonGlyph(row)
              : row.roundCode?.trim() || String(row.editionNumber).padStart(2, "0"),
          ...(sup === undefined ? {} : { sup }),
          ...(row.editionNumber === null ? {} : { editionNumber: row.editionNumber }),
          title: row.title,
          href: currentPeriodHref(category, row.slug),
          ariaLabel:
            row.editionNumber === null
              ? row.title
              : `${row.title}（第 ${row.editionNumber} 届${row.roundCode === null ? "" : ` · ${row.roundCode}`}）`,
        };
      });
    }
    // Archive: one wheel item per edition, newest first (10 -> 01). The
    // canonical `legacy-<n>` row wins; otherwise use the same-edition activity
    // with the most distinct works, never a zero-work sub-activity.
    const editions = [
      ...new Set(
        eligible
          .map((row) => row.editionNumber)
          .filter((edition): edition is number => edition !== null),
      ),
    ].sort((a, b) => b - a);
    const numbered = editions.flatMap((editionNum) => {
      const row = selectEditionEntry(rows, editionNum);
      if (row === undefined) return [];
      const padded = String(editionNum).padStart(2, "0");
      return [
        {
          id: row.slug,
          label: padded,
          editionNumber: editionNum,
          href: `/powlshaw/${editionNum}`,
          ariaLabel: `${row.title}（第 ${editionNum} 届）`,
        },
      ];
    });
    const singles = rows
      .filter((row) => row.editionNumber === null)
      .map((row) => ({
        id: row.slug,
        label: row.coverNumeral ?? extractSeasonGlyph(row),
        href: eventDetailHref(row),
        ariaLabel: row.title,
        title: row.title,
      }));
    return [...numbered, ...singles];
  }

  const eligible = rows;
  const sorted =
    scope === "current"
      ? [...eligible].sort(
          (a, b) =>
            b.createdAt.localeCompare(a.createdAt) ||
            b.sortOrder - a.sortOrder ||
            a.slug.localeCompare(b.slug),
        )
      : [...eligible].sort(
          (a, b) =>
            activityYear(b) - activityYear(a) ||
            b.createdAt.localeCompare(a.createdAt) ||
            b.sortOrder - a.sortOrder,
        );
  return sorted.map((row) => {
    const glyph = scope === "current" ? currentSeasonGlyph(row) : extractSeasonGlyph(row);
    const sup = extractTwoDigitYear(row);
    return {
      id: row.slug,
      label: glyph,
      ...(sup === undefined ? {} : { sup }),
      title: row.title,
      ...(row.editionNumber === null ? {} : { editionNumber: row.editionNumber }),
      href:
        scope === "current"
          ? currentPeriodHref(category, row.slug)
          : `/events/${encodeURIComponent(row.slug)}`,
      ariaLabel: `${row.title}（${sup === undefined ? glyph : `${glyph} 20${sup}`}）`,
    };
  });
}

async function listEventsByCategoryCached(
  category: EventCategory,
): Promise<readonly EventCatalogEntry[]> {
  "use cache";
  cacheLife("hours");
  cacheTag(CACHE_TAGS.eventsIndex());
  const handle = await getDatabase();
  const res = await handle.client.execute({
    sql: `SELECT id, parent_event_id, slug, title, category, edition_number, round_code, status,
                 cover_numeral, created_at, sort_order,
                 (SELECT COUNT(DISTINCT es.work_id) FROM event_submissions es
                   JOIN works w ON w.id = es.work_id
                   WHERE es.event_id = events.id
                     AND es.advancement_status <> 'withdrawn'
                     AND w.visibility IN ('published', 'members_only')) AS work_count
            FROM events
           WHERE category = ? AND taken_down_at IS NULL
           ORDER BY edition_number DESC, sort_order DESC, created_at DESC`,
    args: [category],
  });
  return res.rows.map((row) => ({
    id: String(row["id"] ?? ""),
    parentEventId: typeof row["parent_event_id"] === "string" ? row["parent_event_id"] : null,
    slug: String(row["slug"] ?? ""),
    title: String(row["title"] ?? ""),
    category: row["category"] === "powlshaw_main" ? "powlshaw_main" : "special_event",
    editionNumber:
      row["edition_number"] === null || row["edition_number"] === undefined
        ? null
        : Number(row["edition_number"]),
    roundCode: typeof row["round_code"] === "string" ? row["round_code"] : null,
    status: String(row["status"] ?? "archived") as EventRow["status"],
    coverNumeral: typeof row["cover_numeral"] === "string" ? row["cover_numeral"] : null,
    createdAt: String(row["created_at"] ?? ""),
    sortOrder: Number(row["sort_order"] ?? 0),
    workCount: Number(row["work_count"] ?? 0),
  }));
}

/** Resolve a main-edition target through the same selector used by the wheel. */
export async function loadMainEditionEntry(
  editionNumber: number,
): Promise<EventCatalogEntry | null> {
  await connection();
  const catalog = await listEventsByCategoryCached("powlshaw_main");
  return selectEditionEntry(catalog, editionNumber) ?? null;
}

async function loadPublicEventVolumeCached(eventSlug: string): Promise<{
  readonly volume: EventVolumeViewDto | null;
  readonly isBlindImmediate: boolean;
}> {
  "use cache";
  cacheLife("hours");
  try {
    cacheTag(CACHE_TAGS.event(eventSlug), CACHE_TAGS.eventsIndex(), CACHE_TAGS.publicProfiles());
  } catch {
    cacheTag(CACHE_TAGS.eventsIndex());
  }
  const { client } = await getDatabase();
  return loadEventVolume(client, eventSlug, "guest");
}

async function loadEventVolume(
  client: Awaited<ReturnType<typeof getDatabase>>["client"],
  eventSlug: string,
  audience: "guest" | "member",
) {
  const [volume, isBlindImmediate] = await Promise.all([
    getEventVolumeView(client, { eventSlug, audience }),
    checkBlindImmediate(client, eventSlug),
  ]);
  return { volume, isBlindImmediate };
}

async function checkBlindImmediate(
  client: Awaited<ReturnType<typeof getDatabase>>["client"],
  eventSlug: string,
): Promise<boolean> {
  const res = await client.execute({
    sql: "SELECT blind_release_mode, capabilities_config_json, status FROM events WHERE slug = ? AND taken_down_at IS NULL LIMIT 1",
    args: [eventSlug],
  });
  const row = res.rows[0];
  if (!row) return false;
  const status = String(row["status"] ?? "");
  if (status === "talk" || status === "archived") return false;
  if (String(row["blind_release_mode"] ?? "") !== "immediate") return false;
  try {
    const parsed = JSON.parse(String(row["capabilities_config_json"] ?? "{}")) as {
      visibilityMode?: string;
    };
    return parsed.visibilityMode === "stage_anonymous";
  } catch {
    return false;
  }
}

export async function loadEventPublicAskbox(
  client: Awaited<ReturnType<typeof getDatabase>>["client"],
  eventSlug: string,
  audience: "guest" | "member",
): Promise<readonly EventPublicAskboxEntry[]> {
  return listEventAskboxPublicItems(client, eventSlug, audience);
}

/** Archived friendship runs are folded into the main edition wheel. */
const LEGACY_FRIENDSHIP_SLUG = /^legacy-[2-7]-friendship$/;

function isFoldableArchivedFriendship(row: EventCatalogEntry): boolean {
  return (
    row.category === "special_event" &&
    row.status === "archived" &&
    LEGACY_FRIENDSHIP_SLUG.test(row.slug)
  );
}

function currentEntries(catalog: readonly EventCatalogEntry[]) {
  const activeEditionsSet = new Set(
    catalog.flatMap((row) =>
      row.category === "powlshaw_main" && row.status !== "archived" && row.editionNumber !== null
        ? [row.editionNumber]
        : [],
    ),
  );
  // Keep every round of a special-event series in current until all rounds are archived.
  const activeSpecialRoots = new Set<string>();
  for (const row of catalog) {
    if (row.category === "special_event" && row.status !== "archived") {
      activeSpecialRoots.add(row.parentEventId ?? row.id);
    }
  }
  return catalog.filter(
    (row) =>
      row.status !== "archived" ||
      (row.category === "powlshaw_main" &&
        row.editionNumber !== null &&
        activeEditionsSet.has(row.editionNumber)) ||
      (row.category === "special_event" && activeSpecialRoots.has(row.parentEventId ?? row.id)),
  );
}

function archivedIndexRows(catalog: readonly EventCatalogEntry[]): readonly EventCatalogEntry[] {
  const active = new Set(currentEntries(catalog));
  const archivedParentIds = new Set(
    catalog
      .filter(
        (row) => row.category === "special_event" && !active.has(row) && row.parentEventId === null,
      )
      .map((row) => row.id),
  );
  return catalog.filter(
    (row) =>
      !active.has(row) &&
      !isFoldableArchivedFriendship(row) &&
      !(
        row.category === "special_event" &&
        row.parentEventId !== null &&
        archivedParentIds.has(row.parentEventId)
      ),
  );
}

function archiveRootHref(category: EventCategory): string {
  return category === "powlshaw_main" ? "/powlshaw" : "/events";
}

function eventDetailHref(row: EventCatalogEntry): string {
  return row.category === "powlshaw_main"
    ? `/powlshaw/${row.editionNumber ?? encodeURIComponent(row.slug)}`
    : `/events/${encodeURIComponent(row.slug)}`;
}

async function assembleVolumePageBundle(options: {
  readonly category: EventCategory;
  readonly targetEntry: EventCatalogEntry;
  readonly wheelItems: readonly CycleWheelItem[];
  readonly activeWheelId: string;
}): Promise<EventVolumePageBundle | null> {
  const [actor, handle] = await Promise.all([getOptionalServerActor(), getDatabase()]);
  const eventSlug = options.targetEntry.slug;
  // Either party can withdraw an answer. Do not include it in the cached event volume.
  const [{ volume, isBlindImmediate }, askboxItems] = await Promise.all([
    actor
      ? loadEventVolume(handle.client, eventSlug, "member")
      : loadPublicEventVolumeCached(eventSlug),
    loadEventPublicAskbox(handle.client, eventSlug, actor ? "member" : "guest"),
  ]);
  if (!volume) return null;

  const anthologySlugs: string[] = [];
  const enrichedSections = volume.sections.map((section) => {
    // The public single-event projection keys a section as `trackSlug:roundCode`.
    // Remove only that documented suffix to keep the original track slug.
    const suffix = `:${section.roundCode ?? ""}`;
    const track = section.sectionKey.endsWith(suffix)
      ? section.sectionKey.slice(0, -suffix.length)
      : section.sectionKey;
    return {
      ...section,
      entries: section.entries.map((entry) => {
        if ("kind" in entry) return entry;
        if (!entry.withdrawn && !anthologySlugs.includes(entry.slug)) {
          anthologySlugs.push(entry.slug);
        }
        return {
          ...entry,
          reviewsHref:
            volume.reviewsHref !== null || entry.withdrawn
              ? `/reviews/${encodeURIComponent(entry.eventBadge?.slug ?? volume.event.slug)}?${new URLSearchParams({ track, work: entry.slug })}`
              : null,
        };
      }),
    };
  });

  return {
    volume: {
      ...volume,
      sections: enrichedSections,
      anthologyWorkSlugs: anthologySlugs,
    },
    wheelItems: options.wheelItems,
    activeWheelId: options.activeWheelId,
    anthologySlugs,
    askboxItems,
    isBlindImmediate,
  };
}

/**
 * Archive-only loader for `/events` and `/powlshaw`.
 * A live event is no longer the default; its old detail permalink is still
 * resolvable so the page can issue a temporary redirect to the current volume.
 */
export async function loadEventVolumePageBundle(options: {
  readonly category: EventCategory;
  /** Either an exact event slug or (for `powlshaw_main`) a numeric edition parameter like `"10"` or `"04"`. */
  readonly targetParam?: string | null;
}): Promise<EventVolumePageBundle | null> {
  await connection();
  const catalog = await listEventsByCategoryCached(options.category);
  if (catalog.length === 0) return null;

  const listed = archivedIndexRows(catalog);
  const wheelItems = buildCategoryWheelItems(listed, options.category);

  let targetEntry: EventCatalogEntry | undefined;
  const rawParam = options.targetParam?.trim() ?? "";
  if (rawParam.length === 0) {
    targetEntry = listed.find((row) => row.slug === wheelItems[0]?.id);
  } else if (options.category === "powlshaw_main" && /^\d+$/.test(rawParam)) {
    const edition = Number.parseInt(rawParam, 10);
    targetEntry =
      selectEditionEntry(listed, edition) ??
      currentEntries(catalog)
        .filter((row) => row.editionNumber === edition)
        .sort((a, b) => a.sortOrder - b.sortOrder)[0];
  } else {
    targetEntry = catalog.find((row) => row.slug === rawParam);
  }

  if (!targetEntry) return null;

  let activeWheelId = targetEntry.slug;
  if (options.category === "powlshaw_main" && targetEntry.editionNumber !== null) {
    activeWheelId =
      wheelItems.find((item) => item.editionNumber === targetEntry.editionNumber)?.id ??
      selectEditionEntry(listed, targetEntry.editionNumber)?.slug ??
      targetEntry.slug;
  } else if (options.category === "special_event" && targetEntry.parentEventId !== null) {
    const parentEntry = listed.find((row) => row.id === targetEntry.parentEventId);
    if (parentEntry) activeWheelId = parentEntry.slug;
  }

  const bundle = await assembleVolumePageBundle({
    category: options.category,
    targetEntry,
    wheelItems,
    activeWheelId,
  });
  return bundle
    ? { ...bundle, editionActive: currentEntries(catalog).includes(targetEntry) }
    : null;
}

export type CurrentPeriodSelection =
  | {
      readonly kind: "resolved";
      readonly entry: EventCatalogEntry;
      readonly activeItemId: string;
      readonly items: readonly CycleWheelItem[];
    }
  | { readonly kind: "redirect"; readonly href: string }
  | { readonly kind: "empty"; readonly items: readonly CycleWheelItem[] }
  | { readonly kind: "missing" };

export function selectCurrentPeriodTarget(options: {
  readonly category: EventCategory;
  readonly catalog: readonly EventCatalogEntry[];
  readonly targetParam?: string | null | undefined;
}): CurrentPeriodSelection {
  const currentRows = currentEntries(options.catalog).filter(
    (row) => row.category === options.category,
  );
  const items = labelCurrentSlots(
    buildCategoryWheelItems(currentRows, options.category, { scope: "current" }),
    currentRows,
  );
  const target = options.targetParam?.trim() || items[0]?.id;
  if (!target) return { kind: "empty", items };
  const entry = options.catalog.find((row) => row.slug === target);
  if (!entry) return { kind: "missing" };
  if (!currentEntries(options.catalog).includes(entry))
    return { kind: "redirect", href: eventDetailHref(entry) };
  if (entry.category !== options.category)
    return { kind: "redirect", href: currentPeriodHref(entry.category, entry.slug) };
  return { kind: "resolved", items, entry, activeItemId: entry.slug };
}

export interface EventNavigation {
  readonly main: string;
  readonly special: string;
}

export interface CurrentReadingNavItem {
  readonly slug: string;
  readonly title: string;
  readonly status: "active" | "recruiting";
}

export async function loadEventNavigation(): Promise<EventNavigation> {
  "use cache";
  cacheLife("hours");
  cacheTag(CACHE_TAGS.eventsIndex());
  const { client } = await getDatabase();
  const live = await client.execute(
    "SELECT DISTINCT category FROM events WHERE taken_down_at IS NULL AND status <> 'archived'",
  );
  const categories = new Set(live.rows.map((row) => row["category"]));
  return {
    main: categories.has("powlshaw_main") ? "/powlshaw/current" : "/powlshaw",
    special: categories.has("special_event") ? "/events/current" : "/events",
  };
}

/**
 * Lightweight cached list of current co-reading books (`active` & `recruiting`)
 * for the editorial topbar dropdown and `< 1024px` directory drawer.
 * Invalidated immediately via `CACHE_TAGS.readingIndex()` whenever reading books change.
 */
export async function loadCurrentReadingNavigation(): Promise<readonly CurrentReadingNavItem[]> {
  "use cache";
  cacheLife("minutes");
  cacheTag(CACHE_TAGS.readingIndex());
  const { client } = await getDatabase();
  const res = await client.execute(
    `SELECT slug, title, status
       FROM reading_books
      WHERE status IN ('active', 'recruiting')
        AND deleted_at IS NULL
      ORDER BY CASE status WHEN 'active' THEN 0 ELSE 1 END ASC,
               created_at DESC,
               id DESC`,
  );
  const items: CurrentReadingNavItem[] = [];
  for (const row of res.rows) {
    const slug = typeof row["slug"] === "string" ? row["slug"].trim() : "";
    const title = typeof row["title"] === "string" ? row["title"].trim() : "";
    const status = row["status"] === "active" ? "active" : row["status"] === "recruiting" ? "recruiting" : null;
    if (!slug || !title || !status) continue;
    items.push({ slug, title, status });
  }
  return items;
}

export type CurrentPeriodPageData =
  | { readonly kind: "volume"; readonly bundle: EventVolumePageBundle }
  | {
      readonly kind: "empty";
      readonly latestArchiveHref: string;
      readonly hasArchive: boolean;
    }
  | { readonly kind: "redirect"; readonly href: string }
  | { readonly kind: "missing" };

export async function loadCurrentPeriodPage(options: {
  readonly category: EventCategory;
  readonly targetParam?: string | null | undefined;
}): Promise<CurrentPeriodPageData> {
  await connection();
  const catalog = await listEventsByCategoryCached(options.category);
  const selection = selectCurrentPeriodTarget({
    category: options.category,
    catalog,
    targetParam: options.targetParam,
  });

  if (selection.kind === "empty") {
    const archiveItems = buildCategoryWheelItems(archivedIndexRows(catalog), options.category);
    return {
      kind: "empty",
      latestArchiveHref: archiveItems[0]?.href ?? archiveRootHref(options.category),
      hasArchive: archiveItems.length > 0,
    };
  }
  if (selection.kind !== "resolved") return selection;

  const bundle = await assembleVolumePageBundle({
    category: options.category,
    targetEntry: selection.entry,
    wheelItems: selection.items,
    activeWheelId: selection.activeItemId,
  });
  if (!bundle) return { kind: "missing" };
  return { kind: "volume", bundle };
}
