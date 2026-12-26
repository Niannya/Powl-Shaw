/**
 * `/home` editorial discovery query (`09 §2.2`, `D69`, `D72`).
 *
 * Aggregates only what the V6 home shell renders: the current cover event,
 * the latest twelve published works with signed bylines and motif tags, the
 * "历年破晓" chronicle rails, pinned/recent public bulletins and the frozen
 * founding year. There is intentionally no total-work or total-review count.
 */
import { createHash } from "node:crypto";
import { cacheLife, cacheTag } from "next/cache";
import { connection } from "next/server";

import {
  FOUNDED_YEAR,
  formatVisibleDisplayName,
  isTrackVariant,
  toPublicBulletinDto,
  toWorkIndexListEntryDto,
  type BulletinRow,
  type EventRow,
  type HomeCoverViewDto,
  type HomePageViewDto,
  type HomeRecentCommentDto,
  type PublicWorkBylinesDto,
  type TrackVariant,
  type WorkIndexItemDto,
  type WorkRow,
} from "@powlshaw/contracts";

import type { LibsqlClient } from "../../../../../packages/db/src/client";
import { SITE_COPY } from "../../config/site-copy";
import { getDatabase } from "../db/index.ts";
import { ELIGIBLE_REVIEW_PREDICATE_SQL } from "../reviews/queries.ts";
import {
  isoDay,
  readNumber,
  readNullableNumber,
  readNullableString,
  readString,
  safeBylines,
  toEventRow,
  toWorkRow,
} from "../works/adjacent.ts";
import { publicCommentRef } from "../works/comments.ts";
import { loadWorkCreditsByWorkIds, type WorkCredit } from "../works/credits.ts";
import { isPublicWorkSlug } from "../works/ids.ts";
import { filterVisibleSalonQuotes, salonNoteHref } from "./salon.ts";
import { loadPublicWorkTags } from "./search-directory.ts";

type RowRecord = Record<string, unknown>;

const RECENT_WORK_LIMIT = 12;
const RECENT_COMMENTS_LIMIT = 8;
const RECENT_COMMENTS_FETCH_LIMIT = 24;
const RECENT_COMMENT_EXCERPT_CHARS = 72;
const RECENT_WORK_COLUMNS =
  "w.id, w.slug, w.title, w.subtitle_hook, w.motif_tag, w.word_count, w.visibility, w.initial_published_at, w.created_at";
const BULLETIN_LIMIT = 5;
const COVER_KEYWORD_LIMIT = 6;
const FEATURED_EVENT_KEY = "home.featured_event_id";

const HEIMU_SPOILER_PATTERN = /ps-block-heimu|data-heimu|\|\|[\s\S]*?\|\||%%[\s\S]*?%%/i;

function hasSpoilerSql(column: string): string {
  return `(${column} LIKE '%ps-block-heimu%' OR ${column} LIKE '%data-heimu%' OR ${column} LIKE '%||%||%' OR ${column} GLOB '*%%*%%*')`;
}

function decodeBasicEntities(value: string): string {
  return value
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (match, code) => {
      const parsed = Number.parseInt(code, 10);
      return Number.isInteger(parsed) && parsed > 0 && parsed <= 0x10ffff
        ? String.fromCodePoint(parsed)
        : match;
    })
    .replace(/&amp;/gi, "&");
}

function toPlainCommentExcerpt(raw: string, limit = RECENT_COMMENT_EXCERPT_CHARS): string {
  if (!raw) return "";
  const stripped = raw
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/?(?:p|div|br|li|blockquote|h[1-6])\b[^>]*>/gi, " ")
    .replace(/<[^>]*>/g, "");
  const normalized = decodeBasicEntities(stripped).replace(/\s+/g, " ").trim();
  if (!normalized || HEIMU_SPOILER_PATTERN.test(normalized)) return "";
  const chars = Array.from(normalized);
  if (chars.length <= limit) return normalized;
  return `${chars
    .slice(0, limit - 1)
    .join("")
    .trimEnd()}…`;
}

