/**
 * `/home` editorial discovery query (`09 §2.2`, `D69`, `D72`).
 *
 * Aggregates only what the V6 home shell renders: the current cover event,
 * the latest twelve published works with signed bylines and motif tags, the
 * "历年破晓" chronicle rails, pinned/recent public bulletins and the frozen
 * founding year. There is intentionally no total-work or total-review count.
 */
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
import { loadPublicBadgesForRows } from "../auth/public-badges.ts";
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

const HEIMU_SPOILER_PATTERN = /ps-block-heimu|data-heimu|\|\|[^|\n]+\|\|/i;
const HEIMU_SPAN_BLOCK_PATTERN =
  /<span\b[^>]*(?:ps-block-heimu|data-heimu)[^>]*>[\s\S]*?<\/span>/gi;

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
    .replace(HEIMU_SPAN_BLOCK_PATTERN, " ")
    .replace(/\|\|[^|\n]+\|\|/g, " ")
    .replace(/<\/?(?:p|div|br|li|blockquote|h[1-6])\b[^>]*>/gi, " ")
    .replace(/<[^>]*>/g, "");
  const normalized = decodeBasicEntities(stripped).replace(/\s+/g, " ").trim();
  if (!normalized) return "";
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
    // Anonymous placeholder instead of dropping the row: an unrevealed co-author
    // must hide the name, not the work (D48 / `toWorkIndexListEntryDto`).
    const bylines: PublicWorkBylinesDto = safeBylines(work, credits);
    const event = events.get(work.id);
    const entry = toWorkIndexListEntryDto({
      indexLabel: String(items.length + 1).padStart(2, "0"),
      work,
      bylines,
      trackVariant: event?.trackVariant ?? "literary",
      trackName: event?.trackName ?? null,
      publishedDateLabel: bylines.kind === "anonymous" ? null : isoDay(work.initial_published_at),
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
            FROM works w
           WHERE w.visibility = 'published'
           ORDER BY (w.initial_published_at IS NULL) ASC,
                    w.initial_published_at DESC,
                    w.created_at DESC,
                    w.id ASC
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

async function loadRecentComments(client: LibsqlClient): Promise<HomeRecentCommentDto[]> {
  const [workRes, salonRes, reviewRes] = await Promise.all([
    client.execute({
      sql: `SELECT c.id, c.user_id, c.author_id, c.is_work_author_anon,
                   c.display_name, c.content_html, c.created_at,
                   w.slug AS work_slug, w.title AS work_title
              FROM comments c
              JOIN works w ON w.id = c.work_id
             WHERE c.deleted_at IS NULL
               AND c.has_heimu_spoiler = 0
               AND w.visibility = 'published'
               AND EXISTS (SELECT 1 FROM work_authors wa WHERE wa.work_id = w.id)
             ORDER BY c.created_at DESC, c.id DESC
             LIMIT ?`,
      args: [RECENT_COMMENTS_FETCH_LIMIT],
    }),
    client.execute({
      sql: `SELECT r.id, r.post_id, r.user_id, r.author_id, r.display_name,
                   r.content_html, r.created_at,
                   p.channel AS post_channel, p.title AS post_title,
                   p.prefix_tag AS post_prefix_tag, p.body_html AS post_body_html
              FROM salon_replies r
              JOIN salon_posts p ON p.id = r.post_id
             WHERE p.deleted_at IS NULL
               AND p.visibility = 'public'
               AND p.is_collapsed = 0
             ORDER BY r.created_at DESC, r.id DESC
             LIMIT ?`,
      args: [RECENT_COMMENTS_FETCH_LIMIT],
    }),
    client.execute({
      sql: `SELECT p.id, p.review_id, p.display_alias,
                   p.is_work_author, p.content_text, p.created_at,
                   e.slug AS event_slug, e.title AS event_title,
                   et.slug AS track_slug, w.slug AS work_slug, w.title AS work_title
              FROM review_postscripts p
              JOIN reviews r ON r.id = p.review_id
              JOIN events e ON e.id = r.event_id AND e.taken_down_at IS NULL
              JOIN event_tracks et ON et.id = r.track_id
              LEFT JOIN event_submissions es ON es.id = r.submission_id
              LEFT JOIN works w ON w.id = es.work_id
             WHERE r.deleted_at IS NULL
               AND ${ELIGIBLE_REVIEW_PREDICATE_SQL}
             ORDER BY p.created_at DESC, p.id DESC
             LIMIT ?`,
      args: [RECENT_COMMENTS_FETCH_LIMIT],
    }),
  ]);

  // Never resolve account badges for review postscripts so D85 temporary reviewer aliases stay isolated.
  const badgeRequests: Array<{
    key: string;
    userId: string | null;
    authorId: string | null;
    anonymous: boolean;
  }> = [];

  for (const row of workRes.rows) {
    const rec = row as RowRecord;
    const isAnon = readNumber(rec, "is_work_author_anon") === 1;
    badgeRequests.push({
      key: `w:${readString(rec, "id")}`,
      userId: readNullableString(rec, "user_id"),
      authorId: readNullableString(rec, "author_id"),
      anonymous: isAnon,
    });
  }
  for (const row of salonRes.rows) {
    const rec = row as RowRecord;
    badgeRequests.push({
      key: `s:${readString(rec, "id")}`,
      userId: readNullableString(rec, "user_id"),
      authorId: readNullableString(rec, "author_id"),
      anonymous: false,
    });
  }

  const badges = await loadPublicBadgesForRows(client, badgeRequests);
  const items: HomeRecentCommentDto[] = [];

  for (const row of workRes.rows) {
    const rec = row as RowRecord;
    const rawId = readString(rec, "id");
    const workSlug = readString(rec, "work_slug");
    const workTitle = readString(rec, "work_title").trim();
    const contentHtml = readString(rec, "content_html");
    if (!rawId || !isPublicWorkSlug(workSlug) || !workTitle) continue;
    if (HEIMU_SPOILER_PATTERN.test(contentHtml)) continue;
    const excerpt = toPlainCommentExcerpt(contentHtml);
    if (!excerpt) continue;
    const isAnon = readNumber(rec, "is_work_author_anon") === 1;
    const badge = badges.get(`w:${rawId}`);
    const authorName = isAnon
      ? "匿名作者"
      : !readNullableString(rec, "author_id") && badge
        ? sanitizeHomeAuthorLabel(badge.nickname)
        : sanitizeHomeAuthorLabel(readString(rec, "display_name"));
    const commentRef = publicCommentRef(rawId);
    items.push({
      id: `work-${commentRef}`,
      source: "work",
      authorName,
      excerpt,
      targetTitle: workTitle,
      href: `/works/${encodeURIComponent(workSlug)}#comment-${commentRef}`,
      createdAt: readString(rec, "created_at"),
    });
  }

  for (const row of salonRes.rows) {
    const rec = row as RowRecord;
    const rawId = readString(rec, "id");
    const postId = readString(rec, "post_id");
    const contentHtml = readString(rec, "content_html");
    if (!rawId || !postId || HEIMU_SPOILER_PATTERN.test(contentHtml)) continue;
    const excerpt = toPlainCommentExcerpt(contentHtml);
    if (!excerpt) continue;
    const channel = readString(rec, "post_channel") === "notes" ? "notes" : "threads";
    const postTitleRaw = readNullableString(rec, "post_title")?.trim() ?? "";
    const prefixTag = readNullableString(rec, "post_prefix_tag")?.trim() ?? "";
    const bodyFallback = toPlainCommentExcerpt(readString(rec, "post_body_html"), 22);
    const targetTitle = postTitleRaw || bodyFallback || prefixTag || "展厅随记";
    const badge = badges.get(`s:${rawId}`);
    const authorName =
      !readNullableString(rec, "author_id") && badge
        ? sanitizeHomeAuthorLabel(badge.nickname)
        : sanitizeHomeAuthorLabel(readString(rec, "display_name"));
    const href =
      channel === "notes"
        ? `/salon/notes#note-${encodeURIComponent(postId)}`
        : `/salon/threads/${encodeURIComponent(postId)}`;
    items.push({
      id: `salon-${rawId}`,
      source: "salon",
      authorName,
      excerpt,
      targetTitle,
      href,
      createdAt: readString(rec, "created_at"),
    });
  }

  for (const row of reviewRes.rows) {
    const rec = row as RowRecord;
    const rawId = readString(rec, "id");
    const reviewId = readString(rec, "review_id");
    const eventSlug = readString(rec, "event_slug");
    const trackSlug = readString(rec, "track_slug");
    const contentText = readString(rec, "content_text");
    if (!rawId || !reviewId || !eventSlug || !trackSlug) continue;
    if (HEIMU_SPOILER_PATTERN.test(contentText)) continue;
    const excerpt = toPlainCommentExcerpt(contentText);
    if (!excerpt) continue;
    const rawAlias = readString(rec, "display_alias").trim();
    const authorName = sanitizeHomeAuthorLabel(rawAlias, "评议人");
    const workSlug = readNullableString(rec, "work_slug")?.trim() ?? "";
    const targetTitle =
      readNullableString(rec, "work_title")?.trim() ||
      readString(rec, "event_title").trim() ||
      "活动评议";
    const workParam = workSlug ? `&work=${encodeURIComponent(workSlug)}` : "";
    items.push({
      id: `review-${rawId}`,
      source: "review",
      authorName,
      excerpt,
      targetTitle,
      href: `/reviews/${encodeURIComponent(eventSlug)}?track=${encodeURIComponent(trackSlug)}${workParam}#review-${encodeURIComponent(reviewId)}`,
      createdAt: readString(rec, "created_at"),
    });
  }

  return items
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
    .slice(0, RECENT_COMMENTS_LIMIT);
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
