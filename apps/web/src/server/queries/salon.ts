/**
 * P6 · MT-P6-06 — `/salon` read models (`08 §3.1–§3.3`, `D22`, `D71`, `D75`).
 *
 * Four pure loaders project `salon_posts` /`salon_replies` rows into the public
 * composite DTOs, plus three guest-facing cache shells.
 *
 * Invariants enforced here (not in the DTO layer):
 * - guests are filtered at the SQL layer (`visibility = 'public'`), members read
 *   `('public','members_only')`;
 * - every list/portal query excludes `deleted_at`; the thread detail keeps the
 *   soft-deleted placeholder so the UI can print `[帖主已移除正文]`;
 * - a quote source that stopped being publicly displayable is dropped from the
 *   projected copy (members keep the post, guests never receive it);
 * - quote sources, work micro-cards, and reply previews are batched per fetched
 *   page (never per post); the cabin/page loops are bounded by
 *   `PAGINATION_PAGE_CAP` so a stream of hidden rows cannot scan forever.
 */
import { cacheTag as tagCache } from "next/cache";

import {
  SALON_THREADS_SMART_FILTERS,
  cacheTag as salonCacheTag,
  toPublicSalonPostDto,
  toPublicSalonReplyDto,
  type PublicSalonPostDto,
  type PublicSalonQuoteSource,
  type SalonNotesViewDto,
  type SalonPostListItemDto,
  type SalonPostRow,
  type SalonPortalViewDto,
  type SalonReplyRow,
  type SalonThreadDetailViewDto,
  type SalonThreadsSmartFilter,
  type SalonThreadsViewDto,
  type SalonWorkMicroCardDto,
} from "@powlshaw/contracts";

import type { LibsqlClient } from "../../../../../packages/db/src/client";
import { hasGrant } from "../auth/management.ts";
import { loadPublicBadgesForRows, type PublicAccountBadge } from "../auth/public-badges.ts";
import type { SessionActor } from "../auth/session.ts";
import { READING_GATE_SQL } from "../reading/permissions.ts";
import { getDatabase } from "../db/index.ts";
import { loadSalonThreadAnthologyBundle } from "../salon/anthology.ts";
import { loadSalonWorkMicroCards } from "../salon/microcards.ts";
import {
  salonChapterSlug,
  loadSalonQuoteSourcesByWorkIds,
  type ViewerSalonQuoteSource,
} from "../salon/quotes.ts";
import { SALON_D22_RESTRICTION_FIELD } from "../works/audience-restriction.ts";
import {
  isCollection,
  isPlaceholderCollectionIntro,
  parseCollectionNotesJson,
} from "../salon/collections.ts";
import { parseSalonReferenceIds } from "../salon/references.ts";
import { readNullableString, readNumber, readString, toSalonPostRow } from "../works/adjacent.ts";

type RowRecord = Record<string, unknown>;

export { salonChapterSlug };

export function salonNoteHref(postId: string, createdAt: string): string {
  const month = createdAt.slice(0, 7);
  const query = /^\d{4}-(?:0[1-9]|1[0-2])$/.test(month) ? `?month=${month}` : "";
  return `/salon/notes${query}#note-${encodeURIComponent(postId)}`;
}

const PORTAL_NOTE_LIMIT = 5;
const PORTAL_THREAD_LIMIT = 7;
/**
 * Hard ceiling for the "fetch a page, project it, keep going" loops below.
 * D22-hidden or audience-filtered rows can empty whole SQL pages; without a
 * bound a pathological stream could turn one request into an unbounded scan.
 */
const PAGINATION_PAGE_CAP = 8;
const LIST_DEFAULT_LIMIT = 20;
const LIST_MAX_LIMIT = 50;
const REPLY_PREVIEW_LIMIT = 20;
const DETAIL_REPLY_LIMIT = 500;
/** Mirrors `SALON_EDIT_WINDOW_MS` in `server/salon/write.ts` (read models never import write code). */
const EDIT_WINDOW_MS = 30 * 60 * 1000;
const MONTH_PATTERN = /^\d{4}-(?:0[1-9]|1[0-2])$/u;

/** List queries never need `body_markdown`; skip it so a page does not drag full posts. */
const POST_COLUMNS = `p.id, p.user_id, p.author_id, p.display_name, p.channel, p.prefix_tag,
  p.referenced_work_ids_json, p.collection_notes_json, p.proposal_status, p.title, p.body_html, p.source_work_id,
  p.source_ref_json, p.visibility, p.is_pinned, p.is_collapsed, p.collapsed_reason,
  p.replies_count, p.deleted_at, p.updated_at, p.last_activity_at, p.created_at`;

const REPLY_COLUMNS = `r.id, r.post_id, r.parent_reply_id, r.user_id, r.author_id, r.display_name,
  r.content_html, r.created_at`;

const placeholders = (count: number): string => Array.from({ length: count }, () => "?").join(",");

/** `json_array_length` throws on malformed JSON; the guard keeps a bad row from 500-ing the forum. */
const referenceCount = (column: string): string =>
  `json_array_length(CASE WHEN json_valid(${column}) THEN ${column} ELSE '[]' END)`;

const audienceClause = (viewer: SessionActor | null): string =>
  viewer === null ? "p.visibility = 'public'" : "p.visibility IN ('public', 'members_only')";

async function canViewerPin(client: LibsqlClient, viewer: SessionActor | null): Promise<boolean> {
  if (viewer === null) return false;
  if (viewer.role === "admin") return true;
  return hasGrant(client, viewer.id, "moderation");
}

function normalizeLimit(limit: number | undefined): number {
  const value =
    typeof limit === "number" && Number.isFinite(limit) ? Math.trunc(limit) : LIST_DEFAULT_LIMIT;
  return Math.min(Math.max(value, 1), LIST_MAX_LIMIT);
}

function normalizeFilter(value: SalonThreadsSmartFilter): SalonThreadsSmartFilter {
  return SALON_THREADS_SMART_FILTERS.includes(value) ? value : "all";
}

function toSalonReplyRow(row: RowRecord): SalonReplyRow {
  return {
    id: readString(row, "id"),
    post_id: readString(row, "post_id"),
    parent_reply_id: readNullableString(row, "parent_reply_id"),
    user_id: readString(row, "user_id"),
    author_id: readNullableString(row, "author_id"),
    display_name: readString(row, "display_name"),
    content_html: readString(row, "content_html"),
    created_at: readString(row, "created_at"),
  };
}

interface ReplyWithFloor {
  readonly reply: SalonReplyRow;
  readonly floorNumber: number;
  readonly parentFloorNumber: number | null;
  readonly parentDisplayName: string | null;
}