function sanitizeHomeAuthorLabel(raw: string, fallback = "匿名读者"): string {
  const cleaned = formatVisibleDisplayName(raw, fallback);
  return cleaned.trim() || fallback;
}

const placeholders = (count: number): string => Array.from({ length: count }, () => "?").join(",");

function toBulletinRow(row: RowRecord): BulletinRow {
  return {
    id: readString(row, "id"),
    body_md: readString(row, "body_md"),
    body_html: readString(row, "body_html"),
    detail_markdown: readNullableString(row, "detail_markdown"),
    detail_html: readNullableString(row, "detail_html"),
    author_user_id: readString(row, "author_user_id"),
    is_pinned: readNumber(row, "is_pinned") === 1 ? 1 : 0,
    published_at: readString(row, "published_at"),
    created_at: readString(row, "created_at"),
  };
}

function readYear(value: string | null): number | null {
  if (value === null || value.length < 4) return null;
  const year = Number(value.slice(0, 4));
  return Number.isInteger(year) && year > 0 ? year : null;
}

async function readSettingJson(client: LibsqlClient, key: string): Promise<unknown> {
  const result = await client.execute({
    sql: "SELECT value_json FROM site_settings WHERE key = ? LIMIT 1",
    args: [key],
  });
  const raw = result.rows[0]?.["value_json"];
  if (typeof raw !== "string") return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

async function loadFeaturedEventId(client: LibsqlClient): Promise<string | null> {
  const raw = await readSettingJson(client, FEATURED_EVENT_KEY);
  return typeof raw === "string" && raw.length > 0 ? raw : null;
}

async function loadEventById(client: LibsqlClient, eventId: string): Promise<EventRow | null> {
  const result = await client.execute({
    sql: "SELECT * FROM events WHERE id = ? AND taken_down_at IS NULL LIMIT 1",
    args: [eventId],
  });
  const row = result.rows[0];
  return row === undefined ? null : toEventRow(row as RowRecord);
}

async function loadLatestMainEvent(client: LibsqlClient): Promise<EventRow | null> {
  const result = await client.execute({
    sql: `SELECT *
            FROM events
           WHERE taken_down_at IS NULL AND category = 'powlshaw_main'
           ORDER BY (status = 'archived' AND NOT EXISTS (
                      SELECT 1 FROM events peer
                       WHERE peer.category = 'powlshaw_main'
                         AND peer.edition_number = events.edition_number
                         AND peer.taken_down_at IS NULL AND peer.status <> 'archived'
                    )) ASC,
                    (edition_number IS NULL) ASC,
                    edition_number DESC,
                    sort_order ASC,
                    created_at DESC,
                    id DESC
           LIMIT 1`,
    args: [],
  });
  const row = result.rows[0];
  return row === undefined ? null : toEventRow(row as RowRecord);
}

async function loadLatestEvent(client: LibsqlClient): Promise<EventRow | null> {
  const result = await client.execute({
    sql: `SELECT * FROM events WHERE taken_down_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1`,
    args: [],
  });
  const row = result.rows[0];
  return row === undefined ? null : toEventRow(row as RowRecord);
}

/** Curator-selected submission keywords first; track names are the deterministic fallback. */
async function loadCoverKeywords(client: LibsqlClient, eventId: string): Promise<string[]> {
  const selected = await client.execute({
    sql: `SELECT DISTINCT CAST(je.value AS TEXT) AS keyword
            FROM event_submissions es
            JOIN works w ON w.id = es.work_id AND w.visibility='published'
            JOIN json_each(es.selected_keywords_json) AS je
           WHERE es.event_id = ?
             AND es.advancement_status <> 'withdrawn'
             AND je.type = 'text'
             AND trim(CAST(je.value AS TEXT)) <> ''
           ORDER BY je.value ASC
           LIMIT 24`,
    args: [eventId],
  });
  const keywords: string[] = [];
  const seen = new Set<string>();
  for (const row of selected.rows) {
    const keyword = readString(row as RowRecord, "keyword").trim();
    if (keyword.length === 0 || seen.has(keyword)) continue;
    seen.add(keyword);
    keywords.push(keyword);
    if (keywords.length >= COVER_KEYWORD_LIMIT) return keywords;
  }
  const tracks = await client.execute({
    sql: `SELECT name FROM event_tracks WHERE event_id = ? ORDER BY sort_order ASC, id ASC`,
    args: [eventId],
  });
  for (const row of tracks.rows) {
    const name = readString(row as RowRecord, "name").trim();
    if (name.length === 0 || seen.has(name)) continue;
    seen.add(name);
    keywords.push(name);
    if (keywords.length >= COVER_KEYWORD_LIMIT) break;
  }
  return keywords;
}

function buildOffseasonCover(nowMs: number): HomeCoverViewDto {
  return {
    kind: "offseason_archive",
    numeral: String(new Date(nowMs).getUTCFullYear()),
    heroImagePath: null,
    eyebrow: SITE_COPY.pages.home.offseasonEyebrow,
    title: SITE_COPY.pages.home.offseasonTitle,
    keywords: [],
    // Off-season: the archive rail replaces the live event entry point.
    links: [{ label: SITE_COPY.pages.home.enterDirectoryLink, href: "/powlshaw" }],
    eventSlug: null,
  };
}

function buildEventCover(event: EventRow, keywords: readonly string[]): HomeCoverViewDto {
  const isMain = event.category === "powlshaw_main";
  const edition = event.edition_number;
  const fallbackNumeral = readYear(event.created_at)?.toString() ?? "";
  const numeral =
    event.cover_numeral !== null && event.cover_numeral.length > 0
      ? event.cover_numeral
      : edition !== null
        ? String(edition).padStart(2, "0")
        : fallbackNumeral;
  return {
    kind: isMain ? "main_event" : "special_event",
    numeral,
    heroImagePath: null,
    eyebrow: isMain
      ? SITE_COPY.pages.home.mainEventEyebrow
      : SITE_COPY.pages.home.specialEventEyebrow,
    title: event.title,
    keywords,
    links: [
      {
        label: SITE_COPY.pages.home.enterDirectoryLink,
        href: isMain ? "/powlshaw" : "/events",
      },
      {
        label: SITE_COPY.pages.home.enterReviewsLink,
        href: `/reviews/${event.slug}`,
      },
    ],
    eventSlug: event.slug,
  };
}

interface WorkEventSummary {
  readonly eventSlug: string;
  readonly eventTitle: string;
  readonly editionNumber: number | null;
  readonly roundCode: string | null;
  readonly trackVariant: TrackVariant;
  readonly trackName: string | null;
  readonly advancementStatus: string;
}

/** Newest event submission per work; mirrors the author-profile projector feed. */
async function loadLatestEventsByWorkIds(
  client: LibsqlClient,
  workIds: readonly string[],
): Promise<Map<string, WorkEventSummary>> {
  const map = new Map<string, WorkEventSummary>();
  if (workIds.length === 0) return map;
  const result = await client.execute({
    sql: `SELECT work_id, event_slug, event_title, edition_number, round_code,
                 track_variant, track_name, advancement_status
            FROM (
              SELECT es.work_id AS work_id,
                     e.slug AS event_slug,
                     e.title AS event_title,
                     e.edition_number AS edition_number,
                     e.round_code AS round_code,
                     t.track_variant AS track_variant,
                     t.name AS track_name,
                     es.advancement_status AS advancement_status,
                     ROW_NUMBER() OVER (
                       PARTITION BY es.work_id
                       ORDER BY e.created_at DESC, e.id DESC
                     ) AS row_number
                FROM event_submissions es
                JOIN events e ON e.id = es.event_id AND e.taken_down_at IS NULL AND es.advancement_status <> 'withdrawn'
                LEFT JOIN event_tracks t ON t.id = es.track_id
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
      advancementStatus: readString(record, "advancement_status"),
    });
  }
  return map;
}

function mapRecentWorks(
  works: readonly WorkRow[],
  creditsByWork: Map<string, WorkCredit[]>,
  events: Map<string, WorkEventSummary>,
  tagsByWork: Map<string, string[]>,
): WorkIndexItemDto[] {
  const items: WorkIndexItemDto[] = [];
  for (const work of works) {
    const credits = creditsByWork.get(work.id) ?? [];
    const bylines: PublicWorkBylinesDto = safeBylines(work, credits);
    const event = events.get(work.id);
    const entry = toWorkIndexListEntryDto({
      indexLabel: String(items.length + 1).padStart(2, "0"),
      work,
      bylines,
      trackVariant: event?.trackVariant ?? "literary",
      trackName: event?.trackName ?? null,
      publishedDateLabel: isoDay(work.initial_published_at),
      isFinalist: event?.advancementStatus === "finalist",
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
      tags: tagsByWork.get(work.id) ?? [],
    });
    if (entry !== null && "slug" in entry) items.push(entry);
  }
  return items;
}

async function loadRecentWorks(client: LibsqlClient): Promise<WorkIndexItemDto[]> {
  const result = await client.execute({
    sql: `SELECT ${RECENT_WORK_COLUMNS}
            FROM works w INDEXED BY idx_works_recent_public
           WHERE w.visibility = 'published'
           ORDER BY w.initial_published_at DESC, w.created_at DESC, w.id ASC
           LIMIT ?`,
    args: [RECENT_WORK_LIMIT],
  });
  const works = result.rows.map((row) => toWorkRow(row as RowRecord));
  const workIds = works.map((work) => work.id);
  const [creditsByWork, events, tagsByWork] = await Promise.all([
    loadWorkCreditsByWorkIds(client, workIds),
    loadLatestEventsByWorkIds(client, workIds),
    loadPublicWorkTags(client, workIds),
  ]);
  return mapRecentWorks(works, creditsByWork, events, tagsByWork);
}

async function loadChronicleEditions(
  client: LibsqlClient,
): Promise<HomePageViewDto["chronicleEditions"]> {
  const result = await client.execute({
    sql: `SELECT edition_number, title, created_at
            FROM events
           WHERE taken_down_at IS NULL AND status='archived' AND category = 'powlshaw_main' AND edition_number IS NOT NULL
             AND NOT EXISTS(SELECT 1 FROM events peer WHERE peer.category='powlshaw_main' AND peer.edition_number=events.edition_number AND peer.status<>'archived' AND peer.taken_down_at IS NULL)
           ORDER BY edition_number ASC, created_at ASC, id ASC`,
    args: [],
  });
  const seen = new Set<number>();
  const editions: Array<HomePageViewDto["chronicleEditions"][number]> = [];
  for (const row of result.rows) {
    const record = row as RowRecord;
    const editionNumber = readNullableNumber(record, "edition_number");
    if (editionNumber === null || seen.has(editionNumber)) continue;
    seen.add(editionNumber);
    editions.push({
      editionNumber,
      title: readString(record, "title"),
      href: "/powlshaw",
      year: readYear(readString(record, "created_at")) ?? 0,
    });
  }
  return editions;
}

async function loadChronicleSpecialYears(
  client: LibsqlClient,
): Promise<HomePageViewDto["chronicleSpecialYears"]> {
  const result = await client.execute({
    sql: `SELECT substr(COALESCE(writing_deadline_at, created_at), 1, 4) AS event_year,
                 COUNT(*) AS event_count
            FROM events
           WHERE category = 'special_event' AND status='archived' AND taken_down_at IS NULL
             AND COALESCE(writing_deadline_at, created_at) IS NOT NULL
           GROUP BY event_year
           ORDER BY event_year DESC`,
    args: [],
  });
  const years: Array<HomePageViewDto["chronicleSpecialYears"][number]> = [];
  for (const row of result.rows) {
    const record = row as RowRecord;
    const year = Number(record["event_year"]);
    if (!Number.isInteger(year) || year <= 0) continue;
    years.push({ year, eventCount: readNumber(record, "event_count"), href: "/events" });
  }
  return years;
}

// Walk only the ancestors of each candidate. UNION also terminates malformed cycles.
function safeParentsSql(
  table: "comments" | "salon_replies" | "review_postscripts",
  parent: string,
  content: string,
  alias: string,
): string {
  return `(${alias}.${parent} IS NULL OR NOT EXISTS (
    WITH RECURSIVE parents(id) AS (
      SELECT ${alias}.${parent}
      UNION
      SELECT a.${parent} FROM ${table} a JOIN parents ON a.id = parents.id
       WHERE a.${parent} IS NOT NULL
    )
    SELECT 1 FROM parents JOIN ${table} a ON a.id = parents.id
     WHERE ${table === "comments" ? "a.has_heimu_spoiler = 1 OR" : ""}
       ${hasSpoilerSql(`a.${content}`)}
  ))`;
}

// Keyset pagination fills the rail even when a whole batch contains unusable HTML.
type RecentCommentCandidate = HomeRecentCommentDto & { readonly threadReplyId?: string };

async function recentFrom(
  client: LibsqlClient,
  sql: string,
  alias: string,
  project: (row: RowRecord, excerpt: string) => RecentCommentCandidate | null,
  filterPage?: (rows: readonly RowRecord[]) => Promise<readonly RowRecord[]>,
): Promise<RecentCommentCandidate[]> {
  const items: RecentCommentCandidate[] = [];
  let cursor: string[] = [];
  while (items.length < RECENT_COMMENTS_LIMIT) {
    const result = await client.execute({
      sql: `${sql}
        ${cursor.length ? `AND (${alias}.created_at, ${alias}.id) < (?, ?)` : ""}
        ORDER BY ${alias}.created_at DESC, ${alias}.id DESC LIMIT ?`,
      args: [...cursor, RECENT_COMMENTS_FETCH_LIMIT],
    });
    const visibleRows = filterPage ? await filterPage(result.rows) : result.rows;
    for (const row of visibleRows) {
      const content = readString(row, "content");
      if (HEIMU_SPOILER_PATTERN.test(content)) continue;
      const excerpt = toPlainCommentExcerpt(content);
      if (!excerpt) continue;
      const item = project(row, excerpt);
      if (item) items.push(item);
      if (items.length === RECENT_COMMENTS_LIMIT) break;
    }
    const last = result.rows.at(-1);
    if (!last || result.rows.length < RECENT_COMMENTS_FETCH_LIMIT) break;
    cursor = [readString(last, "created_at"), readString(last, "id")];
  }
  return items;
}

export async function loadRecentComments(client: LibsqlClient): Promise<HomeRecentCommentDto[]> {
  const [work, salon, review] = await Promise.all([
    recentFrom(
      client,
      `SELECT c.id, c.content_html AS content, c.created_at,
                   CASE WHEN c.is_work_author_anon = 1 THEN '匿名作者'
                        WHEN c.author_id IS NOT NULL THEN a.display_name
                        ELSE u.profile_nickname END AS display_name,
                   w.slug AS work_slug, w.title AS work_title
              FROM comments c INDEXED BY idx_comments_created_live
              CROSS JOIN works w ON w.id = c.work_id
              LEFT JOIN users u ON c.author_id IS NULL AND u.id=c.user_id AND u.status='active' AND u.is_active=1
              LEFT JOIN authors a ON a.id=c.author_id AND a.claimed_by_user_id IS NOT NULL
             WHERE c.deleted_at IS NULL AND c.has_heimu_spoiler = 0
               AND w.visibility = 'published'
               AND ${safeParentsSql("comments", "parent_comment_id", "content_html", "c")}`,
      "c",
      (row, excerpt) => {
        const rawId = readString(row, "id");
        const slug = readString(row, "work_slug");
        const targetTitle = readString(row, "work_title").trim();
        if (!rawId || !isPublicWorkSlug(slug) || !targetTitle) return null;
        const ref = publicCommentRef(rawId);
        return {
          id: `work-${ref}`,
          source: "work",
          authorName: sanitizeHomeAuthorLabel(readString(row, "display_name")),
          excerpt,
          targetTitle,
          href: `/works/${encodeURIComponent(slug)}#comment-${ref}`,
          createdAt: readString(row, "created_at"),
        };
      },
    ),
    recentFrom(
      client,
      `SELECT r.id, r.post_id, r.content_html AS content, r.created_at,
                   CASE WHEN r.author_id IS NOT NULL THEN a.display_name ELSE u.profile_nickname END AS display_name,
                   p.channel, p.title, p.prefix_tag, p.created_at AS post_created_at,
              p.source_work_id, w.slug AS source_work_slug, p.source_ref_json
              FROM salon_replies r
              JOIN salon_posts p ON p.id = r.post_id
              LEFT JOIN works w ON w.id = p.source_work_id
              LEFT JOIN users u ON r.author_id IS NULL AND u.id=r.user_id AND u.status='active' AND u.is_active=1
              LEFT JOIN authors a ON a.id=r.author_id AND a.claimed_by_user_id IS NOT NULL
             WHERE p.deleted_at IS NULL AND p.visibility = 'public' AND p.is_collapsed = 0
               AND (p.source_ref_json IS NULL OR CASE WHEN json_valid(p.source_ref_json) THEN
                 COALESCE(json_extract(p.source_ref_json,'$.d22AudienceRestricted'),0) = 0
                 AND COALESCE(json_extract(p.source_ref_json,'$.targetType'),'') <> 'book_chapter'
                 AND (p.source_work_id IS NOT NULL OR COALESCE(json_extract(p.source_ref_json,'$.targetType'),'') NOT IN ('work','work_chapter'))
               ELSE 0 END)
               AND (p.source_work_id IS NULL OR w.visibility='published')
               AND NOT ${hasSpoilerSql("p.body_html")} AND NOT ${hasSpoilerSql("p.body_markdown")}
               AND ${safeParentsSql("salon_replies", "parent_reply_id", "content_html", "r")}`,
      "r",
      (row, excerpt) => {
        const rawId = readString(row, "id");
        const postId = readString(row, "post_id");
        if (!rawId || !postId) return null;
        const title = readString(row, "title").trim();
        if (HEIMU_SPOILER_PATTERN.test(title)) return null;
        const isThread = row["channel"] === "threads";
        return {
          id: `salon-${rawId}`,
          source: "salon",
          authorName: sanitizeHomeAuthorLabel(readString(row, "display_name")),
          excerpt,
          targetTitle: title || readString(row, "prefix_tag").trim() || "展厅随记",
          href: isThread
            ? `/salon/threads/${encodeURIComponent(postId)}`
            : salonNoteHref(postId, readString(row, "post_created_at")),
          ...(isThread ? { threadReplyId: rawId } : {}),
          createdAt: readString(row, "created_at"),
        };
      },
      (rows) => filterVisibleSalonQuotes(client, rows, "post_id"),
    ),
    // A postscript's stored alias is its only public identity, even for a signed-in reviewer;
    // omit unclaimed historical author pen names.
    recentFrom(
      client,
      `SELECT p.id, p.review_id, p.content_text AS content, p.created_at,
                   CASE WHEN p.author_id IS NOT NULL AND pa.claimed_by_user_id IS NULL
                        THEN '历史作者' ELSE p.display_alias END AS display_alias,
                   e.slug AS event_slug, e.title AS event_title,
                   et.slug AS track_slug, w.slug AS work_slug, w.title AS work_title
              FROM review_postscripts p
              LEFT JOIN authors pa ON pa.id = p.author_id
              JOIN reviews r ON r.id = p.review_id
              JOIN events e ON e.id = r.event_id AND e.taken_down_at IS NULL
              JOIN event_tracks et ON et.id = r.track_id
              LEFT JOIN event_submissions es ON es.id = r.submission_id
              LEFT JOIN works w ON w.id = es.work_id
             WHERE r.deleted_at IS NULL AND ${ELIGIBLE_REVIEW_PREDICATE_SQL}
               AND (r.submission_id IS NULL OR es.advancement_status <> 'withdrawn')
               AND NOT ${hasSpoilerSql("r.body_html")} AND NOT ${hasSpoilerSql("r.body_markdown")}
               AND ${safeParentsSql("review_postscripts", "parent_postscript_id", "content_text", "p")}`,
      "p",
      (row, excerpt) => {
        const rawId = readString(row, "id");
        const reviewId = readString(row, "review_id");
        const event = readString(row, "event_slug");
        const track = readString(row, "track_slug");
        const slug = readNullableString(row, "work_slug");
        if (!rawId || !reviewId || !event || !track || (slug !== null && !isPublicWorkSlug(slug)))
          return null;
        const workParam = slug ? `&work=${encodeURIComponent(slug)}` : "";
        return {
          id: `review-${rawId}`,
          source: "review",
          authorName: sanitizeHomeAuthorLabel(readString(row, "display_alias"), "评议人"),
          excerpt,
          targetTitle:
            readString(row, "work_title").trim() ||
            readString(row, "event_title").trim() ||
            "活动评议",
          href: `/reviews/${encodeURIComponent(event)}?track=${encodeURIComponent(track)}${workParam}#review-${encodeURIComponent(reviewId)}`,
          createdAt: readString(row, "created_at"),
        };
      },
    ),
  ]);
  const selected = [...work, ...salon, ...review]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
    .slice(0, RECENT_COMMENTS_LIMIT);
  const threadIds = selected.flatMap((item) => (item.threadReplyId ? [item.threadReplyId] : []));
  if (threadIds.length === 0) return selected;

  const result = await client.execute({
    sql: `SELECT r.id, (
            SELECT COUNT(*) FROM salon_replies prior
             WHERE prior.post_id = r.post_id AND (prior.created_at, prior.id) <= (r.created_at, r.id)
          ) AS floor_number
          FROM json_each(?) selected
          CROSS JOIN salon_replies r ON r.id = selected.value`,
    args: [JSON.stringify(threadIds)],
  });
  const floors = new Map(
    result.rows.map((row) => [readString(row, "id"), readNumber(row, "floor_number")]),
  );
  return selected.map(({ threadReplyId, ...item }) => {
    const floor = threadReplyId && floors.get(threadReplyId);
    return floor ? { ...item, href: `${item.href}#floor-${String(floor).padStart(2, "0")}` } : item;
  });
}

