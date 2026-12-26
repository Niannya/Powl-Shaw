/**
 * RSS 2.0 feeds (`T3.6`, `09 §3 R3`).
 *
 * Pure renderer + pure DB loaders so tests can drive both without HTTP. Feed
 * payloads may only contain published works / public salon posts / claimed
 * authors; member-only, sealed and anonymous aliases are never serialized.
 */
import { cacheTag as publicTag, toPublicWorkBylinesDto, type WorkRow } from "@powlshaw/contracts";
import { cacheLife, cacheTag } from "next/cache";

import type { LibsqlClient } from "../../../../../packages/db/src/client";
import { getDatabase } from "../db/index.ts";
import { penProfileSlug, loadPenProfileSlugs } from "../auth/profile-links.ts";
import { filterVisibleSalonQuotes, salonNoteHref } from "../queries/salon.ts";
import { resolveSiteOrigin } from "./sitemap.ts";
import { plainText, readNullableString, readString, toWorkRow } from "../works/adjacent.ts";
import { loadWorkCreditsByWorkIds } from "../works/credits.ts";

export const FEED_ITEM_LIMIT = 30;
export const FEED_EXCERPT_CHARS = 120;
export const RSS_CACHE_CONTROL = "public, s-maxage=600, stale-while-revalidate=3600";
export const RSS_CONTENT_TYPE = "application/rss+xml; charset=utf-8";

const FEED_WORK_BODY_HEAD_CHARS = 1200;
const FEED_WORK_COLUMNS =
  `w.id, w.slug, w.title, w.subtitle_hook, w.visibility, w.initial_published_at, w.content_updated_at, w.created_at, ` +
  `CASE WHEN trim(w.subtitle_hook) = '' THEN substr(w.content_html, 1, ${FEED_WORK_BODY_HEAD_CHARS}) ELSE '' END AS content_html_head`;

function toFeedWorkRow(row: Record<string, unknown>): WorkRow {
  const head = readString(row, "content_html_head");
  const safeHead = head.length >= FEED_WORK_BODY_HEAD_CHARS ? head.replace(/<[^>]*$/u, "") : head;
  return toWorkRow({ ...row, content_html: safeHead });
}

export interface FeedItemInput {
  readonly title: string;
  readonly link: string;
  readonly description: string;
  readonly pubDate: Date | string | null;
  readonly authorLabel?: string | null;
  readonly guid?: string;
}

export interface FeedDocumentInput {
  readonly title: string;
  readonly description: string;
  readonly siteUrl: string;
  /** Absolute-path channel home; defaults to the site root. */
  readonly channelLink?: string;
  /**
   * Feed address for `atom:link rel="self"`. Omitted only when the channel has
   * no canonical address we may advertise (see `loadAuthorFeed`).
   */
  readonly selfPath?: string;
  readonly items: readonly FeedItemInput[];
  readonly lastBuildDate?: Date;
}

/** `&` must be replaced first, otherwise the later entities get double-escaped. */
export function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function stripTrailingSlash(url: string): string {
  return url.endsWith("/") ? url.slice(0, -1) : url;
}

export function absoluteUrl(siteUrl: string, path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const base = stripTrailingSlash(siteUrl);
  return path.startsWith("/") ? `${base}${path}` : `${base}/${path}`;
}

function toRfc822(value: Date | string | null): string | null {
  if (value === null) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toUTCString();
}

function truncate(value: string, max: number): string {
  const chars = Array.from(value);
  return chars.length <= max ? value : chars.slice(0, max).join("");
}

function itemXml(item: FeedItemInput, siteUrl: string): string {
  const link = absoluteUrl(siteUrl, item.link);
  const pubDate = toRfc822(item.pubDate);
  const lines = [
    "    <item>",
    `      <title>${escapeXml(item.title)}</title>`,
    `      <link>${escapeXml(link)}</link>`,
    `      <guid isPermaLink="true">${escapeXml(item.guid ?? link)}</guid>`,
  ];
  if (pubDate !== null) lines.push(`      <pubDate>${escapeXml(pubDate)}</pubDate>`);
  const authorLabel = item.authorLabel?.trim() ?? "";
  if (authorLabel.length > 0)
    lines.push(`      <dc:creator>${escapeXml(authorLabel)}</dc:creator>`);
  lines.push(`      <description>${escapeXml(truncate(item.description, 500))}</description>`);
  lines.push("    </item>");
  return lines.join("\n");
}

