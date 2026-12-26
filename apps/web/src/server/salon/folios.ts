/**
 * P6 — 展厅 `FOLIOS`（`/salon/folios`）读模型。
 *
 * 设计稿：`Powlshaw V6 Salon Folios Design Spec.md` §3.2 / §3.3 / §4.2 / §4.3。
 * 本模块只读：作品是否陈列完全由作者在创作台勾选的 `works.folio_listed`
 * 决定（`0005_salon_folios.sql` 由主线迁移负责），**不做回填、不做默认收录**，
 * 因此上线即空白，旧稿只有作者自己选择兼收后才会出现。
 *
 * 不变量（写在 SQL 层，不依赖调用方）：
 * - `folio_listed = 1` 且 `visibility` 在观者口径内（guest 仅 `published`，成员另加 `members_only`）；
 * - 每作一次：活动出处用相关子查询取「最新一届」单值，绝不因多活动投稿产生重复行；
 * - 聚合先过滤：主题词计数与「回声」都从同一可见集合派生，无模拟计数；
 * - 正文零图：摘要只输出纯文本，标签与图片标记在服务端剥净。
 *
 * 缓存边界（§4.3）：guest 走 `'use cache'` 外壳，成员读路径永不进入该外壳，
 * 因此 `members_only` 作品不可能经由缓存泄漏给游客。
 */
import { cacheTag as salonCacheTag } from "@powlshaw/contracts";

import { loadPublicBadgesForRows, type PublicAccountBadge } from "../auth/public-badges.ts";
import type { SessionActor } from "../auth/session.ts";
import { loadPenProfileSlugs, withProfileLinks } from "../auth/profile-links.ts";
import { getDatabase } from "../db/index.ts";
import type { LibsqlClient } from "../db/index.ts";
import { isPublicWorkSlug } from "../works/ids.ts";

export const SALON_FOLIOS_VIEWS = ["stream", "catalog"] as const;
export type SalonFoliosView = (typeof SALON_FOLIOS_VIEWS)[number];

export const SALON_FOLIOS_SCOPES = ["all", "standalone", "event"] as const;
export type SalonFoliosScope = (typeof SALON_FOLIOS_SCOPES)[number];

export const SALON_FOLIOS_MODES = ["all", "completed", "serializing", "wip"] as const;
export type SalonFoliosMode = (typeof SALON_FOLIOS_MODES)[number];

export const SALON_FOLIOS_SORTS = ["published", "updated", "done", "wish", "random"] as const;
export type SalonFoliosSort = (typeof SALON_FOLIOS_SORTS)[number];

export const SALON_FOLIOS_PAGE_LIMIT = 20;
export const SALON_FOLIOS_PREVIEW_LIMIT = 4;
export const SALON_FOLIOS_MOTIF_LIMIT = 12;
export const SALON_FOLIOS_MOTIF_MAX_LENGTH = 32;
export const SALON_FOLIOS_QUERY_MAX_LENGTH = 80;
export const SALON_FOLIOS_ECHO_LIMIT = 5;
export const SALON_FOLIOS_EXCERPT_MAX = 96;
export const SALON_FOLIOS_LEAD_EXCERPT_MAX = 88;
export const SALON_FOLIOS_SECONDARY_EXCERPT_MAX = 46;

/** 形态取自 `works.folio_status`（枚举由迁移约束）。 */
export type SalonFolioStatus = "completed" | "serializing" | "wip";

export interface SalonFoliosQuery {
  readonly view: SalonFoliosView;
  readonly scope: SalonFoliosScope;
  readonly mode: SalonFoliosMode;
  readonly motif: string | null;
  readonly sort: SalonFoliosSort;
  readonly cursor: string | null;
  readonly q?: string | null;
}

export type SalonFoliosSearchParams = Readonly<
  Record<string, string | readonly string[] | undefined>
>;

export interface SalonFolioAuthor {
  readonly slug: string;
  readonly displayName: string;
  /**
   * Account homepage for this pen name, present only when the pen is claimed by
   * an active account. Absent values keep the
   * shelf's plain byline text and must not become a link.
   */
  readonly profileSlug?: string;
  readonly avatarUrl?: string;
}

export interface SalonFolioChapter {
  /** 1 基章序，用于「连载 · 第 N 章」。 */
  readonly index: number;
  readonly title: string;
}

export interface SalonFolioEventOrigin {
  readonly slug: string;
  readonly title: string;
}

export interface SalonFolioEntry {
  readonly workId: string;
  readonly slug: string;
  readonly title: string;
  /** 作者自填扉页引语；为空时由正文首段兜底（两者都已成纯文本）。 */
  readonly excerpt: string;
  readonly isPinned: boolean;
  readonly byline: readonly SalonFolioAuthor[];
  readonly membersOnly: boolean;
  readonly motifTag: string;
  readonly status: SalonFolioStatus;
  readonly chapter: SalonFolioChapter | null;
  readonly publishedAt: string;
  readonly updatedAt: string | null;
  readonly coEvent: SalonFolioEventOrigin | null;
  readonly doneCount: number;
  readonly wishCount: number;
}