export interface PublicBulletinArchiveItem {
  readonly anchorId: string;
  readonly isChangelog: boolean;
  readonly bodyHtml: string;
  readonly detailHtml: string | null;
  readonly isPinned: boolean;
  readonly publishedAt: string;
}

export async function loadAllPublicBulletins(
  client: LibsqlClient,
  nowIso: string = new Date().toISOString(),
): Promise<PublicBulletinArchiveItem[]> {
  const result = await client.execute({
    sql: `SELECT id, body_html, detail_html, is_pinned, published_at FROM bulletins
           WHERE published_at <= ?
           ORDER BY is_pinned DESC, published_at DESC, id DESC`,
    args: [nowIso],
  });
  return result.rows.map((row) => {
    const id = readString(row, "id");
    const main = id === "bulletin-site-changelog";
    const detailHtml = readNullableString(row, "detail_html");
    return {
      anchorId: main
        ? "site-changelog"
        : "b-" + createHash("sha256").update(id).digest("hex").slice(0, 10),
      isChangelog: main || /<h3[^>]*>\s*v\d+\.\d+/i.test(detailHtml ?? ""),
      bodyHtml: readString(row, "body_html"),
      detailHtml,
      isPinned: readNumber(row, "is_pinned") === 1,
      publishedAt: readString(row, "published_at"),
    };
  });
}

