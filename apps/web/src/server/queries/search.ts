/**
 * 09 §2.4 / §3 R1 — `/api/search` 6+1 hit groups (D73: no `lore` group).
 *
 * The public groups come from the dual-token `search_documents` index
 * (`01 §4 R7`): works, authors, reviews, reading essays, salon posts and
 * reading-room chapters. Logged-in visitors additionally receive their own
 * `margin_bubbles` under `my_bubbles`.
 *
 * MATCH branch (`q.trim().length >= 2` and not pure-symbol): the query is built
 * by the segmenter into per-sentence word/bigram phrase groups. Sentences are
 * joined with the `_s_` sentinel so a phrase can never span a sentence boundary
 * (exactly how `buildSegmentedColumns` wrote the index). Any MATCH syntax error
 * is caught and the same group falls back to the escaped, parameterized LIKE
 * scan (`01 §4 R7` / I-12). Single-character and pure-symbol queries skip FTS
 * entirely and always use LIKE.
 */
import { cache } from "react";
import {
  formatVisibleDisplayName,
  isTrackVariant,
  type SearchHitDto,
  type SearchPublicGroupKey,
  type TrackVariant,
} from "@powlshaw/contracts";

import type { LibsqlClient } from "../../../../../packages/db/src/client";
import { loadPenProfileSlugs } from "../auth/profile-links.ts";
import { PROFILE_SLUG } from "../auth/profile-shared.ts";
import type { SessionActor } from "../auth/session";

import { escapeLikePattern, isShortLiteralQuery } from "../../lib/server/search-literal.ts";
import {
  SENTENCE_SENTINEL,
  quoteFtsToken,
  segmentWords,
  sentenceBigramTokens,
  splitSentences,
} from "../../lib/server/search-segmenter.ts";
import { READING_GATE_SQL, readingPublicSql } from "../reading/permissions.ts";
import { filterVisibleSalonQuotes, salonNoteHref } from "./salon.ts";

export const SEARCH_HITS_PER_GROUP = 8;
const SEARCH_GROUP_MAX_LIMIT = 24;

const SEARCH_QUERY_MAX_CHARS = 200;
const EXCERPT_MAX_CHARS = 160;
const EXCERPT_MAX_SEGMENTS = 3;
const EXCERPT_LEAD_CHARS = 40;
const EXCERPT_MAX_TERMS = 12;

const SEG_COLUMNS = "{title_seg_tokens body_seg_tokens}";
const BIGRAM_COLUMNS = "{title_bigram_tokens body_bigram_tokens}";
const DOCUMENT_SOURCE = "search_documents sd";

type Row = Record<string, unknown>;
type SqlArg = string | number | null;

export interface ExcerptSegment {
  readonly text: string;
  readonly highlighted: boolean;
}

export type SearchGroupMap = Readonly<Record<SearchPublicGroupKey, readonly SearchHitDto[]>>;

interface MatchPredicate {
  readonly sql: string;
  readonly args: readonly string[];
}

interface GroupQuery {
  readonly sql: string;
  readonly args: readonly SqlArg[];
}

function readString(row: Row, key: string): string {
  const value = row[key];
  return typeof value === "string" ? value : "";
}