export interface SalonFolioMotif {
  readonly tag: string;
  readonly count: number;
}

export interface SalonFoliosEcho {
  readonly workSlug: string;
  readonly workTitle: string;
  readonly badge?: PublicAccountBadge;
  readonly displayName: string;
  readonly excerpt: string;
  readonly createdAt: string;
}

export interface SalonFoliosViewDto {
  readonly entries: readonly SalonFolioEntry[];
  readonly motifs: readonly SalonFolioMotif[];
  readonly echoes: readonly SalonFoliosEcho[];
  readonly nextCursor: string | null;
  /** 未加 scope/mode/motif 过滤时是否已有任何可陈列作品（区分首次空态与筛选无结果）。 */
  readonly hasAny: boolean;
}

export interface SalonFoliosPreview {
  readonly entries: readonly SalonFolioEntry[];
  readonly hasAny: boolean;
}

const DEFAULT_QUERY: SalonFoliosQuery = {
  view: "stream",
  scope: "all",
  mode: "all",
  motif: null,
  sort: "published",
  cursor: null,
};

const FOLIO_STATUS_VALUES: readonly SalonFolioStatus[] = ["completed", "serializing", "wip"];

const readString = (value: unknown): string => (typeof value === "string" ? value : "");

const readNullableString = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;

const readCount = (value: unknown): number => {
  const count = typeof value === "number" ? value : Number(value);
  return Number.isFinite(count) && count > 0 ? Math.trunc(count) : 0;
};

const asStatus = (value: unknown): SalonFolioStatus => {
  const raw = readString(value);
  return (FOLIO_STATUS_VALUES as readonly string[]).includes(raw)
    ? (raw as SalonFolioStatus)
    : "completed";
};

function firstParam(value: string | readonly string[] | undefined): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (Array.isArray(value)) {
    const head = value.find(
      (item): item is string => typeof item === "string" && item.trim().length > 0,
    );
    return head === undefined ? null : head.trim();
  }
  return null;
}

function pickEnum<T extends string>(raw: string | null, allowed: readonly T[], fallback: T): T {
  return raw !== null && (allowed as readonly string[]).includes(raw) ? (raw as T) : fallback;
}

/** `?motif=` 只接受短标签；超长或含控制字符的值直接丢弃（也避免缓存键被随意撑大）。 */
function normalizeMotif(raw: string | null): string | null {
  if (raw === null) return null;
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (cleaned.length === 0 || cleaned.length > SALON_FOLIOS_MOTIF_MAX_LENGTH) return null;
  return cleaned;
}

function normalizeSearchQuery(raw: string | null): string | null {
  if (raw === null) return null;
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (cleaned.length === 0) return null;
  return cleaned.slice(0, SALON_FOLIOS_QUERY_MAX_LENGTH);
}

export function parseSalonFoliosQuery(params: SalonFoliosSearchParams = {}): SalonFoliosQuery {
  const q = normalizeSearchQuery(firstParam(params.q));
  return {
    view: pickEnum(firstParam(params.view), SALON_FOLIOS_VIEWS, DEFAULT_QUERY.view),
    scope: pickEnum(firstParam(params.scope), SALON_FOLIOS_SCOPES, DEFAULT_QUERY.scope),
    mode: pickEnum(firstParam(params.mode), SALON_FOLIOS_MODES, DEFAULT_QUERY.mode),
    motif: normalizeMotif(firstParam(params.motif)),
    sort: pickEnum(firstParam(params.sort), SALON_FOLIOS_SORTS, DEFAULT_QUERY.sort),
    cursor: firstParam(params.cursor),
    ...(q !== null ? { q } : {}),
  };
}

// ---------------------------------------------------------------------------
// Keyset 游标：`v2|<sort>|<seed>|<sortValue>|<id>`，base64url。
// `seed` 只服务 `random`：它选中「随缘」轮换切片，随游标一起走，保证翻页全程同序；
// 非法游标一律退回首页。
// ---------------------------------------------------------------------------

const CURSOR_VERSION = "v3";
const LEGACY_CURSOR_VERSION = "v2";
const CURSOR_ID_MAX = 64;
/** `random` 的确定性轮换切片数：每天换一片，翻页期间由游标固定，不随请求重洗。 */
export const SALON_FOLIOS_RANDOM_ROTATIONS = 8;

/** UTC 日序取模：同一天内所有请求得到同一片，跨天自然轮换。 */
export function salonFoliosRandomSeed(now: number = Date.now()): number {
  return Math.floor(now / 86_400_000) % SALON_FOLIOS_RANDOM_ROTATIONS;
}

