/**
 * P3 — 09 §3 R2 合订本批量取稿（`loadAnthologyBundle`）。
 *
 * 前端建书篮只保存 slug；导出前由服务端重新取稿并复核：
 * - 仅 `works.visibility = 'published'` 进入合订本，草稿 / 待审 / 封存 / 会员稿
 *   与不存在的 slug 一并进入 `skippedSlugs`（按请求顺序）；
 * - 去重保序、上限 50 篇，超出部分同样记入 `skippedSlugs`；
 * - 多章作品只收录公开章节，无公开章节则跳过，不能回退到主表的首章副本；
 * - 仅展示已认领的署名。查询不 JOIN `users`，从数据源上隔离账号名与评议人身份；
 * - 内容归一化全部委托 `lib/server/anthology-normalizer.ts`（纯函数）。
 */

import type { AnthologyBundleDto, AnthologyExportWorkDto } from "@powlshaw/contracts";
import type { PublicWorkSidenoteDto } from "@powlshaw/contracts";

import {
  ANTHOLOGY_MAX_WORKS,
  estimateA5Pages,
  normalizeAnthologyWork,
} from "../../lib/server/anthology-normalizer.ts";
import type { LibsqlClient } from "../db/index.ts";

interface WorkRow {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly chapter_title: string | null;
  readonly content_html: string;
  readonly word_count: number;
  readonly layout_preset: string;
  readonly initial_published_at: string | null;
  readonly sidenotes_json: string;
}

interface CreditRow {
  readonly work_id: string;
  readonly sort_order: number;
  readonly display_name: string;
}

export interface AnthologyCreditResolution {
  readonly bylineText: string;
  readonly revealed: boolean;
  readonly stageAliasCode?: string | null;
}

const readString = (value: unknown): string => (typeof value === "string" ? value : "");

const readNullableString = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;

const readInteger = (value: unknown): number => {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? Math.trunc(number) : 0;
};

/**
 * 去重保序的 slug 规范化：裁剪空白、丢弃空值、保留首次出现顺序。
 * 非字符串输入（不可信调用方）同样丢弃。
 */