interface PreparedProjection {
  /** Audience-approved row: a `members_only` post is forced to the public projection copy. */
  readonly row: SalonPostRow;
  readonly source: PublicSalonQuoteSource | undefined;
  /** Legacy `摘句` lost its source: keep the shell, hide the body that carried the quote. */
  readonly legacyQuoteHidden: boolean;
}

/**
 * The batch source resolver is per-work, so it cannot know which post quoted what
 * (`loadSalonQuoteSourcesByWorkIds` returns `quoteText: ""` by contract). Quote
 * text and chapter number are per-post snapshots, so they are merged back here
 * from `source_ref_json` before the DTO gate reads them.
 */
function mergeQuoteSnapshot(
  source: PublicSalonQuoteSource,
  snapshot: Record<string, unknown> | null,
): PublicSalonQuoteSource {
  if (!snapshot) return source;
  const merged: PublicSalonQuoteSource = { ...source };
  if (typeof snapshot["quoteText"] === "string") merged.quoteText = snapshot["quoteText"];
  const chapterIndex = snapshot["chapterIndex"];
  if (typeof chapterIndex === "number" && Number.isInteger(chapterIndex) && chapterIndex >= 0) {
    merged.chapterIndex = chapterIndex;
  }
  return merged;
}

/**
 * Decides whether a row may be projected for the current audience and prepares
 * the copy handed to the shared `toPublicSalonPostDto` gate.
 *
 * A row that needs a quote source but no longer has one degrades for members:
 * the copy loses `source_work_id` / `source_ref_json` but keeps the post. Guests
 * never get the degraded copy (D22 flips the row to `members_only`; this is the
 * defence-in-depth branch for inconsistent storage).
 */
const IN_CHUNK = 100;

interface BookChapterQuoteRef {
  readonly bookId: string | null;
  readonly bookSlug: string | null;
  readonly chapterIndex: number;
}

type ParsedBookChapterQuoteRef =
  | { readonly kind: "none" }
  | { readonly kind: "invalid" }
  | { readonly kind: "valid"; readonly ref: BookChapterQuoteRef };

function parseBookChapterQuoteRef(raw: string | null): ParsedBookChapterQuoteRef {
  if (typeof raw !== "string" || raw.length === 0) return { kind: "none" };
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed["targetType"] !== "book_chapter") return { kind: "none" };
    const chapterIndex = Number(parsed["chapterIndex"]);
    if (!Number.isInteger(chapterIndex) || chapterIndex < 1) return { kind: "invalid" };
    const bookId =
      typeof parsed["bookId"] === "string" && parsed["bookId"].length > 0 ? parsed["bookId"] : null;
    const bookSlug =
      typeof parsed["bookSlug"] === "string" && parsed["bookSlug"].length > 0
        ? parsed["bookSlug"]
        : null;
    if (bookId === null && bookSlug === null) return { kind: "invalid" };
    return { kind: "valid", ref: { bookId, bookSlug, chapterIndex } };
  } catch {
    return /book_chapter/i.test(raw) ? { kind: "invalid" } : { kind: "none" };
  }
}

/**
 * Validate each work chapter by stable slug against its current parent.
 * D53 read-path guard (`step-5` P0-2): co-reading book quotes have `source_work_id = null`
 * and store the book pointer inside `source_ref_json`. Re-verify live book status
 * (`status <> 'taken_down'`), and body access on read so a
 * taken-down book can never keep leaking excerpts through historical Salon posts.
 */
async function loadBlockedQuotePostIds(
  client: LibsqlClient,
  rows: readonly (Pick<SalonPostRow, "id" | "source_work_id" | "source_ref_json"> & {
    source_work_slug?: unknown;
  })[],
  viewer: SessionActor | null,
): Promise<Set<string>> {
  const blocked = new Set<string>();
  const chapters: Array<[string, string | null, string]> = [];
  const refs: Array<{ postId: string; ref: BookChapterQuoteRef }> = [];
  for (const row of rows) {
    const slug = salonChapterSlug(row.source_ref_json, row.source_work_id, row.source_work_slug);
    if (slug === false) blocked.add(row.id);
    else if (slug !== null) chapters.push([row.id, row.source_work_id, slug]);
    const parsed = parseBookChapterQuoteRef(row.source_ref_json);
    if (parsed.kind === "invalid") {
      blocked.add(row.id);
    } else if (parsed.kind === "valid") {
      refs.push({ postId: row.id, ref: parsed.ref });
    }
  }
  if (chapters.length) {
    const result = await client.execute({
      sql: `SELECT json_extract(j.value,'$[0]') AS post_id
             FROM json_each(?) j
              JOIN works w ON w.id = json_extract(j.value,'$[1]')
              JOIN work_chapters c ON c.work_id = w.id AND c.slug = json_extract(j.value,'$[2]')
             WHERE (w.visibility = 'published' OR (? = 1 AND w.visibility = 'members_only'))
               AND (c.visibility = 'published' OR (? = 1 AND c.visibility = 'members_only'))`,
      args: [
        JSON.stringify(chapters),
        viewer?.status === "active" ? 1 : 0,
        viewer?.status === "active" ? 1 : 0,
      ],
    });
    const visible = new Set(result.rows.map((r) => r["post_id"]));
    for (const [id] of chapters) if (!visible.has(id)) blocked.add(id);
  }
  if (refs.length === 0) return blocked;
  if (viewer === null) {
    for (const item of refs) blocked.add(item.postId);
    return blocked;
  }

  const bookIds = [
    ...new Set(
      refs
        .map((item) => item.ref.bookId)
        .filter((id): id is string => id !== null && id.length > 0),
    ),
  ];
  const bookSlugs = [
    ...new Set(
      refs
        .filter((item) => item.ref.bookId === null && item.ref.bookSlug !== null)
        .map((item) => item.ref.bookSlug!),
    ),
  ];

  const readableIds = new Set<string>();
  const readableSlugs = new Set<string>();
  const clauses: string[] = [];
  const args: (string | number)[] = [viewer.id];
  if (bookIds.length > 0) {
    clauses.push(`b.id IN (${placeholders(bookIds.length)})`);
    args.push(...bookIds);
  }
  if (bookSlugs.length > 0) {
    clauses.push(`b.slug IN (${placeholders(bookSlugs.length)})`);
    args.push(...bookSlugs);
  }
  if (clauses.length > 0) {
    const res = await client.execute({
      sql: `SELECT b.id, b.slug
              FROM reading_books b
              LEFT JOIN reading_enrollments enr ON enr.book_id = b.id AND enr.user_id = ?
             WHERE ${READING_GATE_SQL} AND (${clauses.join(" OR ")})`,
      args,
    });
    for (const row of res.rows) {
      const record = row as RowRecord;
      readableIds.add(readString(record, "id"));
      readableSlugs.add(readString(record, "slug"));
    }
  }

  for (const item of refs) {
    const canRead =
      item.ref.bookId !== null
        ? readableIds.has(item.ref.bookId)
        : item.ref.bookSlug !== null && readableSlugs.has(item.ref.bookSlug);
    if (!canRead) {
      blocked.add(item.postId);
    }
  }
  return blocked;
}