const ISO_SORT_VALUE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const RANDOM_SORT_VALUE = /^[0-9a-fA-F-]{1,36}$/;
const COUNT_SORT_VALUE = /^\d{1,9}$/;

export function encodeSalonFoliosCursor(
  sort: SalonFoliosSort,
  sortValue: string,
  id: string,
  seed = 0,
  isPinned: 0 | 1 = 0,
): string {
  return Buffer.from(
    `${CURSOR_VERSION}|${sort}|${seed}|${isPinned}|${sortValue}|${id}`,
    "utf8",
  ).toString("base64url");
}

export interface SalonFoliosCursor {
  readonly sort: SalonFoliosSort;
  readonly sortValue: string;
  readonly id: string;
  readonly seed: number;
  readonly isPinned?: 0 | 1;
}

export function decodeSalonFoliosCursor(
  raw: string | null,
  expectedSort: SalonFoliosSort,
): SalonFoliosCursor | null {
  if (raw === null) return null;
  let decoded: string;
  try {
    decoded = Buffer.from(raw, "base64url").toString("utf8");
  } catch {
    return null;
  }
  const parts = decoded.split("|");
  let version: string;
  let sort: string;
  let seedRaw: string;
  let pinnedRaw: string;
  let sortValue: string;
  let id: string;
  if (parts.length === 6) {
    [version, sort, seedRaw, pinnedRaw, sortValue, id] = parts as [
      string,
      string,
      string,
      string,
      string,
      string,
    ];
    if (version !== CURSOR_VERSION) return null;
    if (pinnedRaw !== "0" && pinnedRaw !== "1") return null;
  } else if (parts.length === 5) {
    [version, sort, seedRaw, sortValue, id] = parts as [string, string, string, string, string];
    if (version !== LEGACY_CURSOR_VERSION) return null;
    pinnedRaw = "0";
  } else {
    return null;
  }
  if (sort !== expectedSort) return null;
  if (!(SALON_FOLIOS_SORTS as readonly string[]).includes(sort)) return null;
  if (!/^\d{1,2}$/.test(seedRaw)) return null;
  const seed = Number(seedRaw);
  if (!Number.isInteger(seed) || seed < 0 || seed >= SALON_FOLIOS_RANDOM_ROTATIONS) return null;
  if (id.length === 0 || id.length > CURSOR_ID_MAX || !/^[A-Za-z0-9_-]+$/.test(id)) return null;
  const valuePattern =
    expectedSort === "random"
      ? RANDOM_SORT_VALUE
      : expectedSort === "done" || expectedSort === "wish"
        ? COUNT_SORT_VALUE
        : ISO_SORT_VALUE;
  if (!valuePattern.test(sortValue)) return null;
  return {
    sort: sort as SalonFoliosSort,
    sortValue,
    id,
    seed,
    ...(pinnedRaw === "1" ? { isPinned: 1 as const } : {}),
  };
}

// ---------------------------------------------------------------------------
// SQL 拼装：所有可见性条件集中在这里，任何聚合都先套同一套谓词。
// ---------------------------------------------------------------------------

interface SqlParts {
  readonly clauses: string[];
  readonly args: (string | number)[];
}

/** 已撤下（`taken_down_at` 非空）的活动不再作为作品出处，也不参与「兼发」筛选。 */
const EVENT_LINK = (alias: string): string =>
  `EXISTS (SELECT 1 FROM event_submissions es
             JOIN events e ON e.id = es.event_id
            WHERE es.work_id = ${alias}.id
              AND es.advancement_status <> 'withdrawn'
              AND e.taken_down_at IS NULL)`;

function pushVisibility(parts: SqlParts, alias: string, isMember: boolean): void {
  parts.clauses.push(`${alias}.folio_listed = 1`);
  parts.clauses.push(
    isMember
      ? `${alias}.visibility IN ('published','members_only')`
      : `${alias}.visibility = 'published'`,
  );
}

function pushScope(parts: SqlParts, alias: string, scope: SalonFoliosScope): void {
  if (scope === "standalone") {
    parts.clauses.push(
      `NOT EXISTS (SELECT 1 FROM event_submissions es
                     JOIN events e ON e.id = es.event_id
                    WHERE es.work_id = ${alias}.id
                      AND es.advancement_status <> 'withdrawn'
                      AND e.taken_down_at IS NULL)`,
    );
    return;
  }
  if (scope === "event") {
    parts.clauses.push(EVENT_LINK(alias));
  }
}

function pushMode(parts: SqlParts, alias: string, mode: SalonFoliosMode): void {
  if (mode === "all") return;
  parts.clauses.push(`${alias}.folio_status = ?`);
  parts.args.push(mode);
}

