/**
 * `/search` directory filters (`09 §2.4`, `D48`, `D70`).
 *
 * Guest and member visitors see the same public set: only `published` works are
 * eligible, so `members_only`, `submitted_sealed` and drafts never leak into the
 * directory or its facets. Full-text `/search` lives in `server/queries/search.ts`;
 * this module exclusively powers the AO3-style include/exclude directory.
 */
import { cacheLife, cacheTag } from "next/cache";

import {
  SEARCH_SORT_KEYS,
  SEARCH_VIEW_MODES,
  isTrackVariant,
  toWorkIndexListEntryDto,
  type EventCategory,
  type PublicAuthorLinkDto,
  type SearchFilterQueryDto,
  type SearchPageViewDto,
  type SearchSortKey,
  type SearchViewMode,
  type TrackVariant,
  type WorkIndexItemDto,
  type WorkRow,
} from "@powlshaw/contracts";

import type { LibsqlClient } from "../../../../../packages/db/src/client";
import { escapeLikePattern } from "../../lib/server/search-literal.ts";
import { getDatabase } from "../db/index.ts";
import { buildSearchMatchExpression, selectSearchMatchStrategy } from "./search.ts";
import {
  isoDay,
  readNullableNumber,
  readNullableString,
  readString,
  safeBylines,
  toWorkRow,
} from "../works/adjacent.ts";
import type { SessionActor } from "../auth/session.ts";
import {
  ALL_WORK_CREDITS_REVEALED_SQL,
  loadWorkCreditsByWorkIds,
  type WorkCredit,
} from "../works/credits.ts";

type RowRecord = Record<string, unknown>;
type SearchParamsInput = URLSearchParams | Record<string, string | string[] | undefined>;

export const SEARCH_DIRECTORY_PAGE_SIZE = 50;
const DIRECTORY_WORK_COLUMNS =
  "w.id, w.slug, w.title, w.subtitle_hook, w.motif_tag, w.word_count, w.visibility, w.initial_published_at, w.created_at";
const QUERY_MAX_CHARS = 200;
const FILTER_VALUE_LIMIT = 50;
const EVENT_CATEGORIES: readonly EventCategory[] = ["powlshaw_main", "special_event"];

const placeholders = (count: number): string => Array.from({ length: count }, () => "?").join(",");

function rawValues(input: SearchParamsInput, key: string): string[] {
  if (input instanceof URLSearchParams) return input.getAll(key);
  const value = input[key];
  if (typeof value === "string") return [value];
  if (Array.isArray(value))
    return value.filter((entry): entry is string => typeof entry === "string");
  return [];
}

/** Repeated (`?a=1&a=2`) and comma-separated (`?a=1,2`) values are both accepted. */
function readList(input: SearchParamsInput, keys: readonly string[]): string[] {
  const values: string[] = [];
  for (const key of keys) {
    for (const raw of rawValues(input, key)) {
      for (const part of raw.split(",")) {
        const value = part.trim();
        if (value.length === 0 || values.includes(value)) continue;
        values.push(value);
        if (values.length >= FILTER_VALUE_LIMIT) return values;
      }
    }
  }
  return values;
}

function readIntegers(input: SearchParamsInput, keys: readonly string[]): number[] {
  const values: number[] = [];
  for (const key of keys) {
    for (const raw of rawValues(input, key)) {
      for (const part of raw.split(",")) {
        const parsed = Number.parseInt(part.trim(), 10);
        if (!Number.isSafeInteger(parsed) || parsed < 1) continue;
        if (!values.includes(parsed)) values.push(parsed);
      }
    }
  }
  return values.sort((left, right) => left - right);
}

function firstValue(input: SearchParamsInput, keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = rawValues(input, key)[0];
    if (typeof value === "string" && value.trim().length > 0) return value.trim();
  }
  return null;
}