async function getAllPublicBulletinsCached(): Promise<PublicBulletinArchiveItem[]> {
  "use cache";
  cacheLife("hours");
  cacheTag("home");
  return loadAllPublicBulletins((await getDatabase()).client);
}

export async function getAllPublicBulletins(): Promise<PublicBulletinArchiveItem[]> {
  await connection();
  return getAllPublicBulletinsCached();
}

async function loadBulletins(
  client: LibsqlClient,
  nowIso: string,
): Promise<HomePageViewDto["bulletins"]> {
  const result = await client.execute({
    sql: `SELECT * FROM bulletins
           WHERE published_at <= ?
           ORDER BY is_pinned DESC, published_at DESC, id DESC
           LIMIT ?`,
    args: [nowIso, BULLETIN_LIMIT],
  });
  return result.rows.map((row) => toPublicBulletinDto(toBulletinRow(row as RowRecord)));
}

async function loadCover(client: LibsqlClient, nowMs: number): Promise<HomeCoverViewDto> {
  const [featuredId, latestMain] = await Promise.all([
    loadFeaturedEventId(client),
    loadLatestMainEvent(client),
  ]);
  let event = featuredId === null ? null : await loadEventById(client, featuredId);
  event ??= latestMain;
  event ??= await loadLatestEvent(client);
  if (event === null) return buildOffseasonCover(nowMs);
  const keywords = await loadCoverKeywords(client, event.id);
  return buildEventCover(event, keywords);
}