export function normalizeAnthologySlugs(slugs: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const slug of slugs) {
    if (typeof slug !== "string") continue;
    const trimmed = slug.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

export function resolveAnthologyCredit(credits: readonly CreditRow[]): AnthologyCreditResolution {
  const ordered = [...credits].sort((left, right) => left.sort_order - right.sort_order);
  const names = ordered
    .map((credit) => readString(credit.display_name).trim())
    .filter((name) => name.length > 0);
  return { bylineText: names.join("、"), revealed: true };
}

/** 与 `packages/contracts/src/dto/works.ts` 的 `projectSidenotes` 同口径校验。 */
export function parseAnthologySidenotes(text: unknown): PublicWorkSidenoteDto[] {
  if (typeof text !== "string" || text.length === 0) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const notes: PublicWorkSidenoteDto[] = [];
  for (const note of parsed) {
    if (typeof note !== "object" || note === null || Array.isArray(note)) continue;
    const record = note as Record<string, unknown>;
    if (
      typeof record["id"] === "string" &&
      record["id"].length > 0 &&
      typeof record["index"] === "number" &&
      Number.isSafeInteger(record["index"]) &&
      typeof record["label"] === "string" &&
      typeof record["contentHtml"] === "string"
    ) {
      notes.push({
        id: record["id"],
        index: record["index"],
        label: record["label"],
        contentHtml: record["contentHtml"],
      });
    }
  }
  return notes;
}

function collectWorkContent(parts: readonly WorkRow[]) {
  const html: string[] = [];
  const sidenotes: PublicWorkSidenoteDto[] = [];
  let wordCount = 0;
  for (const part of parts) {
    const notes = parseAnthologySidenotes(part.sidenotes_json);
    if (typeof part.chapter_title === "string") {
      const title = part.chapter_title
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;");
      html.push(`<h3>${title}</h3>`);
      // Use the printed ordinal for a unique key even if a chapter repeats a note ID.
      for (const note of notes) {
        const index = sidenotes.length + 1;
        sidenotes.push({ ...note, id: `note-${index}-${note.id}`, index });
      }
    } else {
      for (const note of notes) sidenotes.push(note);
    }
    html.push(readString(part.content_html));
    wordCount += readInteger(part.word_count);
  }
  return { contentHtml: html.join("\n"), wordCount, sidenotes };
}

/**
 * 批量装载合订本 DTO。`client` 由调用方提供（Route Handler / Server Action 用
 * `getDatabase()`；测试用 `:memory:` 客户端）。
 */
export async function loadAnthologyBundle(
  client: LibsqlClient,
  slugs: readonly string[],
): Promise<AnthologyBundleDto> {
  const requested = normalizeAnthologySlugs(slugs);
  const accepted = requested.slice(0, ANTHOLOGY_MAX_WORKS);
  const skipped: string[] = [];

  if (accepted.length === 0) {
    return { works: [], skippedSlugs: [], estimatedA5Pages: estimateA5Pages([]) };
  }

  const placeholders = accepted.map(() => "?").join(",");
  const workResult = await client.execute({
    sql: `SELECT w.id, w.slug, w.title, w.layout_preset, w.initial_published_at,
                 c.title AS chapter_title,
                 CASE WHEN w.structure_mode = 'single' THEN w.content_html ELSE c.content_html END AS content_html,
                 CASE WHEN w.structure_mode = 'single' THEN w.word_count ELSE c.word_count END AS word_count,
                 CASE WHEN w.structure_mode = 'single' THEN w.sidenotes_json ELSE c.sidenotes_json END AS sidenotes_json
            FROM works w
            LEFT JOIN work_chapters c ON c.work_id = w.id
             AND w.structure_mode = 'multi_chapter' AND c.visibility = 'published'
           WHERE w.visibility = 'published'
             AND w.slug IN (${placeholders})
             AND (w.structure_mode = 'single' OR c.id IS NOT NULL)
           ORDER BY w.id, c.sort_order, c.slug`,
    args: accepted,
  });

  const worksBySlug = new Map<string, [WorkRow, ...WorkRow[]]>();
  for (const row of workResult.rows) {
    const work = row as unknown as WorkRow;
    const slug = readString(work.slug);
    const parts = worksBySlug.get(slug);
    if (parts) parts.push(work);
    else worksBySlug.set(slug, [work]);
  }

  const workIds = [...worksBySlug.values()].map(([work]) => readString(work.id));
  const creditsByWorkId = new Map<string, CreditRow[]>();
  if (workIds.length > 0) {
    const creditPlaceholders = workIds.map(() => "?").join(",");
    const creditResult = await client.execute({
      sql: `SELECT wa.work_id AS work_id, wa.sort_order AS sort_order,
                   a.display_name
              FROM work_authors wa
              JOIN authors a ON a.id = wa.author_id
             WHERE a.claimed_by_user_id IS NOT NULL AND wa.work_id IN (${creditPlaceholders})
             ORDER BY wa.work_id ASC, wa.sort_order ASC, wa.id ASC`,
      args: workIds,
    });
    for (const row of creditResult.rows) {
      const credit = row as unknown as CreditRow;
      const workId = readString(credit.work_id);
      const list = creditsByWorkId.get(workId);
      if (list) list.push(credit);
      else creditsByWorkId.set(workId, [credit]);
    }
  }

  const works: AnthologyExportWorkDto[] = [];
  const acceptedSet = new Set(accepted);
  for (const slug of requested) {
    if (!acceptedSet.has(slug)) {
      skipped.push(slug);
      continue;
    }
    const parts = worksBySlug.get(slug);
    if (!parts) {
      skipped.push(slug);
      continue;
    }
    const [work] = parts;
    const { contentHtml, wordCount, sidenotes } = collectWorkContent(parts);
    const credits = creditsByWorkId.get(readString(work.id)) ?? [];
    const credit = resolveAnthologyCredit(credits);
    const normalized = normalizeAnthologyWork({
      slug,
      title: readString(work.title),
      bylineText: credit.bylineText,
      contentHtml,
      layoutPreset: readString(work.layout_preset),
      wordCount,
      initialPublishedAt: readNullableString(work.initial_published_at),
      visibility: "published",
      bylineRevealed: credit.revealed,
    });
    works.push({
      ...normalized,
      // The shared print normalizer substitutes a placeholder for empty text.
      bylineText: credit.bylineText,
      sidenotes,
    });
  }

  return {
    works,
    skippedSlugs: skipped,
    estimatedA5Pages: estimateA5Pages(works),
  };
}
