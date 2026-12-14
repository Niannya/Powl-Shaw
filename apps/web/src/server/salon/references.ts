/**
 * P6 — 讨论室自动作品引用解析（08 §3.1 / §4 R1 / `D22`、`D48`、`D71`、`D75`）。
 *
 * 服务端在发帖 / 编辑时解析正文里的三种站内引用语法：
 * - `/works/[slug]` 不可变公开 slug 链接；
 * - `@slug` 正文提及；
 * - `[[标题]]` 按 `works.title` 精确匹配（冲突取 `initial_published_at` 最新一篇，
 *   并列按 `id` 升序取第一条）。
 *
 * 围栏代码块与行内代码（含跨行、同长反引号分隔）中的片段一律忽略；抽取阶段只
 * 保留首现顺序与病态输入扫描护栏，按 workId 去重后的 30 篇截断发生在 resolve，
 * 最终写入 `salon_posts.referenced_work_ids_json`。
 * 可见性规则：`draft / pending_review / submitted_sealed` 一律丢弃，
 * `members_only` 仅在 `allowMembersOnly` 时保留。所有值均以参数绑定的
 * `IN (...)` 单条 SQL 读取，绝不拼接正文。
 */
import type { LibsqlClient } from "../db/index.ts";
import { isPublicWorkSlug } from "../works/ids.ts";
import { loadSalonWorkMicroCards } from "./microcards.ts";
import type { SalonReferenceResolveOptions } from "./microcards.ts";

export type { SalonReferenceResolveOptions };

/** `referenced_work_ids_json` 硬上限（08 §3.1，`referenced_work_ids_json` 自动引用）。 */
export const SALON_REFERENCE_MAX = 30;

const WIKI_TITLE_MAX = 160;
/** 抽取扫描上限：仅防病态输入，不能早于 resolve 的 workId 去重截断（`R-F1`）。 */
const SALON_REFERENCE_SCAN_LIMIT = SALON_REFERENCE_MAX * 4;
const SLUG_TOKEN = "[a-z0-9][a-z0-9-]*";
const REFERENCE_PATTERN = new RegExp(
  [
    `\\/works\\/(?<slug>${SLUG_TOKEN})`,
    `@(?<mention>${SLUG_TOKEN})`,
    `\\[\\[(?<wiki>[^\\[\\]]{1,${WIKI_TITLE_MAX}})\\]\\]`,
  ].join("|"),
  "g",
);

const IN_CHUNK = 100;

export interface SalonReferenceMention {
  readonly kind: "mention" | "wiki_title" | "slug";
  readonly raw: string;
  readonly value: string;
}

export interface ResolvedSalonReference {
  readonly workId: string;
  readonly slug: string;
  readonly title: string;
  readonly visibility: "published" | "members_only";
  readonly creditsRevealed: boolean;
}

interface ReferenceWorkRow {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly visibility: string;
  readonly initial_published_at: string | null;
  readonly credits_revealed: number | null;
}

const readString = (value: unknown): string => (typeof value === "string" ? value : "");

