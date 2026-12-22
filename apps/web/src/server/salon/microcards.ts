/**
 * P6 — 讨论室「朱砂作品微匣」聚合计数（08 §3.1 / §4 R1 / `D22`、`D71`、`D75`）。
 *
 * 微匣只服务已可见的站内作品：公开（`published`）与登录成员视角下的
 * `members_only`。计数只认 `work_marks.is_public = 1` 的公开点格子（已读 /
 * 想读 / 非空短评），私有标记永不外泄。仅展示已认领的署名。
 */
import type { SalonWorkMicroCardDto } from "@powlshaw/contracts";

import type { LibsqlClient } from "../db/index.ts";
import { isPublicWorkSlug } from "../works/ids.ts";

/** 可见性口径与引用解析完全一致：`members_only` 仅登录成员视角保留。 */
export interface SalonReferenceResolveOptions {
  readonly allowMembersOnly: boolean;
}

const BYLINE_SEPARATOR = " · ";
const IN_CHUNK = 100;

interface MicroCardWorkRow {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly visibility: string;
}

interface MicroCardCreditRow {
  readonly work_id: string;
  readonly sort_order: number;
  readonly author_id: string;
  readonly display_name: string;
  readonly claimed_by_user_id: string | null;
}

interface MicroCardCountRow {
  readonly target_id: string;
  readonly done_count: number | null;
  readonly wish_count: number | null;
  readonly memo_count: number | null;
}

const readString = (value: unknown): string => (typeof value === "string" ? value : "");

const readCount = (value: unknown): number => {
  const count = typeof value === "number" ? value : Number(value);
  return Number.isFinite(count) && count > 0 ? Math.trunc(count) : 0;
};

function chunks<T>(items: readonly T[], size = IN_CHUNK): T[][] {
  const result: T[][] = [];
  for (let start = 0; start < items.length; start += size) {
    result.push(items.slice(start, start + size));
  }
  return result;
}

/** 去重保序的 workId 规范化：只接受非空字符串，未知 id 留给 SQL 静默跳过。 */
export function normalizeMicroCardWorkIds(workIds: readonly string[]): string[] {
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const workId of workIds) {
    if (typeof workId !== "string") continue;
    const trimmed = workId.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    normalized.push(trimmed);
  }
  return normalized;
}

function visibilityAllowed(row: MicroCardWorkRow, options: SalonReferenceResolveOptions): boolean {
  if (!isPublicWorkSlug(row.slug)) return false;
  if (row.visibility === "published") return true;
  return options.allowMembersOnly === true && row.visibility === "members_only";
}

export function resolveSalonWorkByline(credits: readonly MicroCardCreditRow[]): string {
  const ordered = credits
    .filter((credit) => credit.claimed_by_user_id !== null)
    .sort(
      (left, right) =>
        left.sort_order - right.sort_order || left.author_id.localeCompare(right.author_id),
    );
  const names = ordered.map((credit) => readString(credit.display_name).trim()).filter(Boolean);
  return names.join(BYLINE_SEPARATOR);
}

async function loadVisibleWorks(
  client: LibsqlClient,
  ids: readonly string[],
  options: SalonReferenceResolveOptions,
): Promise<Map<string, MicroCardWorkRow>> {
  const works = new Map<string, MicroCardWorkRow>();
  for (const chunk of chunks(ids)) {
    const placeholders = chunk.map(() => "?").join(",");
    const result = await client.execute({
      sql: `SELECT id, slug, title, visibility
              FROM works
             WHERE id IN (${placeholders})`,
      args: chunk,
    });
    for (const raw of result.rows) {
      const row = raw as unknown as MicroCardWorkRow;
      const work: MicroCardWorkRow = {
        id: readString(row.id),
        slug: readString(row.slug),
        title: readString(row.title),
        visibility: readString(row.visibility),
      };
      if (work.id.length === 0) continue;
      if (visibilityAllowed(work, options)) works.set(work.id, work);
    }
  }
  return works;
}