/** Deterministic RSS 2.0 document, no CDATA; `atom:link rel="self"` only when a self path is given. */
export function renderRssFeed(input: FeedDocumentInput): string {
  const siteUrl = stripTrailingSlash(input.siteUrl);
  const channelLink = absoluteUrl(siteUrl, input.channelLink ?? "/");
  const selfUrl = input.selfPath === undefined ? null : absoluteUrl(siteUrl, input.selfPath);
  const lastBuildDate = (input.lastBuildDate ?? new Date()).toUTCString();
  const items = input.items.map((item) => itemXml(item, siteUrl)).join("\n");
  const selfLine =
    selfUrl === null
      ? null
      : `    <atom:link href="${escapeXml(selfUrl)}" rel="self" type="application/rss+xml"/>`;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/elements/1.1/">',
    "  <channel>",
    `    <title>${escapeXml(input.title)}</title>`,
    `    <link>${escapeXml(channelLink)}</link>`,
    `    <description>${escapeXml(input.description)}</description>`,
    "    <language>zh-CN</language>",
    `    <lastBuildDate>${escapeXml(lastBuildDate)}</lastBuildDate>`,
    selfLine,
    items,
    "  </channel>",
    "</rss>",
    "",
  ]
    .filter((line): line is string => line !== null && line.length > 0)
    .join("\n");
}