function readNullableString(row: Row, key: string): string | null {
  const value = row[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function readNumber(row: Row, key: string): number {
  const value = row[key];
  return typeof value === "number" ? value : Number(value ?? 0);
}

function asTrackVariant(value: unknown): TrackVariant | null {
  if (typeof value !== "string") return null;
  return isTrackVariant(value) ? value : null;
}

function normalizeRawSearchQuery(raw: string): string {
  return raw.replace(/\s+/gu, " ").trim().slice(0, SEARCH_QUERY_MAX_CHARS);
}

function normalizeSearchQuery(raw: string): string {
  return normalizeRawSearchQuery(raw).normalize("NFKC").slice(0, SEARCH_QUERY_MAX_CHARS);
}

function clipCodePoints(text: string, max: number): string {
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  return chars.slice(0, max).join("");
}

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

/**
 * Pure excerpt splitter for `SearchHitDto.excerptSegments`.
 *
 * Plain text only: the input is never HTML-escaped or re-encoded, and every
 * segment stays at or below 160 Unicode code points with at most 3 segments.
 */
export function buildExcerptSegments(
  text: string,
  terms: readonly string[],
): readonly ExcerptSegment[] {
  const source = collapseWhitespace(text);
  const normalizedTerms = [...new Set(terms.map((term) => term.normalize("NFKC").trim()))]
    .filter((term) => term.length > 0)
    .sort((left, right) => right.length - left.length)
    .slice(0, EXCERPT_MAX_TERMS);
  if (source.length === 0) return [];
  if (normalizedTerms.length === 0) {
    return [{ text: clipCodePoints(source, EXCERPT_MAX_CHARS), highlighted: false }];
  }

  const folded = source.toLowerCase();
  const firstMatch = findMatch(folded, normalizedTerms, 0);
  if (firstMatch === null) {
    return [{ text: clipCodePoints(source, EXCERPT_MAX_CHARS), highlighted: false }];
  }

  const windowStart = Math.max(0, firstMatch.start - EXCERPT_LEAD_CHARS);
  const windowEnd = Math.min(source.length, windowStart + EXCERPT_MAX_CHARS);
  const segments: ExcerptSegment[] = [];
  if (windowStart < firstMatch.start) {
    segments.push({
      text: clipCodePoints(source.slice(windowStart, firstMatch.start), EXCERPT_MAX_CHARS),
      highlighted: false,
    });
  }
  segments.push({
    text: clipCodePoints(source.slice(firstMatch.start, firstMatch.end), EXCERPT_MAX_CHARS),
    highlighted: true,
  });
  if (firstMatch.end < windowEnd) {
    segments.push({
      text: clipCodePoints(source.slice(firstMatch.end, windowEnd), EXCERPT_MAX_CHARS),
      highlighted: false,
    });
  }
  return capSegments(segments);
}

interface FoundMatch {
  readonly start: number;
  readonly end: number;
}

/** Earliest match wins; longer terms win a same-offset tie (terms are pre-sorted). */
function findMatch(folded: string, terms: readonly string[], from: number): FoundMatch | null {
  let best: FoundMatch | null = null;
  for (const term of terms) {
    const index = folded.indexOf(term.toLowerCase(), from);
    if (index === -1) continue;
    if (best === null || index < best.start) {
      best = { start: index, end: index + term.length };
    }
  }
  return best;
}

function capSegments(segments: readonly ExcerptSegment[]): readonly ExcerptSegment[] {
  if (segments.length <= EXCERPT_MAX_SEGMENTS) {
    return segments.map((segment) => ({
      text: clipCodePoints(segment.text, EXCERPT_MAX_CHARS),
      highlighted: segment.highlighted,
    }));
  }
  const kept = segments.slice(0, EXCERPT_MAX_SEGMENTS - 1);
  const tail = segments
    .slice(EXCERPT_MAX_SEGMENTS - 1)
    .map((segment) => segment.text)
    .join("");
  return [
    ...kept.map((segment) => ({
      text: clipCodePoints(segment.text, EXCERPT_MAX_CHARS),
      highlighted: segment.highlighted,
    })),
    { text: clipCodePoints(tail, EXCERPT_MAX_CHARS), highlighted: false },
  ];
}

/** Query terms used for excerpt highlighting (longest first, bounded). */
export function extractSearchTerms(raw: string): readonly string[] {
  const query = normalizeSearchQuery(raw);
  if (query.length === 0) return [];
  const terms = new Set<string>();
  for (const sentence of splitSentences(query)) {
    for (const word of segmentWords(sentence)) terms.add(word);
    for (const bigram of sentenceBigramTokens(sentence).split(" ")) {
      if (bigram.length > 1 && bigram !== SENTENCE_SENTINEL) terms.add(bigram);
    }
  }
  for (const word of segmentWords(query)) terms.add(word);
  terms.add(query);
  return [...terms]
    .filter((term) => term.length > 0)
    .sort((left, right) => right.length - left.length)
    .slice(0, EXCERPT_MAX_TERMS);
}

export type SearchMatchStrategy = "fts" | "like" | "none";

/** I-12: one-character and pure-symbol queries must take the LIKE branch. */
export function selectSearchMatchStrategy(raw: string): SearchMatchStrategy {
  const query = normalizeSearchQuery(raw);
  if (query.length === 0) return "none";
  if (isShortLiteralQuery(query) || Array.from(query).length < 2) return "like";
  return "fts";
}

function joinSentenceGroups(groups: readonly (readonly string[])[]): string {
  return groups.map((group) => group.join(" ")).join(` ${SENTENCE_SENTINEL} `);
}

/**
 * FTS5 MATCH expression for a safely segmented query. Returns `null` when the
 * query must use LIKE (empty, one character, pure symbols, or no token).
 */
export function buildSearchMatchExpression(raw: string): string | null {
  if (selectSearchMatchStrategy(raw) !== "fts") return null;
  const sentences = splitSentences(normalizeSearchQuery(raw));
  if (sentences.length === 0) return null;
  const wordGroups = sentences
    .map((sentence) => segmentWords(sentence))
    .filter((group) => group.length > 0);
  const bigramGroups = sentences
    .map((sentence) =>
      sentenceBigramTokens(sentence)
        .split(" ")
        .filter((token) => token.length > 1 && token !== SENTENCE_SENTINEL),
    )
    .filter((group) => group.length > 0);

  const parts: string[] = [];
  for (const group of wordGroups) {
    parts.push(`${SEG_COLUMNS} : ${quoteFtsToken(group.join(" "))}`);
  }
  for (const group of bigramGroups) {
    parts.push(`${BIGRAM_COLUMNS} : ${quoteFtsToken(group.join(" "))}`);
  }
  if (wordGroups.length > 1) {
    parts.push(`${SEG_COLUMNS} : ${quoteFtsToken(joinSentenceGroups(wordGroups))}`);
  }
  if (bigramGroups.length > 1) {
    parts.push(`${BIGRAM_COLUMNS} : ${quoteFtsToken(joinSentenceGroups(bigramGroups))}`);
  }
  return parts.length > 0 ? parts.join(" OR ") : null;
}

function likePattern(raw: string): string {
  return `%${escapeLikePattern(normalizeRawSearchQuery(raw))}%`;
}

function nfkcLikePattern(raw: string): string {
  return `%${escapeLikePattern(normalizeSearchQuery(raw))}%`;
}

function prefixLikePattern(raw: string): string {
  return `${escapeLikePattern(normalizeRawSearchQuery(raw))}%`;
}

function compactLikePattern(raw: string): string {
  const compact = normalizeSearchQuery(raw).replace(/\s+/gu, "");
  return `%${escapeLikePattern(compact)}%`;
}

/** Return one compact parameter for all groups, including directory count and page. */
export const literalCandidateIds = cache(
  async (client: LibsqlClient, raw: string): Promise<string> => {
    const normalized = normalizeSearchQuery(raw);
    const nfkcPattern = nfkcLikePattern(normalized);
    const isMultiChar = Array.from(normalized).length >= 2;
    const compactPattern = compactLikePattern(normalized);
    const compactSql = isMultiChar
      ? `OR replace(title_seg_tokens, ' ', '') LIKE ? ESCAPE '\\'
     OR replace(body_seg_tokens, ' ', '') LIKE ? ESCAPE '\\'`
      : "";
    const result = await client.execute({
      sql: `SELECT json_group_array(rowid) AS ids FROM search_documents_fts
       WHERE title_seg_tokens LIKE ? ESCAPE '\\'
          OR body_seg_tokens LIKE ? ESCAPE '\\'
          ${compactSql}`,
      args: isMultiChar
        ? [nfkcPattern, nfkcPattern, compactPattern, compactPattern]
        : [nfkcPattern, nfkcPattern],
    });
    return String(result.rows[0]?.["ids"] ?? "[]");
  },
);

function buildMatchPredicate(
  raw: string,
  candidates: string | null,
  titleColumns: readonly string[],
): MatchPredicate | null {
  if (candidates === null) {
    const expression = buildSearchMatchExpression(raw);
    if (expression === null) return null;
    return {
      sql: "sd.rowid IN (SELECT rowid FROM search_documents_fts WHERE search_documents_fts MATCH ?)",
      args: [expression],
    };
  }
  const rawQuery = normalizeRawSearchQuery(raw);
  const normalized = normalizeSearchQuery(raw);
  const rawPattern = likePattern(rawQuery);
  const nfkcPattern = nfkcLikePattern(normalized);
  if (rawPattern === "%%") return null;
  const columns = ["sd.plain_excerpt_text", ...titleColumns];
  const hasNfkcDiff = rawPattern !== nfkcPattern;
  const columnParts: string[] = [];
  const columnArgs: string[] = [];
  for (const column of columns) {
    columnParts.push(`${column} LIKE ? ESCAPE '\\'`);
    columnArgs.push(rawPattern);
    if (hasNfkcDiff) {
      columnParts.push(`${column} LIKE ? ESCAPE '\\'`);
      columnArgs.push(nfkcPattern);
    }
  }
  const columnSql = columnParts.join(" OR ");
  return {
    sql: `(${columnSql} OR sd.rowid IN (SELECT value FROM json_each(?)))`,
    args: [...columnArgs, candidates],
  };
}

function documentVisibilityClause(actor: SessionActor | null): string {
  return actor === null
    ? "sd.visibility_scope = 'public'"
    : "sd.visibility_scope IN ('public', 'members_only')";
}

async function executeGroup(client: LibsqlClient, query: GroupQuery): Promise<readonly Row[]> {
  const result = await client.execute({ sql: query.sql, args: [...query.args] });
  return result.rows.map((row) => ({ ...row }));
}

/**
 * Runs one search_documents group through FTS and transparently retries the
 * whole group with LIKE if the MATCH expression is rejected by SQLite.
 */
async function runDocumentMatch(
  candidates: () => Promise<string>,
  raw: string,
  titleColumns: readonly string[],
  execute: (match: MatchPredicate, useFts: boolean) => Promise<readonly Row[]>,
): Promise<readonly Row[]> {
  if (selectSearchMatchStrategy(raw) === "fts") {
    let ftsError: unknown = null;
    try {
      const match = buildMatchPredicate(raw, null, titleColumns);
      if (match !== null) return await execute(match, true);
    } catch (error) {
      ftsError = error;
    }
    // 09 §3 — a malformed MATCH expression must never fail the whole search, but the
    // failure must stay observable: a silent catch hid broken FTS rows behind LIKE.
    // The LIKE branch is the documented fallback (I-12), not a mask; if it also
    // fails, its error propagates to the caller.
    console.warn("[search] FTS MATCH failed; falling back to LIKE", {
      queryChars: Array.from(normalizeSearchQuery(raw)).length,
      columns: titleColumns.join(","),
      error: ftsError instanceof Error ? ftsError.message : String(ftsError),
    });
  }
  const match = buildMatchPredicate(raw, await candidates(), titleColumns);
  if (match === null) return [];
  return execute(match, false);
}

async function runDocumentGroup(
  candidates: () => Promise<string>,
  client: LibsqlClient,
  raw: string,
  titleColumns: readonly string[],
  limit: number,
  build: (match: MatchPredicate, useFts: boolean) => GroupQuery,
): Promise<readonly Row[]> {
  return runDocumentMatch(candidates, raw, titleColumns, async (match, useFts) => {
    const rows = await executeGroup(client, build(match, useFts));
    return useFts ? rows : rows.slice(0, limit);
  });
}

function toExcerptSegments(
  text: string,
  raw: string,
  fallbackTitle: string,
): readonly ExcerptSegment[] {
  const segments = buildExcerptSegments(text, extractSearchTerms(raw));
  if (segments.length > 0) return segments;
  return [{ text: clipCodePoints(fallbackTitle, EXCERPT_MAX_CHARS), highlighted: false }];
}

function finalizeHits(hits: readonly (SearchHitDto | null)[], limit: number): SearchHitDto[] {
  const seen = new Set<string>();
  const result: SearchHitDto[] = [];
  for (const hit of hits) {
    if (hit === null) continue;
    const key = `${hit.group}:${hit.href}:${hit.title}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(hit);
    if (result.length >= limit) break;
  }
  return result;
}

function parseJsonStringArray(raw: unknown): string[] {
  if (typeof raw !== "string" || raw.length === 0) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string");
  } catch {
    return [];
  }
}

async function searchWorksGroup(
  candidates: () => Promise<string>,
  client: LibsqlClient,
  actor: SessionActor | null,
  raw: string,
  limit: number,
): Promise<SearchHitDto[]> {
  const chapterScopes =
    actor === null
      ? "wc.visibility = 'published'"
      : "wc.visibility IN ('published', 'members_only')";
  const workScopes =
    actor === null ? "w.visibility = 'published'" : "w.visibility IN ('published', 'members_only')";
  const rawQuery = normalizeRawSearchQuery(raw);
  const prefix = prefixLikePattern(rawQuery);
  const pattern = likePattern(rawQuery);
  const rows = await runDocumentGroup(
    candidates,
    client,
    raw,
    ["w.title", "wc.title"],
    limit,
    (match) => ({
      sql: `WITH ranked AS (
            SELECT sd.entity_id, sd.plain_excerpt_text, sd.is_spoiler_zone, sd.doc_type,
                   w.id AS id, w.slug, w.title, w.subtitle_hook,
                   w.initial_published_at, w.created_at,
                   wc.slug AS chapter_slug, wc.title AS chapter_title,
                   CASE
                     WHEN LOWER(w.title) = LOWER(?) THEN 0
                     WHEN LOWER(w.title) LIKE LOWER(?) ESCAPE '\\' THEN 1
                     WHEN LOWER(w.title) LIKE LOWER(?) ESCAPE '\\' THEN 2
                     WHEN wc.title IS NOT NULL AND LOWER(wc.title) LIKE LOWER(?) ESCAPE '\\' THEN 3
                     WHEN LOWER(sd.plain_excerpt_text) LIKE LOWER(?) ESCAPE '\\' THEN 4
                     ELSE 5
                   END AS match_rank
              FROM ${DOCUMENT_SOURCE}
              LEFT JOIN work_chapters wc
                ON sd.doc_type = 'work_chapter' AND wc.id = sd.entity_id
              JOIN works w
                ON w.id = CASE WHEN sd.doc_type = 'work' THEN sd.entity_id ELSE wc.work_id END
             WHERE sd.doc_type IN ('work', 'work_chapter')
               AND ${workScopes}
               AND (sd.doc_type = 'work' OR (w.structure_mode='multi_chapter' AND ${chapterScopes}))
               AND ${documentVisibilityClause(actor)}
               AND ${match.sql}
          ),
          dedup AS (
            SELECT *,
                   ROW_NUMBER() OVER (
                     PARTITION BY id
                     ORDER BY match_rank ASC,
                              (doc_type = 'work') DESC,
                              (initial_published_at IS NULL) ASC,
                              initial_published_at DESC,
                              created_at DESC,
                              entity_id ASC
                   ) AS work_rn
              FROM ranked
          )
          SELECT w.entity_id, w.plain_excerpt_text, w.is_spoiler_zone, w.doc_type,
                 w.id AS work_id, w.slug, w.title, w.subtitle_hook,
                 w.chapter_slug, w.chapter_title,
                 (SELECT et.track_variant
                    FROM event_submissions es
                    JOIN event_tracks et ON et.id = es.track_id AND et.event_id = es.event_id
                    JOIN events e ON e.id = es.event_id AND e.taken_down_at IS NULL
                   WHERE es.work_id = w.id AND es.advancement_status <> 'withdrawn'
                   ORDER BY es.sort_order ASC, es.id ASC
                   LIMIT 1) AS track_variant,
                 (SELECT json_group_array(display_name) FROM (
                    SELECT a.display_name FROM work_authors wa
                    JOIN authors a ON a.id = wa.author_id
                   WHERE wa.work_id = w.id AND a.claimed_by_user_id IS NOT NULL
                   ORDER BY wa.sort_order ASC, wa.author_id ASC
                 )) AS byline_json
            FROM dedup w
           WHERE w.work_rn = 1
           ORDER BY w.match_rank ASC,
                    (w.initial_published_at IS NULL) ASC,
                    w.initial_published_at DESC,
                    w.created_at DESC,
                    w.id ASC
           LIMIT ?`,
      args: [rawQuery, prefix, pattern, pattern, pattern, ...match.args, limit],
    }),
  );

  return finalizeHits(
    rows.map((row): SearchHitDto => {
      const title = readString(row, "title");
      const chapterTitle = readNullableString(row, "chapter_title");
      const bylineParts = parseJsonStringArray(row["byline_json"]).map((part) =>
        formatVisibleDisplayName(part),
      );
      const byline = bylineParts.length > 0 ? bylineParts.join("、") : null;
      const subtitleHook = readNullableString(row, "subtitle_hook");
      const subtitleMeta =
        ([chapterTitle, byline].filter((value) => value !== null).join(" · ") ||
          byline ||
          subtitleHook) ??
        "";
      return {
        group: "works",
        title,
        href: `/works/${readString(row, "slug")}`,
        subtitleMeta: subtitleMeta.length > 0 ? subtitleMeta : null,
        trackVariant: asTrackVariant(row["track_variant"]),
        isSpoilerZone: readNumber(row, "is_spoiler_zone") === 1,
        excerptSegments: toExcerptSegments(readString(row, "plain_excerpt_text"), raw, title),
      };
    }),
    limit,
  );
}

interface RankedAuthorCandidate {
  readonly rank: number;
  readonly source: "account" | "pen";
  readonly profileSlug: string | null;
  readonly matchedDisplayName: boolean;
  readonly hit: SearchHitDto;
}

async function searchAuthorsGroup(
  client: LibsqlClient,
  raw: string,
  limit: number,
): Promise<SearchHitDto[]> {
  const rawQuery = normalizeRawSearchQuery(raw);
  const nfkcQuery = normalizeSearchQuery(raw);
  const pattern = likePattern(rawQuery);
  if (pattern === "%%") return [];
  const nfkcPattern = nfkcLikePattern(nfkcQuery);
  const prefix = prefixLikePattern(rawQuery);
  const queryLower = rawQuery.toLowerCase();
  const queryNfkcLower = nfkcQuery.toLowerCase();

  const [accountRows, penRows] = await Promise.all([
    executeGroup(client, {
      sql: `SELECT u.id, u.public_profile_slug, u.profile_nickname,
                   u.profile_bio_markdown, u.profile_signature,
                   (SELECT json_group_array(a.display_name)
                      FROM authors a
                     WHERE a.claimed_by_user_id = u.id
                       AND a.link_visibility = 'public_grouped'
                       AND NOT EXISTS (
                         SELECT 1
                           FROM json_each(
                             CASE WHEN json_valid(u.profile_hidden_author_ids_json)
                                  THEN u.profile_hidden_author_ids_json
                                  ELSE json_array(a.id)
                             END
                           ) h
                          WHERE h.value = a.id
                       )
                       AND (
                         NOT EXISTS (SELECT 1 FROM work_authors wa WHERE wa.author_id = a.id)
                         OR EXISTS (
                           SELECT 1
                             FROM work_authors wa
                             JOIN works w ON w.id = wa.work_id
                            WHERE wa.author_id = a.id
                              AND w.visibility = 'published'
                         )
                       )) AS public_pens_json,
                   CASE
                     WHEN LOWER(u.profile_nickname) = LOWER(?) OR LOWER(u.profile_nickname) = LOWER(?)
                       OR LOWER(u.public_profile_slug) = LOWER(?) THEN 0
                     WHEN LOWER(u.profile_nickname) LIKE LOWER(?) ESCAPE '\\'
                       OR LOWER(u.public_profile_slug) LIKE LOWER(?) ESCAPE '\\' THEN 1
                     WHEN LOWER(u.profile_nickname) LIKE LOWER(?) ESCAPE '\\'
                       OR LOWER(u.profile_nickname) LIKE LOWER(?) ESCAPE '\\'
                       OR LOWER(u.public_profile_slug) LIKE LOWER(?) ESCAPE '\\' THEN 2
                     WHEN EXISTS (
                       SELECT 1
                         FROM json_each(
                           CASE WHEN json_valid(u.profile_merged_slugs_json)
                                THEN u.profile_merged_slugs_json
                                ELSE '[]'
                           END
                         ) m
                        WHERE LOWER(CAST(m.value AS TEXT)) LIKE LOWER(?) ESCAPE '\\'
                     ) THEN 3
                     ELSE 4
                   END AS match_rank
              FROM users u
             WHERE u.status = 'active'
               AND u.is_active = 1
               AND u.public_profile_slug IS NOT NULL
               AND trim(u.public_profile_slug) <> ''
               AND (
                 u.profile_nickname LIKE ? ESCAPE '\\'
                 OR u.profile_nickname LIKE ? ESCAPE '\\'
                 OR u.public_profile_slug LIKE ? ESCAPE '\\'
                 OR u.profile_bio_markdown LIKE ? ESCAPE '\\'
                 OR u.profile_bio_markdown LIKE ? ESCAPE '\\'
                 OR EXISTS (
                   SELECT 1
                     FROM json_each(
                       CASE WHEN json_valid(u.profile_merged_slugs_json)
                            THEN u.profile_merged_slugs_json
                            ELSE '[]'
                       END
                     ) m
                    WHERE CAST(m.value AS TEXT) LIKE ? ESCAPE '\\'
                 )
               )
             ORDER BY match_rank ASC, u.profile_nickname COLLATE NOCASE ASC, u.public_profile_slug ASC
             LIMIT ?`,
      args: [
        rawQuery,
        nfkcQuery,
        nfkcQuery,
        prefix,
        prefix,
        pattern,
        nfkcPattern,
        nfkcPattern,
        nfkcPattern,
        pattern,
        nfkcPattern,
        nfkcPattern,
        pattern,
        nfkcPattern,
        nfkcPattern,
        limit * 2,
      ],
    }),
    executeGroup(client, {
      sql: `SELECT a.slug, a.display_name, a.bio_markdown,
                   u.public_profile_slug AS owner_profile_slug,
                   u.profile_nickname AS owner_nickname,
                   (SELECT w.slug
                      FROM work_authors wa
                      JOIN works w ON w.id = wa.work_id
                     WHERE wa.author_id = a.id
                       AND w.visibility = 'published'
                     ORDER BY (w.initial_published_at IS NULL) ASC,
                              w.initial_published_at DESC,
                              w.slug ASC
                     LIMIT 1) AS public_work_slug,
                   CASE
                     WHEN LOWER(a.display_name) = LOWER(?) OR LOWER(a.display_name) = LOWER(?)
                       OR LOWER(a.slug) = LOWER(?) THEN 0
                     WHEN LOWER(a.display_name) LIKE LOWER(?) ESCAPE '\\'
                       OR LOWER(a.slug) LIKE LOWER(?) ESCAPE '\\' THEN 1
                     ELSE 2
                   END AS match_rank
              FROM authors a
              JOIN users u ON u.id = a.claimed_by_user_id AND u.status = 'active' AND u.is_active = 1
             WHERE a.claimed_by_user_id IS NOT NULL AND (
               a.display_name LIKE ? ESCAPE '\\'
               OR a.display_name LIKE ? ESCAPE '\\'
               OR a.slug LIKE ? ESCAPE '\\'
             )
               AND (
                 (
                   u.public_profile_slug IS NOT NULL
                   AND trim(u.public_profile_slug) <> ''
                   AND NOT EXISTS (SELECT 1 FROM work_authors wa WHERE wa.author_id = a.id)
                 )
                 OR EXISTS (
                   SELECT 1
                     FROM work_authors wa
                     JOIN works w ON w.id = wa.work_id
                    WHERE wa.author_id = a.id
                      AND w.visibility = 'published'
                 )
               )
             ORDER BY match_rank ASC, a.display_name COLLATE NOCASE ASC, a.slug ASC
             LIMIT ?`,
      args: [
        rawQuery,
        nfkcQuery,
        nfkcQuery,
        prefix,
        prefix,
        pattern,
        nfkcPattern,
        nfkcPattern,
        limit * 2,
      ],
    }),
  ]);

  const penLinks = await loadPenProfileSlugs(
    client,
    penRows.map((row) => readString(row, "slug")),
  );

  const candidates: RankedAuthorCandidate[] = [];
  const matchedAccountSlugs = new Set<string>();

  for (const row of accountRows) {
    const profileSlug = readString(row, "public_profile_slug");
    if (!PROFILE_SLUG.test(profileSlug)) continue;
    matchedAccountSlugs.add(profileSlug);
    const nickname = formatVisibleDisplayName(
      readString(row, "profile_nickname"),
      `@${profileSlug}`,
    );
    const bio = readString(row, "profile_bio_markdown") || readString(row, "profile_signature");
    const extraPens = parseJsonStringArray(row["public_pens_json"])
      .map((p) => p.trim())
      .filter(
        (p) =>
          p.length > 0 &&
          p.toLowerCase() !== nickname.toLowerCase() &&
          formatVisibleDisplayName(p, "") !== "",
      );
    const subtitleMeta =
      extraPens.length > 0
        ? `@${profileSlug} · 笔名：${extraPens.slice(0, 3).join("、")}`
        : `@${profileSlug}`;
    candidates.push({
      rank: readNumber(row, "match_rank"),
      source: "account",
      profileSlug,
      matchedDisplayName: true,
      hit: {
        group: "authors",
        title: nickname,
        href: `/authors/${profileSlug}`,
        subtitleMeta,
        trackVariant: null,
        isSpoilerZone: false,
        excerptSegments: toExcerptSegments(bio, raw, nickname),
      },
    });
  }

  for (const row of penRows) {
    const rawName = readString(row, "display_name");
    const name = formatVisibleDisplayName(rawName);
    const bio = readString(row, "bio_markdown");
    const penSlug = readString(row, "slug");
    const profileSlug = penLinks.get(penSlug) ?? null;
    const workSlug = readString(row, "public_work_slug");
    const href =
      profileSlug !== null
        ? `/authors/${profileSlug}`
        : workSlug.length > 0
          ? `/works/${workSlug}`
          : null;
    if (href === null) continue;
    const rawLower = rawName.toLowerCase();
    const matchedDisplayName = rawLower.includes(queryLower) || rawLower.includes(queryNfkcLower);
    // Avoid duplicate row when the account itself already matched via its homepage slug
    // and this pen only matched the identical slug string.
    if (profileSlug !== null && matchedAccountSlugs.has(profileSlug) && !matchedDisplayName) {
      continue;
    }
    const ownerNickname = readNullableString(row, "owner_nickname");
    const subtitleMeta =
      profileSlug !== null && ownerNickname && ownerNickname.toLowerCase() !== name.toLowerCase()
        ? `主页：${formatVisibleDisplayName(ownerNickname, `@${profileSlug}`)} · @${profileSlug}`
        : `@${profileSlug ?? penSlug}`;
    candidates.push({
      rank: readNumber(row, "match_rank"),
      source: "pen",
      profileSlug,
      matchedDisplayName,
      hit: {
        group: "authors",
        title: name,
        href,
        subtitleMeta,
        trackVariant: null,
        isSpoilerZone: false,
        excerptSegments: toExcerptSegments(bio, raw, name),
      },
    });
  }

  candidates.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    if (a.source !== b.source) return a.source === "account" ? -1 : 1;
    return a.hit.title.localeCompare(b.hit.title, "zh-Hans-CN");
  });

  // Deduplicate identical (href, title) pairs (e.g. account nickname equals pen display_name)
  const seenHrefTitle = new Set<string>();
  const hits: SearchHitDto[] = [];
  for (const candidate of candidates) {
    const dedupKey = `${candidate.hit.href}::${candidate.hit.title.toLowerCase()}`;
    if (seenHrefTitle.has(dedupKey)) continue;
    seenHrefTitle.add(dedupKey);
    hits.push(candidate.hit);
    if (hits.length >= limit) break;
  }
  return hits;
}

async function searchReviewsGroup(
  candidates: () => Promise<string>,
  client: LibsqlClient,
  actor: SessionActor | null,
  raw: string,
  limit: number,
): Promise<SearchHitDto[]> {
  const workScope =
    actor === null ? "w.visibility = 'published'" : "w.visibility IN ('published', 'members_only')";
  // The submission owns the relation. A stale public index cannot authorize a
  // reviewed work or associate the excerpt with a different work.
  const normalized = normalizeSearchQuery(raw);
  const pattern = likePattern(normalized);
  const rows = await runDocumentGroup(
    candidates,
    client,
    raw,
    ["w.title", "COALESCE(u.profile_nickname,r.judge_display_name)"],
    limit,
    (match) => ({
      sql: `SELECT sd.entity_id, sd.plain_excerpt_text, sd.is_spoiler_zone,
                 COALESCE(u.profile_nickname,r.judge_display_name) AS judge_display_name, e.slug AS event_slug,
                 w.title AS work_title, w.slug AS work_slug, et.slug AS track_slug,
                 CASE
                   WHEN w.title IS NOT NULL AND LOWER(w.title) = LOWER(?) THEN 0
                   WHEN w.title IS NOT NULL AND LOWER(w.title) LIKE LOWER(?) ESCAPE '\\' THEN 1
                   WHEN LOWER(COALESCE(u.profile_nickname,r.judge_display_name,'')) LIKE LOWER(?) ESCAPE '\\' THEN 2
                   ELSE 3
                 END AS match_rank
            FROM ${DOCUMENT_SOURCE}
            JOIN reviews r ON r.id = sd.entity_id AND r.deleted_at IS NULL
            JOIN events e ON e.id = r.event_id AND e.taken_down_at IS NULL
            LEFT JOIN users u ON r.as_self=1 AND u.id=r.reviewer_user_id AND u.status='active' AND u.is_active=1
            JOIN event_tracks et ON et.id=r.track_id AND et.event_id=r.event_id
            LEFT JOIN event_submissions es ON es.id = r.submission_id AND es.event_id = r.event_id
            LEFT JOIN works w ON w.id = es.work_id
           WHERE sd.doc_type = 'review'
             AND ${documentVisibilityClause(actor)}
             AND (
               (r.submission_id IS NULL AND sd.related_work_id IS NULL)
               OR (${workScope} AND (sd.related_work_id IS NULL OR sd.related_work_id = w.id))
             )
             AND (r.submission_id IS NULL OR es.track_id=r.track_id)
             AND ${match.sql}
           ORDER BY match_rank ASC, r.created_at DESC, r.id ASC
           LIMIT ?`,
      args: [normalized, pattern, pattern, ...match.args, limit],
    }),
  );

  return finalizeHits(
    rows.map((row): SearchHitDto => {
      const workTitle = readNullableString(row, "work_title");
      const judge = readNullableString(row, "judge_display_name");
      const title = workTitle ?? "评议";
      const eventSlug = readString(row, "event_slug");
      const workSlug = readNullableString(row, "work_slug");
      return {
        group: "reviews",
        title,
        href: `/reviews/${encodeURIComponent(eventSlug)}?track=${encodeURIComponent(readString(row, "track_slug"))}${workSlug ? `&work=${encodeURIComponent(workSlug)}` : ""}#review-${encodeURIComponent(readString(row, "entity_id"))}`,
        subtitleMeta: judge === null ? "评议" : `评议 · ${judge}`,
        trackVariant: null,
        isSpoilerZone: readNumber(row, "is_spoiler_zone") === 1,
        excerptSegments: toExcerptSegments(readString(row, "plain_excerpt_text"), raw, title),
      };
    }),
    limit,
  );
}