/** Apply the gallery's live citation checks to a candidate page before projecting public fields. */
export async function filterVisibleSalonQuotes<T extends RowRecord>(
  client: LibsqlClient,
  rows: readonly T[],
  postIdColumn: "id" | "post_id" | "entity_id",
  viewer: SessionActor | null = null,
): Promise<T[]> {
  const sources = rows.map((row) => ({
    id: readString(row, postIdColumn),
    source_work_id: readNullableString(row, "source_work_id"),
    source_work_slug: row["source_work_slug"],
    source_ref_json: readNullableString(row, "source_ref_json"),
  }));
  const blocked = await loadBlockedQuotePostIds(client, sources, viewer);
  return rows.filter(
    (row) =>
      (row["source_ref_json"] == null || typeof row["source_ref_json"] === "string") &&
      !blocked.has(readString(row, postIdColumn)),
  );
}

function prepareProjection(
  row: SalonPostRow,
  viewer: SessionActor | null,
  source: ViewerSalonQuoteSource | undefined,
  quoteBlocked = false,
): PreparedProjection | null {
  if (quoteBlocked || (row.visibility === "members_only" && viewer?.status !== "active"))
    return null;
  const audienceRow: SalonPostRow =
    row.visibility === "members_only" ? { ...row, visibility: "public" } : row;
  const needsSource =
    audienceRow.source_work_id !== null ||
    audienceRow.source_ref_json !== null ||
    audienceRow.prefix_tag === "摘句";
  if (!needsSource) return { row: audienceRow, source: undefined, legacyQuoteHidden: false };
  // A D22 downgrade must not re-expose a formerly public quote. Check the
  // individual snapshot even when another post in the batch cites the same work.
  let snapshot: Record<string, unknown> | null = null;
  if (row.source_ref_json && row.source_work_id) {
    try {
      snapshot = JSON.parse(row.source_ref_json);
    } catch {
      return null;
    }
  }
  // Gallery rows resolve their live source separately from the post query.
  if (
    source &&
    snapshot &&
    (snapshot["workId"] !== undefined
      ? snapshot["workId"] !== source.workId
      : snapshot["slug"] !== undefined && snapshot["slug"] !== source.slug)
  )
    return null;
  const memberQuote =
    source?.visibility === "members_only" &&
    row.visibility === "members_only" &&
    viewer?.status === "active" &&
    snapshot !== null &&
    snapshot["slug"] === source.slug &&
    snapshot["workId"] === source.workId &&
    snapshot[SALON_D22_RESTRICTION_FIELD] !== true;
  if (source && (source.visibility === "published" || memberQuote)) {
    return {
      row: audienceRow,
      source: mergeQuoteSnapshot({ ...source, visibility: "published" }, snapshot),
      legacyQuoteHidden: false,
    };
  }
  if (viewer === null) return null;
  // A versioned mobile note can contain the excerpt in its body.
  // Hide the entire note if the parent is no longer readable.
  if (snapshot?.["contentRevision"] != null) return null;
  return {
    row: {
      ...audienceRow,
      source_work_id: null,
      source_ref_json: null,
      prefix_tag: audienceRow.prefix_tag === "摘句" ? null : audienceRow.prefix_tag,
    },
    source: undefined,
    legacyQuoteHidden: audienceRow.prefix_tag === "摘句",
  };
}