export function rssResponse(xml: string, status = 200): Response {
  return new Response(xml, {
    status,
    headers: {
      "Content-Type": RSS_CONTENT_TYPE,
      "Cache-Control": RSS_CACHE_CONTROL,
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function workDescription(work: WorkRow): string {
  const hook = work.subtitle_hook.trim();
  if (hook.length > 0) return hook;
  return truncate(plainText(work.content_html).trim(), FEED_EXCERPT_CHARS);
}

async function itemsForWorks(
  client: LibsqlClient,
  works: readonly WorkRow[],
): Promise<FeedItemInput[]> {
  const creditsByWork = await loadWorkCreditsByWorkIds(
    client,
    works.map((work) => work.id),
  );
  const items: FeedItemInput[] = [];
  for (const work of works) {
    const credits = creditsByWork.get(work.id) ?? [];
    const bylines = toPublicWorkBylinesDto(work, credits);
    items.push({
      title: work.title,
      link: `/works/${work.slug}`,
      description: workDescription(work),
      pubDate: work.initial_published_at ?? work.content_updated_at,
      authorLabel:
        bylines?.kind === "signed"
          ? bylines.authors.map((author) => author.displayName).join("、")
          : "",
    });
  }
  return items;
}

async function loadPublishedWorks(
  client: LibsqlClient,
  limit = FEED_ITEM_LIMIT,
): Promise<WorkRow[]> {
  const result = await client.execute({
    sql: `SELECT ${FEED_WORK_COLUMNS}
            FROM works w INDEXED BY idx_works_recent_public
           WHERE w.visibility = 'published'
           ORDER BY w.initial_published_at DESC, w.created_at DESC, w.id ASC
           LIMIT ?`,
    args: [limit],
  });
  return result.rows.map((row) => toFeedWorkRow(row as Record<string, unknown>));
}

export async function loadWorksFeed(client: LibsqlClient, siteUrl: string): Promise<string> {
  const works = await loadPublishedWorks(client);
  return renderRssFeed({
    title: "破晓 · 新作",
    description: "破晓 PowlShaw 最新公开作品",
    siteUrl,
    selfPath: "/feed.xml",
    items: await itemsForWorks(client, works),
  });
}

interface SalonFeedRow {
  readonly id: string;
  readonly title: string | null;
  readonly body_html: string;
  readonly display_name: string | null;
  readonly channel: string;
  readonly created_at: string;
}

export async function loadSalonFeed(client: LibsqlClient, siteUrl: string): Promise<string> {
  const rows: SalonFeedRow[] = [];
  let cursor: string[] = [];
  while (rows.length < FEED_ITEM_LIMIT) {
    const result = await client.execute({
      sql: `SELECT p.id, p.title, p.body_html, CASE WHEN p.author_id IS NOT NULL THEN a.display_name ELSE COALESCE(NULLIF(u.profile_nickname,''),p.display_name) END AS display_name, p.channel, p.created_at,
                 p.source_work_id, w.slug AS source_work_slug, p.source_ref_json
            FROM salon_posts p
            LEFT JOIN works w ON w.id = p.source_work_id
            LEFT JOIN authors a ON a.id = p.author_id AND a.claimed_by_user_id IS NOT NULL
            LEFT JOIN users u ON p.author_id IS NULL AND p.user_id = u.id
                 AND u.status='active' AND u.is_active=1 AND u.public_profile_slug IS NOT NULL
           WHERE p.visibility = 'public' AND p.deleted_at IS NULL AND p.is_collapsed=0
             AND (p.source_work_id IS NULL OR w.visibility='published')
             AND (p.source_ref_json IS NULL OR CASE WHEN json_valid(p.source_ref_json) THEN
               COALESCE(json_extract(p.source_ref_json,'$.d22AudienceRestricted'),0)=0
               AND COALESCE(json_extract(p.source_ref_json,'$.targetType'),'') <> 'book_chapter'
               AND (p.source_work_id IS NOT NULL OR COALESCE(json_extract(p.source_ref_json,'$.targetType'),'') NOT IN ('work','work_chapter'))
             ELSE 0 END)
             ${cursor.length ? "AND (p.created_at, p.id) < (?, ?)" : ""}
           ORDER BY p.created_at DESC, p.id DESC
           LIMIT ?`,
      args: [...cursor, FEED_ITEM_LIMIT],
    });
    for (const record of await filterVisibleSalonQuotes(client, result.rows, "id")) {
      rows.push({
        id: readString(record, "id"),
        title: readNullableString(record, "title"),
        body_html: readString(record, "body_html"),
        display_name: readNullableString(record, "display_name"),
        channel: readString(record, "channel"),
        created_at: readString(record, "created_at"),
      });
      if (rows.length === FEED_ITEM_LIMIT) break;
    }
    const last = result.rows.at(-1);
    if (!last || result.rows.length < FEED_ITEM_LIMIT) break;
    cursor = [readString(last, "created_at"), readString(last, "id")];
  }
  const stripSpoilers = (raw: string): string =>
    raw
      .replace(/<span\b[^>]*(?:ps-block-heimu|data-heimu)[^>]*>[\s\S]*?<\/span>/gi, "")
      .replace(/\|\|[^|\n]+\|\|/g, "");
  const items: FeedItemInput[] = rows.map((row) => {
    const excerpt = truncate(plainText(stripSpoilers(row.body_html)).trim(), FEED_EXCERPT_CHARS);
    const title = row.title?.trim() || truncate(excerpt, 40) || "展厅随笔";
    const thread = row.channel === "threads";
    const originalPath = thread ? `/salon/threads/${row.id}` : `/salon/notes#note-${row.id}`;
    return {
      title,
      link: thread ? originalPath : salonNoteHref(row.id, row.created_at),
      // Feed readers identify existing entries by the original absolute URL.
      guid: absoluteUrl(siteUrl, originalPath),
      description: excerpt,
      pubDate: row.created_at,
      authorLabel: row.display_name,
    };
  });
  return renderRssFeed({
    title: "破晓 · 展厅",
    description: "破晓 PowlShaw 公开展厅动态",
    siteUrl,
    selfPath: "/salon/feed.xml",
    items,
  });
}

/**
 * `null` means the author does not exist (route returns 404).
 *
 * The channel home resolves to the account homepage. Its per-pen RSS URL
 * remains addressable. Pens without an active owner use the site root.
 */
export async function loadAuthorFeed(
  client: LibsqlClient,
  siteUrl: string,
  slug: string,
): Promise<string | null> {
  const authorResult = await client.execute({
    sql: "SELECT a.id, a.slug, a.display_name FROM authors a WHERE a.slug = ? AND a.claimed_by_user_id IS NOT NULL LIMIT 1",
    args: [slug],
  });
  const authorRow = authorResult.rows[0] as Record<string, unknown> | undefined;
  if (!authorRow) {
    // D80: fall back to active account-level `public_profile_slug` (respecting hidden pens & hidden works).
    const accountRes = await client.execute({
      sql: `SELECT id, public_profile_slug, profile_nickname,
                   profile_hidden_author_ids_json, profile_hidden_work_ids_json
              FROM users
             WHERE public_profile_slug = ? AND status = 'active' AND is_active = 1
             LIMIT 1`,
      args: [slug],
    });
    const acc = accountRes.rows[0] as Record<string, unknown> | undefined;
    if (!acc) return null;
    const ownerId = readString(acc, "id");
    const nickname = readString(acc, "profile_nickname") || slug;
    const parseHiddenSet = (raw: unknown): Set<string> | null => {
      if (raw === null || raw === undefined) return new Set<string>();
      try {
        const arr = JSON.parse(String(raw));
        return Array.isArray(arr) && arr.every((x) => typeof x === "string") ? new Set(arr) : null;
      } catch {
        return null;
      }
    };
    const hiddenPens = parseHiddenSet(acc["profile_hidden_author_ids_json"]);
    const hiddenWorks = parseHiddenSet(acc["profile_hidden_work_ids_json"]);
    const penRows = await client.execute({
      sql: "SELECT id FROM authors WHERE claimed_by_user_id = ?",
      args: [ownerId],
    });
    const visiblePenIds = penRows.rows
      .map((r) => readString(r as Record<string, unknown>, "id"))
      .filter((id) => id.length > 0 && hiddenPens !== null && !hiddenPens.has(id));
    let works: WorkRow[] = [];
    if (visiblePenIds.length > 0 && hiddenWorks !== null) {
      const ph = visiblePenIds.map(() => "?").join(", ");
      const worksRes = await client.execute({
        sql: `SELECT DISTINCT ${FEED_WORK_COLUMNS}
                FROM works w
                JOIN work_authors wa ON wa.work_id = w.id
               WHERE wa.author_id IN (${ph})
                 AND w.visibility = 'published'
                 AND NOT EXISTS (SELECT 1 FROM json_each(?) h WHERE h.value = w.id)
               ORDER BY (w.initial_published_at IS NULL) ASC,
                        w.initial_published_at DESC,
                        w.slug ASC
               LIMIT ?`,
        args: [...visiblePenIds, JSON.stringify([...hiddenWorks]), FEED_ITEM_LIMIT],
      });
      works = worksRes.rows.map((row) => toFeedWorkRow(row as Record<string, unknown>));
    }
    return renderRssFeed({
      title: `${nickname} · 破晓`,
      description: `${nickname} 在破晓 PowlShaw 的公开作品`,
      siteUrl,
      channelLink: `/authors/${slug}`,
      selfPath: `/authors/${slug}/feed.xml`,
      items: await itemsForWorks(client, works),
    });
  }
  const authorId = readString(authorRow, "id");
  const displayName = readString(authorRow, "display_name");
  const penLinks = await loadPenProfileSlugs(client, [slug]);
  const profileSlug = penProfileSlug(penLinks, slug);
  const worksResult = await client.execute({
    sql: `SELECT ${FEED_WORK_COLUMNS}
            FROM works w
            JOIN work_authors wa ON wa.work_id = w.id
           WHERE wa.author_id = ?
             AND w.visibility = 'published'
           ORDER BY (w.initial_published_at IS NULL) ASC,
                    w.initial_published_at DESC,
                    w.slug ASC
           LIMIT ?`,
    args: [authorId, FEED_ITEM_LIMIT],
  });
  const works = worksResult.rows.map((row) => toFeedWorkRow(row as Record<string, unknown>));
  return renderRssFeed({
    title: `${displayName} · 破晓`,
    description: `${displayName} 在破晓 PowlShaw 的公开作品`,
    siteUrl,
    channelLink: profileSlug === null ? "/" : `/authors/${profileSlug}`,
    // `exactOptionalPropertyTypes`: omit the key entirely instead of `undefined`.
    ...(profileSlug === null ? {} : { selfPath: `/authors/${slug}/feed.xml` }),
    items: await itemsForWorks(client, works),
  });
}

/**
 * RSS payloads are tagged `feed` (09 §3 R3) so publishing a work, editing a
 * salon thread or claiming a pen name invalidates every feed at once.
 * All three loaders only read public rows, so `'use cache'` is safe.
 */
const FEED_CACHE_LIFE = { stale: 300, revalidate: 600, expire: 3600 } as const;

export async function getWorksFeedCached(): Promise<string> {
  "use cache";
  cacheTag(publicTag.feed(), publicTag.publicProfiles());
  cacheLife(FEED_CACHE_LIFE);
  const handle = await getDatabase();
  return loadWorksFeed(handle.client, resolveSiteOrigin());
}

export async function getSalonFeedCached(): Promise<string> {
  "use cache";
  cacheTag(publicTag.feed(), publicTag.publicProfiles());
  cacheLife(FEED_CACHE_LIFE);
  const handle = await getDatabase();
  return loadSalonFeed(handle.client, resolveSiteOrigin());
}

export async function getAuthorFeedCached(slug: string): Promise<string | null> {
  "use cache";
  cacheTag(publicTag.feed(), publicTag.publicProfiles());
  cacheLife(FEED_CACHE_LIFE);
  const handle = await getDatabase();
  return loadAuthorFeed(handle.client, resolveSiteOrigin(), slug);
}