async function searchEssaysGroup(
  candidates: () => Promise<string>,
  client: LibsqlClient,
  actor: SessionActor | null,
  raw: string,
  limit: number,
): Promise<SearchHitDto[]> {
  const essayScope =
    actor === null ? "e.visibility = 'public'" : "e.visibility IN ('public', 'members_only')";
  const normalized = normalizeSearchQuery(raw);
  const pattern = likePattern(normalized);
  const rows = await runDocumentGroup(
    candidates,
    client,
    raw,
    ["e.title", "b.title"],
    limit,
    (match) => ({
      sql: `SELECT sd.entity_id, sd.plain_excerpt_text, e.title AS essay_title,
                 b.slug AS book_slug, b.title AS book_title,
                 a.display_name AS author_display,
                 CASE
                   WHEN LOWER(e.title) = LOWER(?) THEN 0
                   WHEN LOWER(e.title) LIKE LOWER(?) ESCAPE '\\' THEN 1
                   WHEN LOWER(b.title) LIKE LOWER(?) ESCAPE '\\' THEN 2
                   ELSE 3
                 END AS match_rank
            FROM ${DOCUMENT_SOURCE}
            JOIN reading_essays e ON e.id = sd.entity_id
            JOIN reading_books b ON b.id = e.book_id
            LEFT JOIN authors a ON a.id = e.author_id AND a.claimed_by_user_id IS NOT NULL
           WHERE sd.doc_type = 'essay'
             AND ${readingPublicSql()}
             AND ${essayScope}
             AND ${documentVisibilityClause(actor)}
             AND ${match.sql}
           ORDER BY match_rank ASC, e.created_at DESC, e.id ASC
           LIMIT ?`,
      args: [normalized, pattern, pattern, ...match.args, limit],
    }),
  );

  return finalizeHits(
    rows.map((row): SearchHitDto => {
      const title = readString(row, "essay_title");
      const bookTitle = readString(row, "book_title");
      const author = readNullableString(row, "author_display");
      return {
        group: "essays",
        title,
        href: `/reading/${readString(row, "book_slug")}/essays/${readString(row, "entity_id")}`,
        subtitleMeta: [bookTitle, author].filter((value) => value !== null).join(" · ") || null,
        trackVariant: null,
        isSpoilerZone: false,
        excerptSegments: toExcerptSegments(readString(row, "plain_excerpt_text"), raw, title),
      };
    }),
    limit,
  );
}