async function loadCredits(
  client: LibsqlClient,
  ids: readonly string[],
): Promise<Map<string, MicroCardCreditRow[]>> {
  const byWorkId = new Map<string, MicroCardCreditRow[]>();
  for (const chunk of chunks(ids)) {
    const placeholders = chunk.map(() => "?").join(",");
    const result = await client.execute({
      sql: `SELECT wa.work_id AS work_id, wa.sort_order AS sort_order,
                   wa.author_id AS author_id,
                   a.display_name AS display_name, a.claimed_by_user_id AS claimed_by_user_id
              FROM work_authors wa
              JOIN authors a ON a.id = wa.author_id
             WHERE a.claimed_by_user_id IS NOT NULL AND wa.work_id IN (${placeholders})
             ORDER BY wa.work_id ASC, wa.sort_order ASC, wa.author_id ASC`,
      args: chunk,
    });
    for (const raw of result.rows) {
      const row = raw as unknown as MicroCardCreditRow;
      const credit: MicroCardCreditRow = {
        work_id: readString(row.work_id),
        sort_order: readCount(row.sort_order),
        author_id: readString(row.author_id),
        display_name: readString(row.display_name),
        claimed_by_user_id:
          typeof row.claimed_by_user_id === "string" ? row.claimed_by_user_id : null,
      };
      if (credit.work_id.length === 0) continue;
      const list = byWorkId.get(credit.work_id);
      if (list) list.push(credit);
      else byWorkId.set(credit.work_id, [credit]);
    }
  }
  return byWorkId;
}

async function loadPublicMarkCounts(
  client: LibsqlClient,
  ids: readonly string[],
): Promise<Map<string, MicroCardCountRow>> {
  const counts = new Map<string, MicroCardCountRow>();
  for (const chunk of chunks(ids)) {
    const placeholders = chunk.map(() => "?").join(",");
    const result = await client.execute({
      sql: `SELECT target_id AS target_id,
                   SUM(CASE WHEN read_status = 'done' THEN 1 ELSE 0 END) AS done_count,
                   SUM(CASE WHEN read_status = 'wish' THEN 1 ELSE 0 END) AS wish_count,
                   SUM(CASE WHEN short_memo IS NOT NULL AND TRIM(short_memo) <> '' THEN 1 ELSE 0 END)
                     AS memo_count
              FROM work_marks
             WHERE target_type = 'work' AND is_public = 1 AND target_id IN (${placeholders})
             GROUP BY target_id`,
      args: chunk,
    });
    for (const raw of result.rows) {
      const row = raw as unknown as MicroCardCountRow;
      const targetId = readString(row.target_id);
      if (targetId.length === 0) continue;
      counts.set(targetId, {
        target_id: targetId,
        done_count: row.done_count === null ? 0 : readCount(row.done_count),
        wish_count: row.wish_count === null ? 0 : readCount(row.wish_count),
        memo_count: row.memo_count === null ? 0 : readCount(row.memo_count),
      });
    }
  }
  return counts;
}

/**
 * 按输入顺序去重返回可见作品的微匣；不可见 / 未知 workId 静默跳过。
 * 引用列表 ≤ 30 篇，因此常规调用各只发一条聚合 SQL。
 */
export async function loadSalonWorkMicroCards(
  client: LibsqlClient,
  workIds: readonly string[],
  options: SalonReferenceResolveOptions,
): Promise<SalonWorkMicroCardDto[]> {
  const ids = normalizeMicroCardWorkIds(workIds);
  if (ids.length === 0) return [];

  const works = await loadVisibleWorks(client, ids, options);
  const visibleIds = ids.filter((id) => works.has(id));
  if (visibleIds.length === 0) return [];

  const credits = await loadCredits(client, visibleIds);
  const counts = await loadPublicMarkCounts(client, visibleIds);

  const cards: SalonWorkMicroCardDto[] = [];
  for (const id of visibleIds) {
    const work = works.get(id);
    if (!work) continue;
    const count = counts.get(id);
    cards.push({
      slug: work.slug,
      title: work.title,
      bylineText: resolveSalonWorkByline(credits.get(id) ?? []),
      doneCount: count?.done_count !== undefined ? readCount(count.done_count) : 0,
      wishCount: count?.wish_count !== undefined ? readCount(count.wish_count) : 0,
      memoCount: count?.memo_count !== undefined ? readCount(count.memo_count) : 0,
    });
  }
  return cards;
}