function stripHtmlForCheck(html: string): string {
  return html
    .replace(/<[^>]+>/gu, " ")
    .replace(/&nbsp;/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

function projectPostDto(
  projection: PreparedProjection,
  cards: readonly SalonWorkMicroCardDto[],
  collectionNotes?: Readonly<Record<string, string>>,
  badge?: PublicAccountBadge,
): PublicSalonPostDto | null {
  const post = toPublicSalonPostDto(projection.row, projection.source, cards, collectionNotes);
  if (post === null) return null;
  const hideCollectionPlaceholder =
    post.bodyHtml !== null &&
    isCollection(projection.row.prefix_tag) &&
    isPlaceholderCollectionIntro(stripHtmlForCheck(post.bodyHtml), projection.row.prefix_tag);
  const normalizedPost = hideCollectionPlaceholder ? { ...post, bodyHtml: null } : post;
  const withBadge =
    badge === undefined || projection.legacyQuoteHidden
      ? normalizedPost
      : {
          ...normalizedPost,
          displayName:
            projection.row.author_id === null ? badge.nickname : normalizedPost.displayName,
          publicProfile: badge,
        };
  if (!projection.legacyQuoteHidden) return withBadge;
  return { ...withBadge, bodyHtml: null, quote: null };
}

function buildReplyItems(
  postRow: SalonPostRow,
  projection: PreparedProjection,
  replies: readonly ReplyWithFloor[],
  viewer: SessionActor | null,
  badges?: ReadonlyMap<string, PublicAccountBadge>,
): SalonPostListItemDto["replies"] {
  const resolvedNameById = new Map<string, string>();
  for (const entry of replies) {
    const badge = badges?.get(entry.reply.id);
    resolvedNameById.set(
      entry.reply.id,
      entry.reply.author_id === null && badge !== undefined
        ? badge.nickname
        : entry.reply.display_name,
    );
  }
  const items: SalonPostListItemDto["replies"][number][] = [];
  for (const entry of replies) {
    const reply = toPublicSalonReplyDto(entry.reply, projection.row, projection.source);
    if (reply === null) continue;
    const badge = badges?.get(entry.reply.id);
    const parentReplyRef = entry.reply.parent_reply_id ?? null;
    const replyToDisplayName =
      parentReplyRef !== null
        ? (resolvedNameById.get(parentReplyRef) ?? entry.parentDisplayName)
        : null;
    items.push({
      floorNumber: entry.floorNumber,
      replyRef: entry.reply.id,
      parentReplyRef,
      parentFloorNumber: parentReplyRef !== null ? entry.parentFloorNumber : null,
      replyToDisplayName,
      reply:
        badge === undefined
          ? reply
          : {
              ...reply,
              displayName: entry.reply.author_id === null ? badge.nickname : reply.displayName,
              publicProfile: badge,
            },
      isOriginalPoster: entry.reply.user_id === postRow.user_id,
      postedOn: entry.reply.created_at.slice(0, 10),
      canDelete:
        postRow.deleted_at === null &&
        viewer !== null &&
        (viewer.id === entry.reply.user_id || viewer.role === "admin"),
    });
  }
  return items;
}

function canEditPost(row: SalonPostRow, viewer: SessionActor | null, nowMs: number): boolean {
  if (viewer === null || row.deleted_at !== null || viewer.id !== row.user_id) return false;
  const createdAt = Date.parse(row.created_at);
  return (
    isCollection(row.prefix_tag) ||
    (Number.isFinite(createdAt) && nowMs - createdAt <= EDIT_WINDOW_MS)
  );
}

function buildListItem(
  row: SalonPostRow,
  projection: PreparedProjection,
  post: PublicSalonPostDto,
  cards: readonly SalonWorkMicroCardDto[],
  replies: readonly ReplyWithFloor[],
  viewer: SessionActor | null,
  nowMs: number,
  badges?: ReadonlyMap<string, PublicAccountBadge>,
  canPin = false,
): SalonPostListItemDto {
  return {
    postRef: row.id,
    visibility: row.visibility,
    post,
    collapsedReason: row.collapsed_reason,
    canEdit: canEditPost(row, viewer, nowMs),
    canDelete:
      row.deleted_at === null &&
      viewer !== null &&
      (viewer.id === row.user_id || viewer.role === "admin"),
    ...(canPin && row.deleted_at === null ? { canPin: true } : {}),
    hasAnthologyBundle: cards.length >= 3,
    replies: buildReplyItems(row, projection, replies, viewer, badges),
  };
}

async function loadRepliesForPosts(
  client: LibsqlClient,
  postIds: readonly string[],
  floorLimit: number,
  onlyOpUserId?: string,
): Promise<Map<string, ReplyWithFloor[]>> {
  const grouped = new Map<string, ReplyWithFloor[]>();
  if (postIds.length === 0) return grouped;
  // Seek the first replies separately for each post. Detail and OP-only views
  // need the full ordering to preserve absolute floors before filtering.
  const preview = onlyOpUserId === undefined && floorLimit === REPLY_PREVIEW_LIMIT;
  const source = preview
    ? `FROM json_each(?) posts
       CROSS JOIN salon_replies r ON r.id IN (
         SELECT first_reply.id FROM salon_replies first_reply
          WHERE first_reply.post_id = posts.value
          ORDER BY first_reply.created_at, first_reply.id LIMIT ?
       )`
    : `FROM salon_replies r WHERE r.post_id IN (${placeholders(postIds.length)})`;
  // A tied timestamp can place a referenced parent beyond the preview. Only
  // count to that parent when the bounded window lacks its floor.
  const sql = `WITH numbered AS (
    SELECT r.id, r.post_id,
           ROW_NUMBER() OVER (
             PARTITION BY r.post_id ORDER BY r.created_at ASC, r.id ASC
           ) AS floor_number
      ${source}
  )
  SELECT ${REPLY_COLUMNS}, cur.floor_number,
         COALESCE(pn.floor_number, CASE WHEN parent.id IS NOT NULL THEN (
           SELECT COUNT(*) FROM salon_replies prior
            WHERE prior.post_id = parent.post_id
              AND (prior.created_at, prior.id) <= (parent.created_at, parent.id)
         ) END) AS parent_floor_number,
         CASE WHEN parent.author_id IS NOT NULL THEN parent.display_name
              ELSE COALESCE(pu.profile_nickname, parent.display_name)
         END AS parent_display_name
    FROM numbered cur
    JOIN salon_replies r ON r.id = cur.id
    LEFT JOIN salon_replies parent ON parent.id = r.parent_reply_id AND parent.post_id = cur.post_id
    LEFT JOIN numbered pn ON pn.id = parent.id AND pn.post_id = cur.post_id
    LEFT JOIN users pu ON parent.author_id IS NULL AND pu.id = parent.user_id AND pu.is_active = 1 AND pu.status = 'active'
   ${onlyOpUserId !== undefined ? "WHERE r.user_id = ?" : "WHERE cur.floor_number <= ?"}
   ORDER BY cur.post_id ASC, cur.floor_number ASC
   ${onlyOpUserId !== undefined ? "LIMIT ?" : ""}`;
  const args = preview ? [JSON.stringify([...new Set(postIds)]), floorLimit] : [...postIds];
  if (onlyOpUserId !== undefined) args.push(onlyOpUserId);
  args.push(floorLimit);
  const result = await client.execute({ sql, args });
  for (const row of result.rows) {
    const postId = readString(row, "post_id");
    const rawParentFloor = row["parent_floor_number"];
    const parentFloorNumber =
      rawParentFloor === null || rawParentFloor === undefined
        ? null
        : readNumber(row, "parent_floor_number");
    const entry: ReplyWithFloor = {
      reply: toSalonReplyRow(row),
      floorNumber: readNumber(row, "floor_number"),
      parentFloorNumber,
      parentDisplayName: readNullableString(row, "parent_display_name"),
    };
    const list = grouped.get(postId);
    if (list === undefined) grouped.set(postId, [entry]);
    else list.push(entry);
  }
  return grouped;
}

/**
 * The public micro-card DTO intentionally carries no work id, so a batched page
 * resolves each post's ids through the work slug index and then re-keys the one
 * batched micro-card result. This is projection glue, not a second micro-card
 * implementation (counts/byline still come from `loadSalonWorkMicroCards`).
 */
async function loadCardsByPost(
  client: LibsqlClient,
  rows: readonly SalonPostRow[],
  viewer: SessionActor | null,
): Promise<{
  readonly cardsByPost: Map<string, SalonWorkMicroCardDto[]>;
  readonly notesByPost: Map<string, Record<string, string>>;
}> {
  const perPostIds = new Map<string, string[]>();
  const allIds: string[] = [];
  for (const row of rows) {
    const ids = parseSalonReferenceIds(row.referenced_work_ids_json, isCollection(row.prefix_tag));
    if (ids.length === 0) {
      perPostIds.set(row.id, []);
      continue;
    }
    perPostIds.set(row.id, ids);
    allIds.push(...ids);
  }
  const uniqueIds = [...new Set(allIds)];
  if (uniqueIds.length === 0) {
    return {
      cardsByPost: new Map(rows.map((row) => [row.id, []])),
      notesByPost: new Map(),
    };
  }

  const slugIndex = new Map<string, string>();
  const slugChunks: string[][] = [];
  for (let start = 0; start < uniqueIds.length; start += IN_CHUNK) {
    slugChunks.push(uniqueIds.slice(start, start + IN_CHUNK));
  }
  const [, cards] = await Promise.all([
    Promise.all(
      slugChunks.map(async (chunk) => {
        const result = await client.execute({
          sql: `SELECT id, slug FROM works WHERE id IN (${placeholders(chunk.length)})`,
          args: chunk,
        });
        for (const row of result.rows) {
          slugIndex.set(readString(row, "id"), readString(row, "slug"));
        }
      }),
    ),
    loadSalonWorkMicroCards(client, uniqueIds, { allowMembersOnly: viewer !== null }),
  ]);
  const cardBySlug = new Map(cards.map((card) => [card.slug, card]));
  const byPost = new Map<string, SalonWorkMicroCardDto[]>();
  const notesByPost = new Map<string, Record<string, string>>();
  const rowById = new Map(rows.map((r) => [r.id, r]));
  for (const [postId, ids] of perPostIds) {
    const row = rowById.get(postId);
    const rawNotes =
      row && isCollection(row.prefix_tag)
        ? parseCollectionNotesJson(row.collection_notes_json)
        : {};
    const postCards: SalonWorkMicroCardDto[] = [];
    const postNotes: Record<string, string> = {};
    for (const workId of ids) {
      const slug = slugIndex.get(workId);
      const card = slug === undefined ? undefined : cardBySlug.get(slug);
      if (card !== undefined) {
        postCards.push(card);
        const note = rawNotes[workId];
        if (note) postNotes[card.slug] = note;
      }
    }
    byPost.set(postId, postCards);
    if (Object.keys(postNotes).length > 0) notesByPost.set(postId, postNotes);
  }
  return { cardsByPost: byPost, notesByPost };
}

interface BatchContext {
  readonly sources: Map<string, ViewerSalonQuoteSource>;
  readonly cardsByPost: Map<string, SalonWorkMicroCardDto[]>;
  readonly notesByPost: Map<string, Record<string, string>>;
  readonly repliesByPost: Map<string, ReplyWithFloor[]>;
  readonly blockedQuotePostIds: Set<string>;
  readonly badges: Map<string, PublicAccountBadge>;
}

async function loadBatchContext(
  client: LibsqlClient,
  rows: readonly SalonPostRow[],
  viewer: SessionActor | null,
  replyLimit: number,
): Promise<BatchContext> {
  const sourceIds = [
    ...new Set(
      rows.map((row) => row.source_work_id).filter((value): value is string => value !== null),
    ),
  ];
  const [sources, cardBundle, repliesByPost, blockedQuotePostIds] = await Promise.all([
    sourceIds.length === 0
      ? Promise.resolve(new Map<string, PublicSalonQuoteSource>())
      : loadSalonQuoteSourcesByWorkIds(client, sourceIds, viewer),
    loadCardsByPost(client, rows, viewer),
    loadRepliesForPosts(
      client,
      rows.map((row) => row.id),
      replyLimit,
    ),
    loadBlockedQuotePostIds(client, rows, viewer),
  ]);
  const badges = await loadPublicBadgesForRows(client, [
    ...rows
      .filter((row) => row.deleted_at === null)
      .map((row) => ({
        key: row.id,
        userId: row.user_id,
        authorId: row.author_id,
        anonymous: row.source_work_id !== null && !sources.has(row.source_work_id),
      })),
    ...[...repliesByPost.values()].flat().map((entry) => ({
      key: entry.reply.id,
      userId: entry.reply.user_id,
      authorId: entry.reply.author_id,
    })),
  ]);
  return {
    sources,
    cardsByPost: cardBundle.cardsByPost,
    notesByPost: cardBundle.notesByPost,
    repliesByPost,
    blockedQuotePostIds,
    badges,
  };
}

/**
 * Projects one page of rows and returns only the audience-visible items.
 * It deliberately does not expose the surviving rows: pagination cursors must
 * come from the rows the SQL query returned, not from this projection.
 */
async function projectRows(
  client: LibsqlClient,
  rows: readonly SalonPostRow[],
  viewer: SessionActor | null,
  nowMs: number,
  replyLimit: number,
  canPin = false,
): Promise<SalonPostListItemDto[]> {
  if (rows.length === 0) return [];
  const context = await loadBatchContext(client, rows, viewer, replyLimit);
  const items: SalonPostListItemDto[] = [];
  for (const row of rows) {
    const projection = prepareProjection(
      row,
      viewer,
      row.source_work_id === null ? undefined : context.sources.get(row.source_work_id),
      context.blockedQuotePostIds.has(row.id),
    );
    if (projection === null) continue;
    const cards = context.cardsByPost.get(row.id) ?? [];
    const post = projectPostDto(
      projection,
      cards,
      context.notesByPost.get(row.id),
      context.badges.get(row.id),
    );
    if (post === null) continue;
    items.push(
      buildListItem(
        row,
        projection,
        post,
        cards,
        context.repliesByPost.get(row.id) ?? [],
        viewer,
        nowMs,
        context.badges,
        canPin,
      ),
    );
  }
  return items;
}

// ---------------------------------------------------------------------------
// Keyset cursors (base64url; malformed cursors fall back to the first page)
// ---------------------------------------------------------------------------

function encodeCursor(parts: readonly string[]): string {
  return Buffer.from(parts.join("|"), "utf8").toString("base64url");
}

function decodeCursor(cursor: string | null | undefined, expectedParts: number): string[] | null {
  if (typeof cursor !== "string" || cursor.length === 0) return null;
  try {
    const decoded = Buffer.from(cursor, "base64url").toString("utf8");
    const parts = decoded.split("|");
    if (parts.length !== expectedParts || parts.some((part) => part.length === 0)) return null;
    return parts;
  } catch {
    return null;
  }
}

function validIso(value: string): boolean {
  return Number.isFinite(Date.parse(value));
}

interface MonthCursor {
  readonly createdAt: string;
  readonly id: string;
}

function decodeMonthCursor(cursor: string | null | undefined): MonthCursor | null {
  const parts = decodeCursor(cursor, 2);
  if (parts === null) return null;
  const [createdAt, id] = parts;
  if (createdAt === undefined || id === undefined || !validIso(createdAt)) return null;
  return { createdAt, id };
}

interface ActivityCursor extends MonthCursor {
  readonly isPinned: 0 | 1;
}

function decodeActivityCursor(cursor: string | null | undefined): ActivityCursor | null {
  const parts = decodeCursor(cursor, 3);
  if (parts === null) return null;
  const [pinnedRaw, lastActivityAt, id] = parts;
  if (pinnedRaw === undefined || lastActivityAt === undefined || id === undefined) return null;
  if (pinnedRaw !== "0" && pinnedRaw !== "1") return null;
  if (!validIso(lastActivityAt)) return null;
  return { isPinned: pinnedRaw === "1" ? 1 : 0, createdAt: lastActivityAt, id };
}

/** Pinned-first activity keyset shared by the portal cabins and the threads list. */
function activityKeyset(cursor: ActivityCursor | null): {
  readonly clause: string;
  readonly args: (string | number)[];
} {
  if (cursor === null) return { clause: "", args: [] };
  return {
    clause:
      " AND (p.is_pinned < ? OR (p.is_pinned = ? AND (p.last_activity_at < ? OR (p.last_activity_at = ? AND p.id > ?))))",
    args: [cursor.isPinned, cursor.isPinned, cursor.createdAt, cursor.createdAt, cursor.id],
  };
}

function encodeActivityCursor(row: SalonPostRow): string {
  return encodeCursor([String(row.is_pinned), row.last_activity_at, row.id]);
}

// ---------------------------------------------------------------------------
// Post queries
// ---------------------------------------------------------------------------

async function selectPosts(
  client: LibsqlClient,
  sql: string,
  args: readonly (string | number)[],
): Promise<SalonPostRow[]> {
  const result = await client.execute({ sql, args: [...args] });
  return result.rows.map((row) => toSalonPostRow(row));
}

/** Pinned-first activity ordering shared by the portal cabins and the threads list. */
function activityCursorOf(row: SalonPostRow): ActivityCursor {
  return {
    isPinned: row.is_pinned === 1 ? 1 : 0,
    createdAt: row.last_activity_at,
    id: row.id,
  };
}

/** Pinned-first created_at keyset shared by notes and threads created sort. */
function createdKeyset(cursor: ActivityCursor | null): {
  readonly clause: string;
  readonly args: (string | number)[];
} {
  if (cursor === null) return { clause: "", args: [] };
  return {
    clause:
      " AND (p.is_pinned < ? OR (p.is_pinned = ? AND (p.created_at < ? OR (p.created_at = ? AND p.id > ?))))",
    args: [cursor.isPinned, cursor.isPinned, cursor.createdAt, cursor.createdAt, cursor.id],
  };
}

function decodeCreatedCursor(cursor: string | null | undefined): ActivityCursor | null {
  const pinned = decodeActivityCursor(cursor);
  if (pinned !== null) return pinned;
  const legacy = decodeMonthCursor(cursor);
  if (legacy !== null) return { isPinned: 0, createdAt: legacy.createdAt, id: legacy.id };
  return null;
}

function encodeCreatedCursor(row: SalonPostRow): string {
  return encodeCursor([String(row.is_pinned), row.created_at, row.id]);
}

function createdCursorOf(row: SalonPostRow): ActivityCursor {
  return {
    isPinned: row.is_pinned === 1 ? 1 : 0,
    createdAt: row.created_at,
    id: row.id,
  };
}

/**
 * One keyset page of a channel in the pinned/activity order used by the portal.
 * `limit + 1` is read so `hasMore` needs no second COUNT query.
 * Personal collections (`prefix_tag = '个人合集'`) stay in FOLIOS and never enter THREADS.
 */
async function loadActivityPage(
  client: LibsqlClient,
  viewer: SessionActor | null,
  channel: "notes" | "threads",
  cursor: ActivityCursor | null,
  limit: number,
): Promise<{ rows: SalonPostRow[]; hasMore: boolean }> {
  const keyset = activityKeyset(cursor);
  const excludePersonal =
    channel === "threads" ? " AND COALESCE(p.prefix_tag, '') <> '个人合集'" : "";
  const args: (string | number)[] = [channel, ...keyset.args];
  args.push(limit + 1);
  const rows = await selectPosts(
    client,
    `SELECT ${POST_COLUMNS}
       FROM salon_posts p
      WHERE p.channel = ? AND p.deleted_at IS NULL AND ${audienceClause(viewer)}${excludePersonal}${keyset.clause}
      ORDER BY p.is_pinned DESC, p.last_activity_at DESC, p.id ASC
      LIMIT ?`,
    args,
  );
  return { rows: rows.slice(0, limit), hasMore: rows.length > limit };
}

/**
 * Fills one portal cabin with audience-visible items. The `LIMIT 5/7` target is
 * applied after projection: D22-hidden quote posts must not shrink (or empty)
 * the cabin, so keyset pages are fetched until the cabin is full, the stream is
 * exhausted, or `PAGINATION_PAGE_CAP` is reached.
 */
async function loadPortalCabin(
  client: LibsqlClient,
  viewer: SessionActor | null,
  channel: "notes" | "threads",
  limit: number,
  nowMs: number,
  canPin = false,
): Promise<SalonPostListItemDto[]> {
  const items: SalonPostListItemDto[] = [];
  let cursor: ActivityCursor | null = null;
  for (let pages = 0; pages < PAGINATION_PAGE_CAP && items.length < limit; pages += 1) {
    const page = await loadActivityPage(client, viewer, channel, cursor, limit);
    if (page.rows.length === 0) break;
    const projected = await projectRows(
      client,
      page.rows,
      viewer,
      nowMs,
      REPLY_PREVIEW_LIMIT,
      canPin,
    );
    for (const item of projected) {
      if (items.length >= limit) break;
      items.push(item);
    }
    if (!page.hasMore) break;
    const lastRow = page.rows.at(-1);
    if (lastRow === undefined) break;
    cursor = activityCursorOf(lastRow);
  }
  return items;
}

interface MonthlyCount {
  readonly yearMonth: string;
  readonly count: number;
}

async function loadMonthlyCounts(
  client: LibsqlClient,
  viewer: SessionActor | null,
): Promise<MonthlyCount[]> {
  const result = await client.execute({
    sql: `SELECT substr(p.created_at, 1, 7) AS year_month, COUNT(*) AS post_count
            FROM salon_posts p
           WHERE p.channel = 'notes' AND p.deleted_at IS NULL AND ${audienceClause(viewer)}
           GROUP BY year_month
           ORDER BY year_month DESC`,
    args: [],
  });
  return result.rows.map((row) => ({
    yearMonth: readString(row, "year_month"),
    count: readNumber(row, "post_count"),
  }));
}

async function loadNotesPage(
  client: LibsqlClient,
  viewer: SessionActor | null,
  activeMonth: string,
  cursor: ActivityCursor | null,
  limit: number,
  includeGlobalPinned: boolean,
): Promise<{ rows: SalonPostRow[]; hasMore: boolean }> {
  const keyset = createdKeyset(cursor);
  const monthClause = includeGlobalPinned
    ? "(substr(p.created_at, 1, 7) = ? OR p.is_pinned = 1)"
    : "substr(p.created_at, 1, 7) = ?";
  const args: (string | number)[] = [activeMonth, ...keyset.args, limit + 1];
  const rows = await selectPosts(
    client,
    `SELECT ${POST_COLUMNS}
       FROM salon_posts p
      WHERE p.channel = 'notes' AND p.deleted_at IS NULL AND ${audienceClause(viewer)}
        AND ${monthClause}${keyset.clause}
      ORDER BY p.is_pinned DESC, p.created_at DESC, p.id ASC
      LIMIT ?`,
    args,
  );
  return { rows: rows.slice(0, limit), hasMore: rows.length > limit };
}

/** Explicit `YYYY-MM`; invalid values fall back to the newest month with posts. */
function resolveActiveMonth(
  month: string | null | undefined,
  monthlyCounts: readonly MonthlyCount[],
): string | null {
  if (typeof month === "string" && MONTH_PATTERN.test(month)) return month;
  return monthlyCounts[0]?.yearMonth ?? null;
}

async function loadThreadsPage(
  client: LibsqlClient,
  viewer: SessionActor | null,
  filter: SalonThreadsSmartFilter,
  sort: "activity" | "created",
  cursor: ActivityCursor | MonthCursor | null,
  limit: number,
): Promise<{ rows: SalonPostRow[]; hasMore: boolean }> {
  const filterSql =
    filter === "lists"
      ? " AND p.prefix_tag IN ('清单', '书单', '文章单')"
      : filter === "single_work"
        ? ` AND ${referenceCount("p.referenced_work_ids_json")} = 1`
        : filter === "anthology"
          ? ` AND ${referenceCount("p.referenced_work_ids_json")} >= 3`
          : filter === "free"
            ? ` AND ${referenceCount("p.referenced_work_ids_json")} = 0`
            : "";
  const args: (string | number)[] = [];
  let keyset = "";
  let orderBy: string;
  if (sort === "activity") {
    orderBy = "p.is_pinned DESC, p.last_activity_at DESC, p.id ASC";
    const activityKeys = activityKeyset(cursor as ActivityCursor | null);
    keyset = activityKeys.clause;
    args.push(...activityKeys.args);
  } else {
    orderBy = "p.created_at DESC, p.id ASC";
    const createdCursor = cursor as MonthCursor | null;
    if (createdCursor !== null) {
      keyset = " AND (p.created_at < ? OR (p.created_at = ? AND p.id > ?))";
      args.push(createdCursor.createdAt, createdCursor.createdAt, createdCursor.id);
    }
  }
  args.push(limit + 1);
  const rows = await selectPosts(
    client,
    `SELECT ${POST_COLUMNS}
       FROM salon_posts p
      WHERE p.channel = 'threads' AND p.deleted_at IS NULL AND ${audienceClause(viewer)}
        AND COALESCE(p.prefix_tag, '') <> '个人合集'${filterSql}${keyset}
      ORDER BY ${orderBy}
      LIMIT ?`,
    args,
  );
  return { rows: rows.slice(0, limit), hasMore: rows.length > limit };
}

// ---------------------------------------------------------------------------
// Public loaders
// ---------------------------------------------------------------------------

/** Dual-cabin `/salon` portal: 5 latest NOTES + 7 latest THREADS (`08 §3.1`). */
export async function loadSalonPortalView(
  client: LibsqlClient,
  viewer: SessionActor | null,
  now: Date = new Date(),
): Promise<SalonPortalViewDto> {
  const canPin = await canViewerPin(client, viewer);
  const [latestNotes, latestThreads] = await Promise.all([
    loadPortalCabin(client, viewer, "notes", PORTAL_NOTE_LIMIT, now.getTime(), canPin),
    loadPortalCabin(client, viewer, "threads", PORTAL_THREAD_LIMIT, now.getTime(), canPin),
  ]);
  return { latestNotes, latestThreads };
}

/** `/salon/notes` micro-stream with the monthly rail and keyset pagination (`08 §3.2`). */
export async function loadSalonNotesView(
  client: LibsqlClient,
  viewer: SessionActor | null,
  options: { month?: string | null; cursor?: string | null; limit?: number },
  now: Date = new Date(),
): Promise<SalonNotesViewDto> {
  const limit = normalizeLimit(options.limit);
  const [monthlyCounts, canPin] = await Promise.all([
    loadMonthlyCounts(client, viewer),
    canViewerPin(client, viewer),
  ]);
  const explicitMonth =
    typeof options.month === "string" && MONTH_PATTERN.test(options.month) ? options.month : null;
  const activeMonth = resolveActiveMonth(explicitMonth, monthlyCounts);
  if (activeMonth === null) {
    return { activeMonth: null, monthlyCounts: [], items: [], nextCursor: null };
  }
  const includeGlobalPinned =
    explicitMonth === null || explicitMonth === monthlyCounts[0]?.yearMonth;
  let cursor = decodeCreatedCursor(options.cursor);
  let items: SalonPostListItemDto[] = [];
  let nextCursor: string | null = null;
  for (let pages = 0; pages < PAGINATION_PAGE_CAP; pages += 1) {
    const page = await loadNotesPage(
      client,
      viewer,
      activeMonth,
      cursor,
      limit,
      includeGlobalPinned,
    );
    const projected = await projectRows(
      client,
      page.rows,
      viewer,
      now.getTime(),
      REPLY_PREVIEW_LIMIT,
      canPin,
    );
    items = projected;
    // The cursor must follow the SQL ordering of the rows actually fetched: a
    // projected tail skips rows (or drops the cursor entirely) when a page is
    // D22-hidden, stranding older readable notes behind an unreachable page.
    const lastRow = page.rows.at(-1);
    nextCursor = page.hasMore && lastRow !== undefined ? encodeCreatedCursor(lastRow) : null;
    if (items.length > 0 || nextCursor === null || lastRow === undefined) break;
    cursor = createdCursorOf(lastRow);
  }
  return { activeMonth, monthlyCounts, items, nextCursor };
}

/** `/salon/threads` catalog with smart filters, two sorts and keyset pagination (`08 §3.3`). */
export async function loadSalonThreadsView(
  client: LibsqlClient,
  viewer: SessionActor | null,
  options: {
    smartFilter: SalonThreadsSmartFilter;
    sort: "activity" | "created";
    cursor?: string | null;
    limit?: number;
  },
  now: Date = new Date(),
): Promise<SalonThreadsViewDto> {
  const smartFilter = normalizeFilter(options.smartFilter);
  const sort = options.sort === "created" ? "created" : "activity";
  const limit = normalizeLimit(options.limit);
  const canPin = await canViewerPin(client, viewer);
  let current: ActivityCursor | MonthCursor | null =
    sort === "activity" ? decodeActivityCursor(options.cursor) : decodeMonthCursor(options.cursor);
  let items: SalonPostListItemDto[] = [];
  let nextCursor: string | null = null;
  for (let pages = 0; pages < PAGINATION_PAGE_CAP; pages += 1) {
    const page = await loadThreadsPage(client, viewer, smartFilter, sort, current, limit);
    const projected = await projectRows(
      client,
      page.rows,
      viewer,
      now.getTime(),
      REPLY_PREVIEW_LIMIT,
      canPin,
    );
    items = projected;
    // Same rule as the notes stream: the keyset cursor is the last row the
    // query returned, never the last row that survived projection.
    const lastRow = page.rows.at(-1);
    nextCursor =
      page.hasMore && lastRow !== undefined
        ? sort === "activity"
          ? encodeActivityCursor(lastRow)
          : encodeCursor([lastRow.created_at, lastRow.id])
        : null;
    if (items.length > 0 || nextCursor === null || lastRow === undefined) break;
    current =
      sort === "activity"
        ? activityCursorOf(lastRow)
        : { createdAt: lastRow.created_at, id: lastRow.id };
  }
  return { smartFilter, sort, items, nextCursor };
}

async function loadSalonPostById(
  client: LibsqlClient,
  postId: string,
): Promise<SalonPostRow | null> {
  const rows = await selectPosts(
    client,
    `SELECT ${POST_COLUMNS} FROM salon_posts p WHERE p.id = ? LIMIT 1`,
    [postId],
  );
  return rows[0] ?? null;
}

/** `/salon/threads/[id]`: floors, OP-only filter, single-work micro-card and anthology bundle. */
export async function loadSalonThreadDetailView(
  client: LibsqlClient,
  viewer: SessionActor | null,
  threadId: string,
  options: { onlyOp?: boolean } = {},
): Promise<SalonThreadDetailViewDto | null> {
  const row = await loadSalonPostById(client, threadId);
  if (row === null) return null;
  if (row.visibility === "members_only" && viewer === null) return null;

  const sourceIds = row.source_work_id === null ? [] : [row.source_work_id];
  const [sources, cardBundle, repliesByPost, blockedQuotePostIds, anthologyBundle, canPin] =
    await Promise.all([
      sourceIds.length === 0
        ? Promise.resolve(new Map<string, PublicSalonQuoteSource>())
        : loadSalonQuoteSourcesByWorkIds(client, sourceIds, viewer),
      loadCardsByPost(client, [row], viewer),
      loadRepliesForPosts(
        client,
        [row.id],
        DETAIL_REPLY_LIMIT,
        options.onlyOp === true ? row.user_id : undefined,
      ),
      loadBlockedQuotePostIds(client, [row], viewer),
      loadSalonThreadAnthologyBundle(client, row),
      canViewerPin(client, viewer),
    ]);
  const projection = prepareProjection(
    row,
    viewer,
    row.source_work_id === null ? undefined : sources.get(row.source_work_id),
    blockedQuotePostIds.has(row.id),
  );
  if (projection === null) return null;
  const cards = cardBundle.cardsByPost.get(row.id) ?? [];
  const replies = repliesByPost.get(row.id) ?? [];
  const badges = await loadPublicBadgesForRows(client, [
    ...(row.deleted_at === null
      ? [
          {
            key: row.id,
            userId: row.user_id,
            authorId: row.author_id,
            anonymous: row.source_work_id !== null && !sources.has(row.source_work_id),
          },
        ]
      : []),
    ...replies.map((entry) => ({
      key: entry.reply.id,
      userId: entry.reply.user_id,
      authorId: entry.reply.author_id,
    })),
  ]);
  const post = projectPostDto(
    projection,
    cards,
    cardBundle.notesByPost.get(row.id),
    badges.get(row.id),
  );
  if (post === null) return null;
  const publishedSlugSet = new Set(anthologyBundle.works.map((work) => work.slug));
  const anthologyCards = cards.filter((card) => publishedSlugSet.has(card.slug));
  const item = buildListItem(
    row,
    projection,
    post,
    cards,
    replies,
    viewer,
    Date.now(),
    badges,
    canPin,
  );
  return {
    item,
    singleWorkCard: cards.length === 1 ? (cards[0] ?? null) : null,
    anthologyWorks: anthologyCards.length >= 3 ? anthologyCards : [],
  };
}

// ---------------------------------------------------------------------------
// Guest cache shells (`08 §6`, `01 §4 R6`) — never for signed-in viewers.
// ---------------------------------------------------------------------------

async function getSalonPortalViewCached(): Promise<SalonPortalViewDto> {
  "use cache";
  tagCache(
    salonCacheTag.salon(),
    salonCacheTag.salon("notes"),
    salonCacheTag.salon("threads"),
    salonCacheTag.publicProfiles(),
  );
  const handle = await getDatabase();
  return loadSalonPortalView(handle.client, null, new Date());
}

export async function getSalonPortalView(viewer: SessionActor | null): Promise<SalonPortalViewDto> {
  if (viewer !== null) {
    const handle = await getDatabase();
    return loadSalonPortalView(handle.client, viewer, new Date());
  }
  return getSalonPortalViewCached();
}

async function getSalonNotesViewCached(month: string | null): Promise<SalonNotesViewDto> {
  "use cache";
  tagCache(salonCacheTag.salon(), salonCacheTag.salon("notes"), salonCacheTag.publicProfiles());
  const handle = await getDatabase();
  return loadSalonNotesView(handle.client, null, { month }, new Date());
}

export async function getSalonNotesView(month: string | null): Promise<SalonNotesViewDto> {
  // The raw query string is a `"use cache"` key: normalize before caching so an
  // arbitrary `?month=` can neither mint unbounded cache entries nor bypass the
  // `YYYY-MM` contract (invalid values share the `null` → newest-month bucket).
  const normalized = typeof month === "string" && MONTH_PATTERN.test(month) ? month : null;
  return getSalonNotesViewCached(normalized);
}

async function getSalonThreadsViewCached(
  smartFilter: SalonThreadsSmartFilter,
  sort: "activity" | "created",
): Promise<SalonThreadsViewDto> {
  "use cache";
  tagCache(salonCacheTag.salon(), salonCacheTag.salon("threads"), salonCacheTag.publicProfiles());
  const handle = await getDatabase();
  return loadSalonThreadsView(handle.client, null, { smartFilter, sort }, new Date());
}

export async function getSalonThreadsView(
  smartFilter: SalonThreadsSmartFilter,
  sort: "activity" | "created",
): Promise<SalonThreadsViewDto> {
  return getSalonThreadsViewCached(smartFilter, sort);
}