function readNonNegativeInt(input: SearchParamsInput, key: string): number | null {
  const raw = firstValue(input, [key]);
  if (raw === null) return null;
  const parsed = Number.parseInt(raw, 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function isEventCategory(value: string): value is EventCategory {
  return (EVENT_CATEGORIES as readonly string[]).includes(value);
}

function isSortKey(value: string): value is SearchSortKey {
  return (SEARCH_SORT_KEYS as readonly string[]).includes(value);
}

function isViewMode(value: string): value is SearchViewMode {
  return (SEARCH_VIEW_MODES as readonly string[]).includes(value);
}

/** URL → typed DTO. Unknown keys, bad enum values and junk numbers are ignored. */
export function parseSearchFilter(searchParams: SearchParamsInput): SearchFilterQueryDto {
  const includeTracks = readList(searchParams, ["includeTrack", "includeTracks", "track"]).filter(
    isTrackVariant,
  );
  const excludeTracks = readList(searchParams, ["excludeTrack", "excludeTracks"]).filter(
    isTrackVariant,
  );
  const includeAuthorSlugs = readList(searchParams, ["includeAuthor", "includeAuthors", "author"]);
  const excludeAuthorSlugs = readList(searchParams, ["excludeAuthor", "excludeAuthors"]);
  const includeTags = readList(searchParams, ["includeTags", "includeTag", "tag"]);
  const excludeTags = readList(searchParams, ["excludeTags", "excludeTag"]);
  const includeMotifTags = readList(searchParams, ["includeMotifTags", "includeMotifTag"]);
  const excludeMotifTags = readList(searchParams, ["excludeMotifTags", "excludeMotifTag"]);
  const editions = readIntegers(searchParams, ["edition", "editions", "editionNumber"]);
  const eventCategories = readList(searchParams, ["eventCategory", "eventCategories"]).filter(
    isEventCategory,
  );
  const sortRaw = firstValue(searchParams, ["sort"]);
  const viewRaw = firstValue(searchParams, ["view"]);
  const pageRaw = firstValue(searchParams, ["page"]);
  const page = pageRaw === null ? 1 : Math.max(1, Number.parseInt(pageRaw, 10) || 1);
  const query = (firstValue(searchParams, ["q", "query"]) ?? "").slice(0, QUERY_MAX_CHARS);

  return {
    query,
    includeTracks,
    excludeTracks,
    includeAuthorSlugs,
    excludeAuthorSlugs,
    includeTags,
    excludeTags,
    includeMotifTags,
    excludeMotifTags,
    editions,
    eventCategories,
    minWords: readNonNegativeInt(searchParams, "minWords"),
    maxWords: readNonNegativeInt(searchParams, "maxWords"),
    sort: sortRaw !== null && isSortKey(sortRaw) ? sortRaw : "published_desc",
    view: viewRaw !== null && isViewMode(viewRaw) ? viewRaw : "table",
    page,
  };
}

type SqlArg = string | number;

interface WhereParts {
  readonly clauses: string[];
  readonly args: SqlArg[];
}

/**
 * D48 anti-inference: author *exclude* must be expressed as `NOT EXISTS (... AND
 * wa.is_revealed = 1)`. `NOT IN (author_id)` or an inner `work_authors` join would
 * change the result set whenever a work carries an unrevealed credit, turning the
 * filter into an existence oracle for the blind-review alias.
 */
interface DirectoryAudience {
  /** Members may discover `members_only` works they can already read (00 §D22). */
  readonly memberView?: boolean;
}

function buildQueryClause(
  rawQuery: string,
  memberView: boolean,
  useFts: boolean,
): { readonly sql: string; readonly args: readonly SqlArg[] } | null {
  const rawTrimmed = rawQuery.replace(/\s+/gu, " ").trim();
  const normalized = rawTrimmed.normalize("NFKC");
  if (rawTrimmed.length === 0) return null;
  const rawPattern = `%${escapeLikePattern(rawTrimmed)}%`;
  const nfkcPattern = `%${escapeLikePattern(normalized)}%`;
  const docScopes = memberView
    ? "sd.visibility_scope IN ('public', 'members_only')"
    : "sd.visibility_scope = 'public'";
  const chapterScopes = memberView
    ? "wc.visibility IN ('published', 'members_only')"
    : "wc.visibility = 'published'";

  let ftsOrBodySql: string;
  let ftsOrBodyArgs: SqlArg[];
  const strategy = selectSearchMatchStrategy(normalized);
  const ftsExpr = useFts && strategy === "fts" ? buildSearchMatchExpression(normalized) : null;
  const ftsDocTargetSql = `CASE WHEN sd.doc_type = 'work' THEN sd.entity_id ELSE sd.related_work_id END`;
  const ftsJoinSql = `LEFT JOIN works sw ON sd.doc_type = 'work_chapter' AND sw.id = sd.related_work_id`;
  const ftsScopeSql = `${docScopes}
         AND (
           sd.doc_type = 'work'
           OR (sd.doc_type = 'work_chapter' AND sd.related_work_id IS NOT NULL AND sw.structure_mode = 'multi_chapter')
         )`;
  if (ftsExpr !== null) {
    ftsOrBodySql = `w.id IN (
      SELECT ${ftsDocTargetSql}
        FROM search_documents sd
        ${ftsJoinSql}
       WHERE ${ftsScopeSql}
         AND sd.rowid IN (SELECT rowid FROM search_documents_fts WHERE search_documents_fts MATCH ?)
    )`;
    ftsOrBodyArgs = [ftsExpr];
  } else {
    const compact = `%${escapeLikePattern(normalized.replace(/\s+/gu, ""))}%`;
    const isMultiChar = Array.from(normalized).length >= 2;
    ftsOrBodySql = isMultiChar
      ? `w.id IN (
      SELECT ${ftsDocTargetSql}
        FROM search_documents sd
        ${ftsJoinSql}
       WHERE ${ftsScopeSql}
         AND (
           sd.plain_excerpt_text LIKE ? ESCAPE '\\'
           OR sd.plain_excerpt_text LIKE ? ESCAPE '\\'
           OR sd.rowid IN (
             SELECT rowid FROM search_documents_fts
              WHERE search_documents_fts.title_seg_tokens LIKE ? ESCAPE '\\'
                 OR search_documents_fts.body_seg_tokens LIKE ? ESCAPE '\\'
                 OR replace(search_documents_fts.title_seg_tokens, ' ', '') LIKE ? ESCAPE '\\'
                 OR replace(search_documents_fts.body_seg_tokens, ' ', '') LIKE ? ESCAPE '\\'
           )
         )
    )`
      : `w.id IN (
      SELECT ${ftsDocTargetSql}
        FROM search_documents sd
        ${ftsJoinSql}
       WHERE ${ftsScopeSql}
         AND (
           sd.plain_excerpt_text LIKE ? ESCAPE '\\'
           OR sd.plain_excerpt_text LIKE ? ESCAPE '\\'
           OR sd.rowid IN (
             SELECT rowid FROM search_documents_fts
              WHERE search_documents_fts.title_seg_tokens LIKE ? ESCAPE '\\'
                 OR search_documents_fts.body_seg_tokens LIKE ? ESCAPE '\\'
           )
         )
    )`;
    ftsOrBodyArgs = isMultiChar
      ? [rawPattern, nfkcPattern, nfkcPattern, nfkcPattern, compact, compact]
      : [rawPattern, nfkcPattern, nfkcPattern, nfkcPattern];
  }

  return {
    sql: `(
      w.title LIKE ? ESCAPE '\\'
      OR w.title LIKE ? ESCAPE '\\'
      OR w.subtitle_hook LIKE ? ESCAPE '\\'
      OR w.motif_tag LIKE ? ESCAPE '\\'
      OR (w.structure_mode = 'multi_chapter' AND EXISTS (
        SELECT 1 FROM work_chapters wc
         WHERE wc.work_id = w.id AND ${chapterScopes}
           AND (wc.title LIKE ? ESCAPE '\\' OR wc.title LIKE ? ESCAPE '\\')
      ))
      OR EXISTS (
        SELECT 1 FROM work_authors wa
        JOIN authors a ON a.id = wa.author_id
         WHERE wa.work_id = w.id AND wa.is_revealed = 1 AND ${ALL_WORK_CREDITS_REVEALED_SQL}
           AND (a.display_name LIKE ? ESCAPE '\\' OR a.display_name LIKE ? ESCAPE '\\')
      )
      OR ${ftsOrBodySql}
    )`,
    args: [
      rawPattern,
      nfkcPattern,
      rawPattern,
      rawPattern,
      rawPattern,
      nfkcPattern,
      rawPattern,
      nfkcPattern,
      ...ftsOrBodyArgs,
    ],
  };
}

function buildWhere(
  filter: SearchFilterQueryDto,
  audience: DirectoryAudience = {},
  useFts = true,
): WhereParts {
  const clauses: string[] = [
    audience.memberView === true
      ? "w.visibility IN ('published', 'members_only')"
      : "w.visibility = 'published'",
  ];
  const args: SqlArg[] = [];
  const trackFilter = (negate: boolean, values: readonly TrackVariant[]): void => {
    if (values.length === 0) return;
    clauses.push(
      `${negate ? "NOT " : ""}EXISTS (
        SELECT 1
          FROM event_submissions es
          JOIN event_tracks et ON et.id = es.track_id AND et.event_id = es.event_id
          JOIN events e ON e.id = es.event_id AND e.taken_down_at IS NULL AND es.advancement_status <> 'withdrawn'
         WHERE es.work_id = w.id
           AND et.track_variant IN (${placeholders(values.length)})
      )`,
    );
    args.push(...values);
  };
  const authorFilter = (negate: boolean, slugs: readonly string[]): void => {
    if (slugs.length === 0) return;
    clauses.push(
      `${negate ? "NOT " : ""}EXISTS (
        SELECT 1
          FROM work_authors wa
          JOIN authors a ON a.id = wa.author_id
         WHERE wa.work_id = w.id
           AND wa.is_revealed = 1 AND ${ALL_WORK_CREDITS_REVEALED_SQL}
           AND a.slug IN (${placeholders(slugs.length)})
      )`,
    );
    args.push(...slugs);
  };
  const editionFilter = (): void => {
    if (filter.editions.length === 0) return;
    clauses.push(
      `EXISTS (
        SELECT 1
          FROM event_submissions es
          JOIN events e ON e.id = es.event_id AND e.taken_down_at IS NULL AND es.advancement_status <> 'withdrawn'
         WHERE es.work_id = w.id
           AND e.edition_number IN (${placeholders(filter.editions.length)})
      )`,
    );
    args.push(...filter.editions);
  };
  const categoryFilter = (): void => {
    if (filter.eventCategories.length === 0) return;
    clauses.push(
      `EXISTS (
        SELECT 1
          FROM event_submissions es
          JOIN events e ON e.id = es.event_id AND e.taken_down_at IS NULL AND es.advancement_status <> 'withdrawn'
         WHERE es.work_id = w.id
           AND e.category IN (${placeholders(filter.eventCategories.length)})
      )`,
    );
    args.push(...filter.eventCategories);
  };
  const tagFilter = (negate: boolean, tags: readonly string[]): void => {
    if (tags.length === 0) return;
    clauses.push(
      `${negate ? "NOT " : ""}EXISTS (
        SELECT 1 FROM work_marks wm
         WHERE wm.target_type = 'work' AND wm.target_id = w.id AND wm.is_public = 1
           AND EXISTS (
             SELECT 1 FROM json_each(wm.tags_json) je
              WHERE je.value IN (${placeholders(tags.length)})
           )
      )`,
    );
    args.push(...tags);
  };
  const motifFilter = (negate: boolean, tags: readonly string[]): void => {
    if (tags.length === 0) return;
    clauses.push(`w.motif_tag ${negate ? "NOT " : ""}IN (${placeholders(tags.length)})`);
    args.push(...tags);
  };

  const trackConflict = filter.includeTracks.length > 0 && filter.excludeTracks.length > 0;
  const authorConflict =
    filter.includeAuthorSlugs.length > 0 && filter.excludeAuthorSlugs.length > 0;
  const tagConflict = filter.includeTags.length > 0 && filter.excludeTags.length > 0;
  const motifConflict = filter.includeMotifTags.length > 0 && filter.excludeMotifTags.length > 0;

  // Spec: when the same dimension has both include and exclude, exclude wins.
  if (!trackConflict) trackFilter(false, filter.includeTracks);
  trackFilter(true, filter.excludeTracks);
  if (!authorConflict) authorFilter(false, filter.includeAuthorSlugs);
  authorFilter(true, filter.excludeAuthorSlugs);
  if (!tagConflict) tagFilter(false, filter.includeTags);
  tagFilter(true, filter.excludeTags);
  if (!motifConflict) motifFilter(false, filter.includeMotifTags);
  motifFilter(true, filter.excludeMotifTags);
  editionFilter();
  categoryFilter();

  if (filter.minWords !== null) {
    clauses.push("w.word_count >= ?");
    args.push(filter.minWords);
  }
  if (filter.maxWords !== null) {
    clauses.push("w.word_count <= ?");
    args.push(filter.maxWords);
  }
  const queryClause = buildQueryClause(filter.query, audience.memberView === true, useFts);
  if (queryClause !== null) {
    clauses.push(queryClause.sql);
    args.push(...queryClause.args);
  }
  return { clauses, args };
}

const ORDERED_EDITION = `(
  SELECT MAX(e_ord.edition_number)
    FROM event_submissions es_ord
    JOIN events e_ord ON e_ord.id = es_ord.event_id
   WHERE es_ord.work_id = w.id AND e_ord.edition_number IS NOT NULL
     AND e_ord.taken_down_at IS NULL AND es_ord.advancement_status <> 'withdrawn'
)`;

function orderByFor(
  sort: SearchSortKey,
  rawQuery: string,
): { readonly sql: string; readonly args: readonly SqlArg[] } {
  const rawTrimmed = rawQuery.replace(/\s+/gu, " ").trim();
  const relevancePrefix =
    rawTrimmed.length > 0 && sort === "published_desc"
      ? {
          sql: `CASE
                  WHEN LOWER(w.title) = LOWER(?) THEN 0
                  WHEN LOWER(w.title) LIKE LOWER(?) ESCAPE '\\' THEN 1
                  WHEN LOWER(w.title) LIKE LOWER(?) ESCAPE '\\' THEN 2
                  ELSE 3
                END ASC, `,
          args: [
            rawTrimmed,
            `${escapeLikePattern(rawTrimmed)}%`,
            `%${escapeLikePattern(rawTrimmed)}%`,
          ] as const,
        }
      : { sql: "", args: [] as const };
  switch (sort) {
    case "published_asc":
      return {
        sql: "(w.initial_published_at IS NULL) ASC, w.initial_published_at ASC, w.slug ASC",
        args: [],
      };
    case "words_desc":
      return { sql: "w.word_count DESC, w.slug ASC", args: [] };
    case "words_asc":
      return { sql: "w.word_count ASC, w.slug ASC", args: [] };
    case "edition_desc":
      return {
        sql: `(${ORDERED_EDITION} IS NULL) ASC, ${ORDERED_EDITION} DESC, w.slug ASC`,
        args: [],
      };
    case "edition_asc":
      return {
        sql: `(${ORDERED_EDITION} IS NULL) ASC, ${ORDERED_EDITION} ASC, w.slug ASC`,
        args: [],
      };
    case "published_desc":
    default:
      return {
        sql: `${relevancePrefix.sql}(w.initial_published_at IS NULL) ASC, w.initial_published_at DESC, w.slug ASC`,
        args: relevancePrefix.args,
      };
  }
}

interface WorkEventFacet {
  readonly eventSlug: string;
  readonly eventTitle: string;
  readonly editionNumber: number | null;
  readonly roundCode: string | null;
  readonly trackVariant: TrackVariant;
  readonly trackName: string | null;
}

/** Newest submission per work, used only for the row's event badge and track glyph. */
async function loadWorkEventFacets(
  client: LibsqlClient,
  workIds: readonly string[],
): Promise<Map<string, WorkEventFacet>> {
  const map = new Map<string, WorkEventFacet>();
  if (workIds.length === 0) return map;
  const result = await client.execute({
    sql: `SELECT work_id, event_slug, event_title, edition_number, round_code,
                 track_variant, track_name
            FROM (
              SELECT es.work_id AS work_id,
                     e.slug AS event_slug,
                     e.title AS event_title,
                     e.edition_number AS edition_number,
                     e.round_code AS round_code,
                     et.track_variant AS track_variant,
                     et.name AS track_name,
                     ROW_NUMBER() OVER (
                       PARTITION BY es.work_id
                       ORDER BY e.created_at DESC, e.id DESC
                     ) AS row_number
                FROM event_submissions es
                JOIN events e ON e.id = es.event_id AND e.taken_down_at IS NULL AND es.advancement_status <> 'withdrawn'
                LEFT JOIN event_tracks et ON et.id = es.track_id
               WHERE es.work_id IN (${placeholders(workIds.length)})
            )
           WHERE row_number = 1`,
    args: [...workIds],
  });
  for (const row of result.rows) {
    const record = row as RowRecord;
    const trackVariant = readString(record, "track_variant");
    map.set(readString(record, "work_id"), {
      eventSlug: readString(record, "event_slug"),
      eventTitle: readString(record, "event_title"),
      editionNumber: readNullableNumber(record, "edition_number"),
      roundCode: readNullableString(record, "round_code"),
      trackVariant: isTrackVariant(trackVariant) ? trackVariant : "literary",
      trackName: readNullableString(record, "track_name"),
    });
  }
  return map;
}

function mapDirectoryRow(
  work: WorkRow,
  indexLabel: string,
  credits: readonly WorkCredit[],
  event: WorkEventFacet | undefined,
  tags: readonly string[],
  audience: "guest" | "member",
): WorkIndexItemDto | null {
  const bylines = safeBylines(work, credits);
  const entry = toWorkIndexListEntryDto({
    indexLabel,
    work,
    bylines,
    trackVariant: event?.trackVariant ?? "literary",
    trackName: event?.trackName ?? null,
    publishedDateLabel: bylines.kind === "anonymous" ? null : isoDay(work.initial_published_at),
    eventBadge:
      event === undefined
        ? null
        : {
            slug: event.eventSlug,
            title: event.eventTitle,
            editionNumber: event.editionNumber,
            roundCode: event.roundCode,
          },
    reviewsHref: event === undefined ? null : `/reviews/${event.eventSlug}`,
    tags,
    audience,
  });
  return entry !== null && "slug" in entry ? entry : null;
}

/** Public reader tags (`work_marks.tags_json`, `is_public = 1`) per work. */
export async function loadPublicWorkTags(
  client: LibsqlClient,
  workIds: readonly string[],
): Promise<Map<string, string[]>> {
  const tagsByWork = new Map<string, string[]>();
  if (workIds.length === 0) return tagsByWork;
  const result = await client.execute({
    sql: `SELECT wm.target_id AS work_id, je.value AS tag
            FROM work_marks wm, json_each(wm.tags_json) je
           WHERE wm.target_type = 'work' AND wm.is_public = 1
             AND wm.target_id IN (${placeholders(workIds.length)})
             AND je.value <> ''
           ORDER BY wm.target_id ASC, je.value ASC`,
    args: [...workIds],
  });
  for (const row of result.rows) {
    const workId = readString(row as RowRecord, "work_id");
    const tag = readString(row as RowRecord, "tag");
    const list = tagsByWork.get(workId) ?? [];
    if (tag.length > 0 && !list.includes(tag)) list.push(tag);
    tagsByWork.set(workId, list);
  }
  return tagsByWork;
}

async function loadFacets(
  client: LibsqlClient,
  audience: DirectoryAudience,
): Promise<SearchPageViewDto["facets"]> {
  const visClause =
    audience.memberView === true
      ? "w.visibility IN ('published', 'members_only')"
      : "w.visibility = 'published'";
  const [tracks, editions, authors, tags, motifTags] = await Promise.all([
    client.execute({
      sql: `SELECT DISTINCT et.track_variant FROM event_tracks et
    JOIN events e ON e.id=et.event_id AND e.taken_down_at IS NULL
    JOIN event_submissions es ON es.track_id=et.id AND es.event_id=e.id
    JOIN works w ON w.id=es.work_id
    WHERE et.track_variant GLOB 'custom:*' AND es.advancement_status <> 'withdrawn'
      AND ${visClause}
    ORDER BY et.track_variant`,
      args: [],
    }),
    client.execute({
      sql: `SELECT DISTINCT e.edition_number AS edition_number
              FROM events e
              JOIN event_submissions es ON es.event_id = e.id
              JOIN works w ON w.id = es.work_id
             WHERE ${visClause} AND e.edition_number IS NOT NULL
               AND e.taken_down_at IS NULL AND es.advancement_status <> 'withdrawn'
             ORDER BY e.edition_number DESC`,
      args: [],
    }),
    client.execute({
      sql: `SELECT DISTINCT a.slug AS slug, a.display_name AS display_name
              FROM authors a
              JOIN work_authors wa ON wa.author_id = a.id
              JOIN works w ON w.id = wa.work_id
             WHERE ${visClause} AND wa.is_revealed = 1 AND ${ALL_WORK_CREDITS_REVEALED_SQL}
               AND a.claimed_by_user_id IS NOT NULL
             ORDER BY a.display_name ASC, a.slug ASC`,
      args: [],
    }),
    client.execute({
      sql: `SELECT DISTINCT je.value AS tag
              FROM work_marks wm
              JOIN works w ON w.id = wm.target_id, json_each(wm.tags_json) je
             WHERE wm.target_type = 'work' AND wm.is_public = 1
               AND ${visClause} AND je.value <> ''
             ORDER BY tag ASC`,
      args: [],
    }),
    client.execute({
      sql: `SELECT DISTINCT w.motif_tag AS tag
              FROM works w
             WHERE ${visClause} AND w.motif_tag <> ''
             ORDER BY tag ASC`,
      args: [],
    }),
  ]);
  const editionNumbers = editions.rows
    .map((row) => readNullableNumber(row as RowRecord, "edition_number"))
    .filter((value): value is number => value !== null);
  const authorLinks: PublicAuthorLinkDto[] = authors.rows.map((row) => ({
    slug: readString(row as RowRecord, "slug"),
    displayName: readString(row as RowRecord, "display_name"),
  }));
  const tagValues = tags.rows.map((row) => readString(row as RowRecord, "tag"));
  const motifTagValues = motifTags.rows.map((row) => readString(row as RowRecord, "tag"));
  return {
    tracks: tracks.rows.map((row) => row["track_variant"]).filter(isTrackVariant),
    editions: editionNumbers,
    authors: authorLinks,
    tags: tagValues,
    motifTags: motifTagValues,
  };
}

/** Pure loader — tests call this with a migrated `:memory:` client. */
export async function searchDirectoryWorks(
  client: LibsqlClient,
  filter: SearchFilterQueryDto,
  audience: DirectoryAudience = {},
): Promise<SearchPageViewDto> {
  const page = Math.max(1, filter.page);
  const offset = (page - 1) * SEARCH_DIRECTORY_PAGE_SIZE;
  const order = orderByFor(filter.sort, filter.query);

  const runPaged = async (useFts: boolean) => {
    const where = buildWhere(filter, audience, useFts);
    const whereSql = where.clauses.join("\n   AND ");
    const [countResult, pageResult] = await Promise.all([
      client.execute({
        sql: `SELECT COUNT(*) AS total FROM works w WHERE ${whereSql}`,
        args: [...where.args],
      }),
      client.execute({
        sql: `SELECT ${DIRECTORY_WORK_COLUMNS}
                FROM works w
               WHERE ${whereSql}
               ORDER BY ${order.sql}
               LIMIT ? OFFSET ?`,
        args: [...where.args, ...order.args, SEARCH_DIRECTORY_PAGE_SIZE, offset],
      }),
    ]);
    return { countResult, pageResult };
  };

  const facetsPromise = loadFacets(client, audience);
  let countResult;
  let pageResult;
  try {
    ({ countResult, pageResult } = await runPaged(true));
  } catch (error) {
    if (filter.query.trim().length === 0) throw error;
    console.warn("[search-directory] FTS MATCH failed; falling back to LIKE", {
      error: error instanceof Error ? error.message : String(error),
    });
    ({ countResult, pageResult } = await runPaged(false));
  }
  const totalCount = Number(countResult.rows[0]?.["total"] ?? 0);
  const works = pageResult.rows.map((row) => toWorkRow(row as RowRecord));
  const workIds = works.map((work) => work.id);
  const [creditsByWork, events, publicTags, facets] = await Promise.all([
    loadWorkCreditsByWorkIds(client, workIds),
    loadWorkEventFacets(client, workIds),
    loadPublicWorkTags(client, workIds),
    facetsPromise,
  ]);
  const items: WorkIndexItemDto[] = [];
  for (const [index, work] of works.entries()) {
    const item = mapDirectoryRow(
      work,
      String(offset + index + 1).padStart(2, "0"),
      creditsByWork.get(work.id) ?? [],
      events.get(work.id),
      publicTags.get(work.id) ?? [],
      audience.memberView === true ? "member" : "guest",
    );
    if (item !== null) items.push(item);
  }
  const hasIncludeExcludeConflict =
    (filter.includeTracks.length > 0 && filter.excludeTracks.length > 0) ||
    (filter.includeAuthorSlugs.length > 0 && filter.excludeAuthorSlugs.length > 0) ||
    (filter.includeTags.length > 0 && filter.excludeTags.length > 0) ||
    (filter.includeMotifTags.length > 0 && filter.excludeMotifTags.length > 0);
  return {
    filter,
    hasIncludeExcludeConflict,
    totalCount,
    pageSize: SEARCH_DIRECTORY_PAGE_SIZE,
    groups: [{ groupKey: "works", groupLabel: "作品", items }],
    facets,
  };
}

/** Public filter → public DTO, so `'use cache'` is safe (`'search-facets'`). */
export async function getSearchDirectoryWorks(
  filter: SearchFilterQueryDto,
): Promise<SearchPageViewDto> {
  "use cache";
  cacheLife("minutes");
  cacheTag("search-facets");
  cacheTag("events-index", "public-profiles");
  const handle = await getDatabase();
  return searchDirectoryWorks(handle.client, filter);
}

/**
 * Member view: `members_only` works join the directory, so the caller must
 * render it under `private, no-store` (01 §D22) — never through `'use cache'`.
 */
export async function searchDirectoryWorksForActor(
  client: LibsqlClient,
  filter: SearchFilterQueryDto,
  actor: SessionActor | null,
): Promise<SearchPageViewDto> {
  return searchDirectoryWorks(client, filter, { memberView: actor !== null });
}