async function searchSalonGroup(
  candidates: () => Promise<string>,
  client: LibsqlClient,
  actor: SessionActor | null,
  raw: string,
  limit: number,
): Promise<SearchHitDto[]> {
  const salonScope =
    actor === null ? "p.visibility = 'public'" : "p.visibility IN ('public', 'members_only')";
  const workScope =
    actor?.status === "active"
      ? "w.visibility IN ('published', 'members_only')"
      : "w.visibility = 'published'";
  const quoteGateSql =
    actor === null
      ? `COALESCE(json_extract(p.source_ref_json, '$.d22AudienceRestricted'), 0) = 0
         AND COALESCE(json_extract(p.source_ref_json, '$.targetType'), '') <> 'book_chapter'`
      : `(
          COALESCE(json_extract(p.source_ref_json, '$.targetType'), '') <> 'book_chapter'
          OR EXISTS (
            SELECT 1 FROM reading_books b
            LEFT JOIN reading_enrollments enr ON enr.book_id = b.id AND enr.user_id = ?
             WHERE b.deleted_at IS NULL
               AND (
                 (json_extract(p.source_ref_json, '$.bookId') IS NOT NULL AND b.id = CAST(json_extract(p.source_ref_json, '$.bookId') AS TEXT))
                 OR (json_extract(p.source_ref_json, '$.bookId') IS NULL AND b.slug = CAST(json_extract(p.source_ref_json, '$.bookSlug') AS TEXT))
               )
               AND CAST(json_extract(p.source_ref_json, '$.chapterIndex') AS INTEGER) >= 1
               AND ${READING_GATE_SQL}
          )
        )`;
  const normalized = normalizeSearchQuery(raw);
  const pattern = likePattern(normalized);
  const restrictedQuoteSql = `(CASE WHEN json_valid(p.source_ref_json)
    THEN COALESCE(json_extract(p.source_ref_json, '$.d22AudienceRestricted'), 0) = 1
    ELSE 0 END)`;
  const displayExpr = `CASE WHEN ${restrictedQuoteSql} THEN p.display_name WHEN p.author_id IS NOT NULL THEN a.display_name ELSE COALESCE(NULLIF(trim(u.profile_nickname), ''), '成员') END`;
  const rows = await runDocumentMatch(candidates, raw, ["p.title", displayExpr], async (match) => {
    const visible: Row[] = [];
    let cursor: SqlArg[] = [];
    while (visible.length < limit) {
      // Keep the normal lookup small, but refill in batches even for a one-hit search.
      const pageSize = cursor.length ? SEARCH_GROUP_MAX_LIMIT : limit;
      const page = await executeGroup(client, {
        sql: `SELECT sd.entity_id, sd.plain_excerpt_text,
                   p.channel, p.title AS post_title, p.created_at, p.last_activity_at,
                   p.source_work_id, w.slug AS source_work_slug, p.source_ref_json,
                 ${displayExpr} AS display_name,
                 CASE
                   WHEN p.title IS NOT NULL AND LOWER(p.title) = LOWER(?) THEN 0
                   WHEN p.title IS NOT NULL AND LOWER(p.title) LIKE LOWER(?) ESCAPE '\\' THEN 1
                   WHEN LOWER(${displayExpr}) LIKE LOWER(?) ESCAPE '\\' THEN 2
                   ELSE 3
                 END AS match_rank
            FROM ${DOCUMENT_SOURCE}
            JOIN salon_posts p ON p.id = sd.entity_id AND p.deleted_at IS NULL
            LEFT JOIN works w ON w.id = p.source_work_id
            LEFT JOIN authors a ON a.id=p.author_id AND a.claimed_by_user_id IS NOT NULL
            LEFT JOIN users u
              ON p.author_id IS NULL
             AND NOT ${restrictedQuoteSql}
             AND p.user_id = u.id
             AND u.status = 'active'
             AND u.is_active = 1
           WHERE sd.doc_type = 'salon'
             AND ${salonScope}
             AND (p.source_work_id IS NULL OR ${workScope})
             AND (p.source_ref_json IS NULL OR CASE WHEN json_valid(p.source_ref_json) THEN
               (p.source_work_id IS NOT NULL OR COALESCE(json_extract(p.source_ref_json, '$.targetType'), '') NOT IN ('work', 'work_chapter'))
               AND ${quoteGateSql}
               ELSE 0 END)
             AND ${documentVisibilityClause(actor)}
             AND ${match.sql}
              ${
                cursor.length
                  ? `AND (match_rank > ? OR (match_rank = ? AND
                (p.last_activity_at < ? OR (p.last_activity_at = ? AND p.id > ?))))`
                  : ""
              }
           ORDER BY match_rank ASC, p.last_activity_at DESC, p.id ASC
           LIMIT ?`,
        args: [
          normalized,
          pattern,
          pattern,
          ...(actor === null ? [] : [actor.id]),
          ...match.args,
          ...cursor,
          pageSize,
        ],
      });
      visible.push(...(await filterVisibleSalonQuotes(client, page, "entity_id", actor)));
      const last = page.at(-1);
      if (!last || page.length < pageSize) break;
      const rank = Number(last["match_rank"]);
      const activity = readString(last, "last_activity_at");
      cursor = [rank, rank, activity, activity, readString(last, "entity_id")];
    }
    return visible.slice(0, limit);
  });

  return finalizeHits(
    rows.map((row): SearchHitDto => {
      const title = readString(row, "post_title");
      const channel = readString(row, "channel");
      const displayName = readNullableString(row, "display_name");
      return {
        group: "salon",
        title,
        href:
          channel === "threads"
            ? `/salon/threads/${readString(row, "entity_id")}`
            : salonNoteHref(readString(row, "entity_id"), readString(row, "created_at")),
        subtitleMeta: channel === "threads" ? "讨论" : displayName,
        trackVariant: null,
        isSpoilerZone: false,
        excerptSegments: toExcerptSegments(readString(row, "plain_excerpt_text"), raw, title),
      };
    }),
    limit,
  );
}