function pushMotif(parts: SqlParts, alias: string, motif: string | null): void {
  if (motif === null) return;
  parts.clauses.push(`${alias}.motif_tag = ?`);
  parts.args.push(motif);
}

function escapeFolioLike(term: string): string {
  return term.replace(/[\\%_]/gu, (m) => `\\${m}`);
}

function pushSearchQuery(parts: SqlParts, alias: string, q: string | null | undefined): void {
  const trimmed = q?.trim() ?? "";
  if (trimmed.length === 0) return;
  const pattern = `%${escapeFolioLike(trimmed)}%`;
  parts.clauses.push(
    `(${alias}.title LIKE ? ESCAPE '\\'
      OR ${alias}.motif_tag LIKE ? ESCAPE '\\'
      OR ${alias}.subtitle_hook LIKE ? ESCAPE '\\'
      OR EXISTS (
        SELECT 1 FROM work_authors wa
        JOIN authors a ON a.id = wa.author_id
        WHERE wa.work_id = ${alias}.id AND a.claimed_by_user_id IS NOT NULL AND a.display_name LIKE ? ESCAPE '\\'
      ))`,
  );
  parts.args.push(pattern, pattern, pattern, pattern);
}

/** `random` 用 `id` 的确定性切片做全序（同一 `seed` 内稳定、跨天轮换），不依赖数据库随机函数。 */
export function salonFolioRandomSortValue(id: string, seed: number): string {
  const start = 1 + seed * 4;
  return id.slice(start - 1, start - 1 + 10);
}

const RANDOM_SLICE_LENGTH = 10;

const DONE_COUNT_EXPR = `(SELECT COUNT(*) FROM work_marks wm WHERE wm.target_type = 'work' AND wm.is_public = 1 AND wm.read_status = 'done' AND wm.target_id = w.id)`;
const WISH_COUNT_EXPR = `(SELECT COUNT(*) FROM work_marks wm WHERE wm.target_type = 'work' AND wm.is_public = 1 AND wm.read_status = 'wish' AND wm.target_id = w.id)`;

function sortExpression(sort: SalonFoliosSort, seed: number): string {
  if (sort === "updated") {
    return "COALESCE(w.content_updated_at, w.initial_published_at, w.created_at)";
  }
  if (sort === "done") {
    return DONE_COUNT_EXPR;
  }
  if (sort === "wish") {
    return WISH_COUNT_EXPR;
  }
  if (sort === "random") {
    return `substr(w.id, ${1 + seed * 4}, ${RANDOM_SLICE_LENGTH})`;
  }
  return "COALESCE(w.initial_published_at, w.created_at)";
}

interface FolioWorkRow {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly subtitleHook: string;
  readonly contentHtmlHead: string;
  readonly motifTag: string;
  readonly visibility: string;
  readonly folioPinned: 0 | 1;
  readonly folioStatus: string;
  readonly initialPublishedAt: string | null;
  readonly contentUpdatedAt: string | null;
  readonly createdAt: string;
  readonly doneCountSort: number;
  readonly wishCountSort: number;
}

const WORK_SELECT = `SELECT
    w.id AS id,
    w.slug AS slug,
    w.title AS title,
    w.subtitle_hook AS subtitle_hook,
    CASE WHEN trim(w.subtitle_hook) = '' THEN substr(w.content_html, 1, 2000) ELSE '' END AS content_html_head,
    w.motif_tag AS motif_tag,
    w.visibility AS visibility,
    w.folio_pinned AS folio_pinned,
    folio_status AS folio_status,
    w.initial_published_at AS initial_published_at,
    w.content_updated_at AS content_updated_at,
    w.created_at AS created_at,
    ${DONE_COUNT_EXPR} AS done_count_sort,
    ${WISH_COUNT_EXPR} AS wish_count_sort
  FROM works w`;

interface RawRow {
  readonly [key: string]: unknown;
}

function rowValue(row: unknown, key: string): unknown {
  return typeof row === "object" && row !== null ? (row as RawRow)[key] : undefined;
}

const HTML_BLOCK_TAGS =
  /<\/?(?:p|div|br|li|ul|ol|h[1-6]|blockquote|section|article|tr|td|th|figure|figcaption)\b[^>]*>/gi;