/** Pure loader — tests call this with a migrated `:memory:` client. */
export async function loadHomePageData(
  client: LibsqlClient,
  nowMs: number = Date.now(),
): Promise<HomePageViewDto> {
  const [cover, recentWorks, recentComments, chronicleEditions, chronicleSpecialYears, bulletins] =
    await Promise.all([
      loadCover(client, nowMs),
      loadRecentWorks(client),
      loadRecentComments(client),
      loadChronicleEditions(client),
      loadChronicleSpecialYears(client),
      loadBulletins(client, new Date(nowMs).toISOString()),
    ]);
  return {
    cover,
    recentWorks,
    recentComments,
    chronicleEditions,
    chronicleSpecialYears,
    bulletins,
    colophon: { foundedYear: FOUNDED_YEAR },
  };
}

/** The cover and the archive rail share event invalidation. */
async function getHomePageDataCached(): Promise<HomePageViewDto> {
  "use cache";
  cacheLife("minutes");
  cacheTag("home");
  cacheTag("events-index", "public-profiles");
  const handle = await getDatabase();
  return loadHomePageData(handle.client);
}

/**
 * `/home` must be rendered per request: the CSP allows inline Flight/Turbopack
 * scripts of a static shell only through build-time hashes, and every ISR
 * regeneration rewrites the Flight `h` prefetch-hint bits plus any content that
 * changed, so a shell regenerated after deploy can never be hashed at build
 * time (see `docs/handoff/state-core.md`). Wrapping the cached query in
 * `connection()` opts the page out of static generation; the proxy then mints a
 * per-request nonce for it and the data cache keeps serving `'home'` revalidations.
 */
export async function getHomePageData(): Promise<HomePageViewDto> {
  await connection();
  return getHomePageDataCached();
}