async function searchBookChaptersGroup(
  candidates: () => Promise<string>,
  client: LibsqlClient,
  actor: SessionActor | null,
  raw: string,
  limit: number,
): Promise<SearchHitDto[]> {
  if (actor === null) return [];
  const normalized = normalizeSearchQuery(raw);
  const pattern = likePattern(normalized);
  const rows = await runDocumentGroup(
    candidates,
    client,
    raw,
    ["c.title", "b.title"],
    limit,
    (match) => ({
      sql: `SELECT sd.entity_id, sd.plain_excerpt_text,
                 c.chapter_index, c.title AS chapter_title,
                 b.slug AS book_slug, b.title AS book_title,
                 CASE
                   WHEN LOWER(b.title) = LOWER(?) OR LOWER(c.title) = LOWER(?) THEN 0
                   WHEN LOWER(c.title) LIKE LOWER(?) ESCAPE '\\' OR LOWER(b.title) LIKE LOWER(?) ESCAPE '\\' THEN 1
                   ELSE 2
                 END AS match_rank
            FROM ${DOCUMENT_SOURCE}
            JOIN reading_chapters c ON c.id = sd.entity_id
            JOIN reading_books b ON b.id = c.book_id
            LEFT JOIN reading_enrollments enr
              ON enr.book_id = b.id AND enr.user_id = ?
           WHERE sd.doc_type = 'book_chapter'
             AND b.deleted_at IS NULL
             AND (b.total_chapters <= 0 OR c.chapter_index <= b.total_chapters)
             AND ${READING_GATE_SQL}
             AND ${documentVisibilityClause(actor)}
             AND ${match.sql}
           ORDER BY match_rank ASC, b.created_at DESC, b.id ASC, c.chapter_index ASC
           LIMIT ?`,
      args: [normalized, normalized, pattern, pattern, actor.id, ...match.args, limit],
    }),
  );

  return finalizeHits(
    rows.map((row): SearchHitDto => {
      const bookTitle = readString(row, "book_title");
      const chapterTitle = readString(row, "chapter_title");
      const chapterIndex = readNumber(row, "chapter_index");
      return {
        group: "book_chapters",
        title: bookTitle,
        href: `/reading/${readString(row, "book_slug")}#chapter-${chapterIndex}`,
        subtitleMeta: `第 ${chapterIndex} 章 · ${chapterTitle}`,
        trackVariant: null,
        isSpoilerZone: false,
        excerptSegments: toExcerptSegments(readString(row, "plain_excerpt_text"), raw, bookTitle),
      };
    }),
    limit,
  );
}