/** 行内代码：同长反引号回引，允许段内跨行，但不跨空行（Markdown 段落边界）。 */
const INLINE_CODE_PATTERN = /(`+)([\s\S]*?)\1/g;

function maskInlineCode(paragraph: string): string {
  return paragraph.replace(INLINE_CODE_PATTERN, (chunk) => " ".repeat(chunk.length));
}

/**
 * 用等长空白遮蔽围栏代码块与行内代码，保留其余正文的匹配位置。
 * 先按空行切段再处理行内代码：Markdown 行内代码不跨段，孤立反引号因此不会与
 * 后文的反引号误配对，把整段正文（含真实引用）一并吞掉。
 */
function maskCodeSpans(markdown: string): string {
  const fenced = markdown.replace(/```[\s\S]*?(?:```|$)/g, (chunk) => " ".repeat(chunk.length));
  return fenced
    .split(/\r?\n[ \t]*\r?\n/)
    .map((paragraph) => maskInlineCode(paragraph))
    .join("\n\n");
}

function readMention(
  groups: Record<string, string | undefined>,
  raw: string,
): SalonReferenceMention | null {
  const slug = groups["slug"];
  if (slug !== undefined) {
    if (!isPublicWorkSlug(slug)) return null;
    return { kind: "slug", raw, value: slug };
  }
  const mention = groups["mention"];
  if (mention !== undefined) {
    if (!isPublicWorkSlug(mention)) return null;
    return { kind: "mention", raw, value: mention };
  }
  const wiki = groups["wiki"];
  if (wiki !== undefined) {
    const title = wiki.trim();
    if (title.length === 0 || title.length > WIKI_TITLE_MAX) return null;
    return { kind: "wiki_title", raw, value: title };
  }
  return null;
}

/** 抽取正文中的引用，忽略代码块，同语法去重保序，仅受病态输入扫描上限约束。 */
export function extractSalonReferenceMentions(markdown: string): SalonReferenceMention[] {
  if (typeof markdown !== "string" || markdown.length === 0) return [];
  const masked = maskCodeSpans(markdown);
  const mentions: SalonReferenceMention[] = [];
  const seen = new Set<string>();
  for (const match of masked.matchAll(REFERENCE_PATTERN)) {
    const mention = readMention(match.groups ?? {}, match[0]);
    if (!mention) continue;
    const key = `${mention.kind}:${mention.value}`;
    if (seen.has(key)) continue;
    seen.add(key);
    mentions.push(mention);
    if (mentions.length >= SALON_REFERENCE_SCAN_LIMIT) break;
  }
  return mentions;
}

function visibilityAllowed(row: ReferenceWorkRow, options: SalonReferenceResolveOptions): boolean {
  if (row.visibility === "published") return true;
  return options.allowMembersOnly === true && row.visibility === "members_only";
}

function collectCandidates(mentions: readonly SalonReferenceMention[]): {
  slugs: string[];
  titles: string[];
} {
  const slugs: string[] = [];
  const titles: string[] = [];
  const seenSlugs = new Set<string>();
  const seenTitles = new Set<string>();
  for (const mention of mentions) {
    if (mention === null || typeof mention !== "object") continue;
    const value = readString(mention.value).trim();
    if (value.length === 0) continue;
    if (mention.kind === "wiki_title") {
      if (value.length > WIKI_TITLE_MAX || seenTitles.has(value)) continue;
      seenTitles.add(value);
      titles.push(value);
    } else {
      if (!isPublicWorkSlug(value) || seenSlugs.has(value)) continue;
      seenSlugs.add(value);
      slugs.push(value);
    }
  }
  return { slugs, titles };
}

/** 单条 `IN (...)` 查询读取 slug / 标题候选；常规 ≤ 30 篇调用只发一次 SQL。 */
async function loadReferenceCandidates(
  client: LibsqlClient,
  slugs: readonly string[],
  titles: readonly string[],
): Promise<ReferenceWorkRow[]> {
  const rows: ReferenceWorkRow[] = [];
  const batches = Math.max(Math.ceil(slugs.length / IN_CHUNK), Math.ceil(titles.length / IN_CHUNK));
  for (let index = 0; index < batches; index += 1) {
    const slugChunk = slugs.slice(index * IN_CHUNK, (index + 1) * IN_CHUNK);
    const titleChunk = titles.slice(index * IN_CHUNK, (index + 1) * IN_CHUNK);
    const clauses: string[] = [];
    const args: string[] = [];
    if (slugChunk.length > 0) {
      clauses.push(`w.slug IN (${slugChunk.map(() => "?").join(",")})`);
      args.push(...slugChunk);
    }
    if (titleChunk.length > 0) {
      clauses.push(`w.title IN (${titleChunk.map(() => "?").join(",")})`);
      args.push(...titleChunk);
    }
    if (clauses.length === 0) continue;
    const result = await client.execute({
      sql: `SELECT w.id AS id, w.slug AS slug, w.title AS title, w.visibility AS visibility,
                   w.initial_published_at AS initial_published_at,
                   CASE WHEN EXISTS (
                     SELECT 1 FROM work_authors pending_credit
                      WHERE pending_credit.work_id = w.id AND pending_credit.is_revealed <> 1
                   ) THEN 0 ELSE 1 END AS credits_revealed
              FROM works w
             WHERE w.visibility IN ('published', 'members_only')
               AND (${clauses.join(" OR ")})
             ORDER BY w.initial_published_at DESC, w.id ASC`,
      args,
    });
    for (const raw of result.rows) {
      const row = raw as unknown as ReferenceWorkRow;
      rows.push({
        id: readString(row.id),
        slug: readString(row.slug),
        title: readString(row.title),
        visibility: readString(row.visibility),
        initial_published_at:
          typeof row.initial_published_at === "string" ? row.initial_published_at : null,
        credits_revealed: Number(row.credits_revealed ?? 1),
      });
    }
  }
  return rows;
}

function indexCandidates(rows: readonly ReferenceWorkRow[]): {
  bySlug: Map<string, ReferenceWorkRow>;
  byTitle: Map<string, ReferenceWorkRow[]>;
} {
  const bySlug = new Map<string, ReferenceWorkRow>();
  const byTitle = new Map<string, ReferenceWorkRow[]>();
  for (const row of rows) {
    if (row.id.length === 0 || !isPublicWorkSlug(row.slug)) continue;
    if (!bySlug.has(row.slug)) bySlug.set(row.slug, row);
    const list = byTitle.get(row.title);
    if (list) list.push(row);
    else byTitle.set(row.title, [row]);
  }
  return { bySlug, byTitle };
}

/**
 * 解析引用并过滤为可见作品：按首次出现顺序去重（workId），上限 30 篇。
 * `creditsRevealed` 供渲染层决定是否显示笔名，盲审作品本身仍可被引用。
 */
export async function resolveSalonReferences(
  client: LibsqlClient,
  mentions: readonly SalonReferenceMention[],
  options: SalonReferenceResolveOptions,
): Promise<ResolvedSalonReference[]> {
  if (!Array.isArray(mentions) || mentions.length === 0) return [];
  const { slugs, titles } = collectCandidates(mentions);
  if (slugs.length === 0 && titles.length === 0) return [];

  const rows = await loadReferenceCandidates(client, slugs, titles);
  if (rows.length === 0) return [];
  const { bySlug, byTitle } = indexCandidates(rows);

  const resolved: ResolvedSalonReference[] = [];
  const seenWorkIds = new Set<string>();
  for (const mention of mentions) {
    if (resolved.length >= SALON_REFERENCE_MAX) break;
    if (mention === null || typeof mention !== "object") continue;
    const value = readString(mention.value).trim();
    if (value.length === 0) continue;

    let row: ReferenceWorkRow | undefined;
    if (mention.kind === "wiki_title") {
      const candidates = byTitle.get(value) ?? [];
      row = candidates.find((candidate) => visibilityAllowed(candidate, options));
    } else {
      if (!isPublicWorkSlug(value)) continue;
      const candidate = bySlug.get(value);
      row = candidate && visibilityAllowed(candidate, options) ? candidate : undefined;
    }
    if (!row || seenWorkIds.has(row.id)) continue;
    if (row.visibility !== "published" && row.visibility !== "members_only") continue;

    seenWorkIds.add(row.id);
    resolved.push({
      workId: row.id,
      slug: row.slug,
      title: row.title,
      visibility: row.visibility,
      creditsRevealed: Number(row.credits_revealed ?? 1) === 1,
    });
  }
  return resolved;
}

/** 抽取 + 解析；发帖 / 编辑动作的唯一入口。 */
export async function extractAndResolveSalonReferences(
  client: LibsqlClient,
  markdown: string,
  options: SalonReferenceResolveOptions,
): Promise<ResolvedSalonReference[]> {
  return resolveSalonReferences(client, extractSalonReferenceMentions(markdown), options);
}

/** 去重保序序列化为 `referenced_work_ids_json` 文本，上限 30 篇。 */
export function serializeSalonReferenceIds(refs: readonly ResolvedSalonReference[]): string {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const ref of Array.isArray(refs) ? refs : []) {
    if (ref === null || typeof ref !== "object") continue;
    const workId = readString(ref.workId);
    if (workId.length === 0 || seen.has(workId)) continue;
    seen.add(workId);
    ids.push(workId);
    if (ids.length >= SALON_REFERENCE_MAX) break;
  }
  return JSON.stringify(ids);
}

/** 读取 `referenced_work_ids_json`：只接受非空字符串数组，去重保序。仅普通帖的自动引用限制 30 篇。 */
export function parseSalonReferenceIds(raw: string | null, curated = false): string[] {
  if (typeof raw !== "string" || raw.length === 0) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const value of parsed) {
    if (typeof value !== "string") continue;
    const workId = value.trim();
    if (workId.length === 0 || seen.has(workId)) continue;
    seen.add(workId);
    ids.push(workId);
    if (!curated && ids.length >= SALON_REFERENCE_MAX) break;
  }
  return ids;
}

export { loadSalonWorkMicroCards };