/** 正文 → 纯文本：先整块删掉 script/style，再剥标签、解码少量实体、折叠空白。 */
export function toSalonFolioPlainText(html: string, limit = SALON_FOLIOS_EXCERPT_MAX): string {
  if (html.length === 0) return "";
  const stripped = html
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(HTML_BLOCK_TAGS, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
  if (stripped.length <= limit) return stripped;
  return `${stripped.slice(0, limit).trimEnd()}…`;
}

function excerptFor(row: FolioWorkRow): string {
  const hook = row.subtitleHook.trim();
  if (hook.length > 0) return toSalonFolioPlainText(hook);
  // Strip any incomplete trailing HTML tag produced by SQL substr() slicing.
  const safeHead = row.contentHtmlHead.replace(/<[^>]*$/u, "");
  return toSalonFolioPlainText(safeHead);
}

function toWorkRow(raw: unknown): FolioWorkRow {
  return {
    id: readString(rowValue(raw, "id")),
    slug: readString(rowValue(raw, "slug")),
    title: readString(rowValue(raw, "title")),
    subtitleHook: readString(rowValue(raw, "subtitle_hook")),
    contentHtmlHead: readString(rowValue(raw, "content_html_head")),
    motifTag: readString(rowValue(raw, "motif_tag")),
    visibility: readString(rowValue(raw, "visibility")),
    folioPinned: readCount(rowValue(raw, "folio_pinned")) === 1 ? 1 : 0,
    folioStatus: readString(rowValue(raw, "folio_status")),
    initialPublishedAt: readNullableString(rowValue(raw, "initial_published_at")),
    contentUpdatedAt: readNullableString(rowValue(raw, "content_updated_at")),
    createdAt: readString(rowValue(raw, "created_at")),
    doneCountSort: readCount(rowValue(raw, "done_count_sort")),
    wishCountSort: readCount(rowValue(raw, "wish_count_sort")),
  };
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(",");
}

async function loadAuthors(
  client: LibsqlClient,
  workIds: readonly string[],
): Promise<Map<string, SalonFolioAuthor[]>> {
  const byWork = new Map<string, SalonFolioAuthor[]>();
  if (workIds.length === 0) return byWork;
  const result = await client.execute({
    sql: `SELECT wa.work_id AS work_id, a.slug AS slug, a.display_name AS display_name
            FROM work_authors wa
            JOIN authors a ON a.id = wa.author_id
           WHERE wa.work_id IN (${placeholders(workIds.length)})
             AND a.claimed_by_user_id IS NOT NULL
           ORDER BY wa.sort_order ASC, wa.author_id ASC`,
    args: [...workIds],
  });
  for (const raw of result.rows) {
    const workId = readString(rowValue(raw, "work_id"));
    const slug = readString(rowValue(raw, "slug"));
    const displayName = readString(rowValue(raw, "display_name")).trim();
    if (workId.length === 0 || !isPublicWorkSlug(slug) || displayName.length === 0) continue;
    const list = byWork.get(workId) ?? [];
    list.push({ slug, displayName });
    byWork.set(workId, list);
  }
  return byWork;
}

async function loadChapters(
  client: LibsqlClient,
  workIds: readonly string[],
  isMember: boolean,
): Promise<Map<string, SalonFolioChapter>> {
  const byWork = new Map<string, SalonFolioChapter>();
  if (workIds.length === 0) return byWork;
  const result = await client.execute({
    sql: `SELECT work_id, title, sort_order
            FROM (
              SELECT work_id, title, sort_order,
                     ROW_NUMBER() OVER (PARTITION BY work_id ORDER BY sort_order DESC, id DESC) AS rn
                FROM work_chapters
               WHERE work_id IN (${placeholders(workIds.length)})
                 AND ${isMember ? "visibility IN ('published', 'members_only')" : "visibility = 'published'"}
            )
           WHERE rn = 1`,
    args: [...workIds],
  });
  for (const raw of result.rows) {
    const workId = readString(rowValue(raw, "work_id"));
    const title = readString(rowValue(raw, "title")).trim();
    if (workId.length === 0) continue;
    const index = Math.max(0, readCount(rowValue(raw, "sort_order"))) + 1;
    byWork.set(workId, { index, title });
  }
  return byWork;
}

/** 活动出处取「最新一届」单值：一次批量查询代替每行两次关联子查询。 */
async function loadCoEvents(
  client: LibsqlClient,
  workIds: readonly string[],
): Promise<Map<string, NonNullable<SalonFolioEntry["coEvent"]>>> {
  const byWork = new Map<string, NonNullable<SalonFolioEntry["coEvent"]>>();
  if (workIds.length === 0) return byWork;
  const result = await client.execute({
    sql: `SELECT work_id, event_slug, event_title
            FROM (
              SELECT es.work_id AS work_id,
                     e.slug AS event_slug,
                     e.title AS event_title,
                     ROW_NUMBER() OVER (
                       PARTITION BY es.work_id
                       ORDER BY e.edition_number DESC, e.created_at DESC, e.id DESC
                     ) AS rn
                FROM event_submissions es
                JOIN events e ON e.id = es.event_id
               WHERE es.work_id IN (${placeholders(workIds.length)})
                 AND es.advancement_status <> 'withdrawn'
                 AND e.taken_down_at IS NULL
            )
           WHERE rn = 1`,
    args: [...workIds],
  });
  for (const raw of result.rows) {
    const workId = readString(rowValue(raw, "work_id"));
    const slug = readString(rowValue(raw, "event_slug"));
    const title = readString(rowValue(raw, "event_title"));
    if (workId.length === 0 || slug.length === 0 || title.length === 0) continue;
    byWork.set(workId, { slug, title });
  }
  return byWork;
}

async function loadMotifs(
  client: LibsqlClient,
  query: SalonFoliosQuery,
  isMember: boolean,
): Promise<SalonFolioMotif[]> {
  const parts: SqlParts = { clauses: [], args: [] };
  pushVisibility(parts, "w", isMember);
  pushScope(parts, "w", query.scope);
  pushMode(parts, "w", query.mode);
  parts.clauses.push("w.motif_tag <> ''");
  const result = await client.execute({
    sql: `SELECT w.motif_tag AS tag, COUNT(*) AS tag_count
            FROM works w
           WHERE ${parts.clauses.join(" AND ")}
           GROUP BY w.motif_tag
           ORDER BY tag_count DESC, tag ASC
           LIMIT ${SALON_FOLIOS_MOTIF_LIMIT}`,
    args: parts.args,
  });
  const motifs: SalonFolioMotif[] = [];
  for (const raw of result.rows) {
    const tag = readString(rowValue(raw, "tag")).trim();
    const count = readCount(rowValue(raw, "tag_count"));
    if (tag.length === 0 || count === 0) continue;
    motifs.push({ tag, count });
  }
  return motifs;
}

async function loadEchoes(client: LibsqlClient, isMember: boolean): Promise<SalonFoliosEcho[]> {
  const parts: SqlParts = { clauses: [], args: [] };
  pushVisibility(parts, "w", isMember);
  const result = await client.execute({
    sql: `SELECT w.slug AS work_slug,
                 w.title AS work_title,
                 c.id, c.user_id, c.author_id, c.is_work_author_anon, CASE WHEN c.is_work_author_anon=1 THEN '匿名' WHEN c.author_id IS NULL THEN c.display_name ELSE a.display_name END AS display_name,
                 c.content_html AS content_html,
                 c.created_at AS created_at
            FROM comments c
            LEFT JOIN authors a ON a.id=c.author_id AND a.claimed_by_user_id IS NOT NULL
            JOIN works w ON w.id = c.work_id
           WHERE c.deleted_at IS NULL AND c.has_heimu_spoiler = 0
             AND c.content_html NOT LIKE '%ps-block-heimu%'
             AND c.content_html NOT LIKE '%data-heimu%'
             AND (c.parent_comment_id IS NULL OR NOT EXISTS (
               WITH RECURSIVE anc(id) AS (
                 SELECT c.parent_comment_id
                 UNION
                 SELECT pc.parent_comment_id FROM comments pc JOIN anc ON pc.id = anc.id
                  WHERE pc.parent_comment_id IS NOT NULL
               )
               SELECT 1 FROM anc JOIN comments pc ON pc.id = anc.id
                WHERE pc.has_heimu_spoiler = 1
                   OR pc.content_html LIKE '%ps-block-heimu%'
                   OR pc.content_html LIKE '%data-heimu%'
             ))
             AND ${parts.clauses.join(" AND ")}
           ORDER BY c.created_at DESC, c.id DESC
           LIMIT ${SALON_FOLIOS_ECHO_LIMIT}`,
    args: parts.args,
  });
  const badges = await loadPublicBadgesForRows(
    client,
    result.rows.map((row) => ({
      key: readString(rowValue(row, "id")),
      userId: readString(rowValue(row, "user_id")) || null,
      authorId: readString(rowValue(row, "author_id")) || null,
      anonymous: readCount(rowValue(row, "is_work_author_anon")) === 1,
    })),
  );
  const echoes: SalonFoliosEcho[] = [];
  for (const raw of result.rows) {
    const workSlug = readString(rowValue(raw, "work_slug"));
    const workTitle = readString(rowValue(raw, "work_title")).trim();
    const displayName = readString(rowValue(raw, "display_name")).trim();
    const excerpt = toSalonFolioPlainText(readString(rowValue(raw, "content_html")), 80);
    const createdAt = readString(rowValue(raw, "created_at"));
    if (!isPublicWorkSlug(workSlug) || workTitle.length === 0 || excerpt.length === 0) continue;
    const badge = badges.get(readString(rowValue(raw, "id")));
    echoes.push({
      workSlug,
      workTitle,
      displayName: !rowValue(raw, "author_id") && badge ? badge.nickname : displayName,
      ...(badge ? { badge } : {}),
      excerpt,
      createdAt,
    });
  }
  return echoes;
}

async function hasAnyVisibleFolio(client: LibsqlClient, isMember: boolean): Promise<boolean> {
  const parts: SqlParts = { clauses: [], args: [] };
  pushVisibility(parts, "w", isMember);
  const result = await client.execute({
    sql: `SELECT COUNT(*) AS total FROM works w WHERE ${parts.clauses.join(" AND ")}`,
    args: parts.args,
  });
  return readCount(rowValue(result.rows[0], "total")) > 0;
}

interface PageRow {
  readonly works: FolioWorkRow[];
  readonly nextCursor: string | null;
}

async function loadPage(
  client: LibsqlClient,
  query: SalonFoliosQuery,
  isMember: boolean,
  limit: number,
): Promise<PageRow> {
  const parts: SqlParts = { clauses: [], args: [] };
  pushVisibility(parts, "w", isMember);
  pushScope(parts, "w", query.scope);
  pushMode(parts, "w", query.mode);
  pushMotif(parts, "w", query.motif);
  pushSearchQuery(parts, "w", query.q);

  // `random` 的轮换片由游标带过翻页；首页按当天日序选片，绝不逐页重洗。
  const cursor = decodeSalonFoliosCursor(query.cursor, query.sort);
  const seed = query.sort === "random" ? (cursor?.seed ?? salonFoliosRandomSeed()) : 0;
  const expr = sortExpression(query.sort, seed);
  const pinFirst = query.sort !== "random";
  if (cursor !== null) {
    const isNumericSort = query.sort === "done" || query.sort === "wish";
    const cursorVal: string | number = isNumericSort ? Number(cursor.sortValue) : cursor.sortValue;
    if (pinFirst) {
      const cursorPinned = cursor.isPinned ?? 0;
      parts.clauses.push(
        `(w.folio_pinned < ? OR (w.folio_pinned = ? AND (${expr} < ? OR (${expr} = ? AND w.id < ?))))`,
      );
      parts.args.push(cursorPinned, cursorPinned, cursorVal, cursorVal, cursor.id);
    } else {
      parts.clauses.push(`(${expr} < ? OR (${expr} = ? AND w.id < ?))`);
      parts.args.push(cursorVal, cursorVal, cursor.id);
    }
  }

  const orderBy = pinFirst
    ? `ORDER BY w.folio_pinned DESC, ${expr} DESC, w.id DESC`
    : `ORDER BY ${expr} DESC, w.id DESC`;
  // 多取一条只为判断是否还有下一页，不进入输出。
  const result = await client.execute({
    sql: `${WORK_SELECT}
           WHERE ${parts.clauses.join(" AND ")}
           ${orderBy}
           LIMIT ${limit + 1}`,
    args: parts.args,
  });
  const rows = result.rows
    .map(toWorkRow)
    .filter((row) => row.id.length > 0 && isPublicWorkSlug(row.slug));
  const pageRows = rows.slice(0, limit);
  const last = pageRows.at(-1) ?? null;
  const nextCursor =
    rows.length > limit && last !== null
      ? encodeSalonFoliosCursor(
          query.sort,
          query.sort === "random"
            ? salonFolioRandomSortValue(last.id, seed)
            : query.sort === "done"
              ? String(last.doneCountSort)
              : query.sort === "wish"
                ? String(last.wishCountSort)
                : query.sort === "updated"
                  ? (last.contentUpdatedAt ?? last.initialPublishedAt ?? last.createdAt)
                  : (last.initialPublishedAt ?? last.createdAt),
          last.id,
          seed,
          pinFirst ? last.folioPinned : 0,
        )
      : null;
  return { works: pageRows, nextCursor };
}

async function projectEntries(
  client: LibsqlClient,
  works: readonly FolioWorkRow[],
  isMember: boolean,
): Promise<SalonFolioEntry[]> {
  if (works.length === 0) return [];
  const workIds = works.map((work) => work.id);
  const serializingIds = works
    .filter((work) => asStatus(work.folioStatus) === "serializing")
    .map((work) => work.id);
  const [authors, chapters, coEvents] = await Promise.all([
    loadAuthors(client, workIds),
    loadChapters(client, serializingIds, isMember),
    loadCoEvents(client, workIds),
  ]);
  // D80: the shelf resolves a pen to its account homepage through the same
  // resolver the book page uses; an unlinked pen keeps its plain name.
  const shelfPens = new Set<string>();
  for (const list of authors.values()) {
    for (const pen of list) shelfPens.add(pen.slug);
  }
  const shelfLinks = await loadPenProfileSlugs(client, shelfPens);
  return works.map((work) => {
    const status = asStatus(work.folioStatus);
    const chapter = status === "serializing" ? (chapters.get(work.id) ?? null) : null;
    return {
      workId: work.id,
      slug: work.slug,
      title: work.title,
      excerpt: excerptFor(work),
      isPinned: work.folioPinned === 1,
      byline: withProfileLinks(authors.get(work.id) ?? [], shelfLinks),
      membersOnly: work.visibility === "members_only",
      motifTag: work.motifTag.trim(),
      status,
      chapter,
      publishedAt: work.initialPublishedAt ?? work.createdAt,
      updatedAt: work.contentUpdatedAt,
      coEvent: coEvents.get(work.id) ?? null,
      doneCount: work.doneCountSort,
      wishCount: work.wishCountSort,
    };
  });
}

/**
 * 纯读路径：调用方自己持有 client（测试与成员读路径都用它）。
 * 成员视角会额外纳入 `members_only`；游客视角永不返回它们。
 */
export async function loadSalonFoliosView(
  client: LibsqlClient,
  viewer: SessionActor | null,
  query: SalonFoliosQuery,
  limit: number = SALON_FOLIOS_PAGE_LIMIT,
): Promise<SalonFoliosViewDto> {
  const isMember = viewer !== null;
  const [page, motifs, echoes, hasAny] = await Promise.all([
    loadPage(client, query, isMember, limit),
    loadMotifs(client, query, isMember),
    loadEchoes(client, isMember),
    hasAnyVisibleFolio(client, isMember),
  ]);
  const entries = await projectEntries(client, page.works, isMember);
  return { entries, motifs, echoes, nextCursor: page.nextCursor, hasAny };
}

/** `/salon` 门廊预览：只取前 4 条，不跑主题词与回声。 */
export async function loadSalonFoliosPreview(
  client: LibsqlClient,
  viewer: SessionActor | null,
  limit: number = SALON_FOLIOS_PREVIEW_LIMIT,
): Promise<SalonFoliosPreview> {
  const isMember = viewer !== null;
  const query: SalonFoliosQuery = { ...DEFAULT_QUERY };
  const [page, hasAny] = await Promise.all([
    loadPage(client, query, isMember, limit),
    hasAnyVisibleFolio(client, isMember),
  ]);
  return { entries: await projectEntries(client, page.works, isMember), hasAny };
}

// ---------------------------------------------------------------------------
// 缓存外壳：guest 才进 `'use cache'`；成员始终直读数据库。
// Profile keys stay server-side. The aggregate tag covers batches exceeding the tag limit.
async function tagFolioProfiles(
  client: LibsqlClient,
  view: SalonFoliosPreview | SalonFoliosViewDto,
) {
  const slugs = new Set<string>();
  for (const entry of view.entries) {
    for (const pen of entry.byline) {
      if (pen.profileSlug) slugs.add(pen.profileSlug);
    }
  }
  if ("echoes" in view)
    for (const echo of view.echoes) {
      if (echo.badge) slugs.add(echo.badge.slug);
    }
  if (slugs.size === 0) return;
  const ids = await client.execute({
    sql: `SELECT id FROM users WHERE public_profile_slug IN (${placeholders(slugs.size)}) LIMIT 100`,
    args: [...slugs],
  });
  const { cacheTag } = await import("next/cache");
  for (const row of ids.rows) cacheTag(salonCacheTag.user(readString(rowValue(row, "id"))));
}

async function getSalonFoliosViewCached(
  query: SalonFoliosQuery,
  limit: number,
): Promise<SalonFoliosViewDto> {
  "use cache";
  const { cacheTag, cacheLife } = await import("next/cache");
  cacheLife("minutes");
  cacheTag(salonCacheTag.salon(), salonCacheTag.salon("folios"), salonCacheTag.publicProfiles());
  const handle = await getDatabase();
  const view = await loadSalonFoliosView(handle.client, null, query, limit);
  await tagFolioProfiles(handle.client, view);
  return view;
}

export async function getSalonFoliosView(
  viewer: SessionActor | null,
  query: SalonFoliosQuery,
  limit: number = SALON_FOLIOS_PAGE_LIMIT,
): Promise<SalonFoliosViewDto> {
  if (viewer !== null) {
    const handle = await getDatabase();
    return loadSalonFoliosView(handle.client, viewer, query, limit);
  }
  return getSalonFoliosViewCached(query, limit);
}

async function getSalonFoliosPreviewCached(limit: number): Promise<SalonFoliosPreview> {
  "use cache";
  const { cacheTag, cacheLife } = await import("next/cache");
  cacheLife("minutes");
  cacheTag(salonCacheTag.salon(), salonCacheTag.salon("folios"), salonCacheTag.publicProfiles());
  const handle = await getDatabase();
  const view = await loadSalonFoliosPreview(handle.client, null, limit);
  await tagFolioProfiles(handle.client, view);
  return view;
}

export async function getSalonFoliosPreview(
  viewer: SessionActor | null,
  limit: number = SALON_FOLIOS_PREVIEW_LIMIT,
): Promise<SalonFoliosPreview> {
  if (viewer !== null) {
    const handle = await getDatabase();
    return loadSalonFoliosPreview(handle.client, viewer, limit);
  }
  return getSalonFoliosPreviewCached(limit);
}