export function emptySearchGroups(): SearchGroupMap {
  return {
    works: [],
    authors: [],
    reviews: [],
    essays: [],
    salon: [],
    book_chapters: [],
  };
}

/** The 6 public groups. `lore` is deliberately absent (D73/I-09). */
export async function searchPublicGroups(
  client: LibsqlClient,
  actor: SessionActor | null,
  rawQuery: string,
  limitPerGroup = SEARCH_HITS_PER_GROUP,
  scope: "all" | "works" = "all",
): Promise<SearchGroupMap> {
  const query = normalizeRawSearchQuery(rawQuery);
  if (query.length === 0) return emptySearchGroups();
  const limit = Math.max(1, Math.min(limitPerGroup, SEARCH_GROUP_MAX_LIMIT));
  let literal: Promise<string> | undefined;
  const candidates = () => (literal ??= literalCandidateIds(client, query));
  const worksPromise = searchWorksGroup(candidates, client, actor, query, limit);
  if (scope === "works") return { ...emptySearchGroups(), works: await worksPromise };
  const [works, authors, reviews, essays, salon, bookChapters] = await Promise.all([
    worksPromise,
    searchAuthorsGroup(client, query, limit),
    searchReviewsGroup(candidates, client, actor, query, limit),
    searchEssaysGroup(candidates, client, actor, query, limit),
    searchSalonGroup(candidates, client, actor, query, limit),
    searchBookChaptersGroup(candidates, client, actor, query, limit),
  ]);
  return {
    works,
    authors,
    reviews,
    essays,
    salon,
    book_chapters: bookChapters,
  };
}

/**
 * The owner-only `my_bubbles` group. Margin bubbles are not part of the public
 * search_documents index, so this group always uses the escaped LIKE branch and
 * still honours the work/reading-room visibility gates.
 */
export async function searchMyBubbles(
  client: LibsqlClient,
  actor: SessionActor | null,
  rawQuery: string,
  limit = SEARCH_HITS_PER_GROUP,
): Promise<readonly SearchHitDto[]> {
  const query = normalizeRawSearchQuery(rawQuery);
  if (actor === null || query.length === 0) return [];
  const pattern = likePattern(query);
  if (pattern === "%%") return [];
  const rows = await executeGroup(client, {
    sql: `SELECT mb.id, mb.target_type, mb.note_text, mb.quote_exact,
                 w.slug AS work_slug, w.title AS work_title,
                 wc.slug AS chapter_slug, wc.title AS chapter_title,
                 w2.slug AS chapter_work_slug, w2.title AS chapter_work_title,
                 c.chapter_index, c.title AS book_chapter_title,
                 b.slug AS book_slug, b.title AS book_title, b.total_chapters
            FROM margin_bubbles mb
            LEFT JOIN works w
              ON mb.target_type = 'work' AND w.id = mb.target_id
            LEFT JOIN work_chapters wc
              ON mb.target_type = 'work_chapter' AND wc.id = mb.target_id
            LEFT JOIN works w2 ON w2.id = wc.work_id
            LEFT JOIN reading_chapters c
              ON mb.target_type = 'book_chapter' AND c.id = mb.target_id
            LEFT JOIN reading_books b ON b.id = c.book_id
            LEFT JOIN reading_enrollments enr
              ON enr.book_id = b.id AND enr.user_id = ?
           WHERE (mb.user_id = ? OR (mb.visibility <> 'private_self' AND mb.author_id IN (
                    SELECT id FROM authors WHERE claimed_by_user_id = ?
                  )))
             AND (
               (mb.target_type = 'work' AND w.visibility IN ('published', 'members_only'))
               OR (mb.target_type = 'work_chapter'
                   AND wc.visibility IN ('published', 'members_only')
                   AND w2.structure_mode='multi_chapter' AND w2.visibility IN ('published', 'members_only'))
               OR (mb.target_type = 'book_chapter'
                   AND b.deleted_at IS NULL
                   AND ${READING_GATE_SQL})
             )
             AND (
               mb.note_text LIKE ? ESCAPE '\\'
               OR mb.quote_exact LIKE ? ESCAPE '\\'
               OR COALESCE(w.title, wc.title, b.title, '') LIKE ? ESCAPE '\\'
             )
           ORDER BY mb.updated_at DESC, mb.id ASC
           LIMIT ?`,
    args: [actor.id, actor.id, actor.id, pattern, pattern, pattern, limit],
  });

  return finalizeHits(
    rows.map((row): SearchHitDto => {
      const targetType = readString(row, "target_type");
      const bubbleId = readString(row, "id");
      const note = readString(row, "note_text");
      const quote = readString(row, "quote_exact");
      if (targetType === "work") {
        const title = readString(row, "work_title");
        return {
          group: "my_bubbles",
          title,
          href: `/works/${readString(row, "work_slug")}#bubble-${bubbleId}`,
          subtitleMeta: "我的气泡",
          trackVariant: null,
          isSpoilerZone: false,
          excerptSegments: toExcerptSegments(note.length > 0 ? note : quote, query, title),
        };
      }
      if (targetType === "work_chapter") {
        const title = readString(row, "chapter_work_title");
        const chapterTitle = readString(row, "chapter_title");
        return {
          group: "my_bubbles",
          title,
          href: `/works/${readString(row, "chapter_work_slug")}/${readString(row, "chapter_slug")}#bubble-${bubbleId}`,
          subtitleMeta: `我的气泡 · ${chapterTitle}`,
          trackVariant: null,
          isSpoilerZone: false,
          excerptSegments: toExcerptSegments(note.length > 0 ? note : quote, query, title),
        };
      }
      const bookTitle = readString(row, "book_title");
      const chapterIndex = readNumber(row, "chapter_index");
      const totalChapters = readNumber(row, "total_chapters");
      const bookPath = `/reading/${readString(row, "book_slug")}`;
      const path =
        totalChapters > 0 && chapterIndex > totalChapters
          ? `${bookPath}/${chapterIndex}`
          : bookPath;
      return {
        group: "my_bubbles",
        title: bookTitle,
        href: `${path}#bubble-${bubbleId}`,
        subtitleMeta: `我的气泡 · 第 ${chapterIndex} 章`,
        trackVariant: null,
        isSpoilerZone: false,
        excerptSegments: toExcerptSegments(note.length > 0 ? note : quote, query, bookTitle),
      };
    }),
    limit,
  );
}
