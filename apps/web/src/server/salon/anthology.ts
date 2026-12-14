/**
 * P6 — 讨论室「合订本」引用过滤（08 §4 R3 / `D22`、`D48`、`D71`、`D75`）。
 *
 * 讨论帖引用的作品只在「当前仍公开、且 ≥ 3 篇」时才提供合订本入口：
 * 1、2 篇不触发（`SALON_ANTHOLOGY_MIN_WORKS`），`taken_down` / `members_only` /
 * `draft` 等一律 drop 并进入 `skippedSlugs`（供作者看到缺篇提示），去重保序且
 * 最多 50 篇——真正的可见性判定全部复用 `loadAnthologyBundle`，本模块不复制
 * 任何发布 / 揭面规则，也不新增 SQL 可见性分支。
 */
import type {
  AnthologyExportWorkDto,
  SalonPostRow,
  SalonWorkMicroCardDto,
} from "@powlshaw/contracts";

import type { LibsqlClient } from "../db/index.ts";
import { loadAnthologyBundle } from "../queries/anthology.ts";
import { isCollection } from "./collections.ts";
import { parseSalonReferenceIds } from "./references.ts";

/** 合订本入口的最小篇数（08 §4 R3：1/2 篇不触发）。 */
export const SALON_ANTHOLOGY_MIN_WORKS = 3;

/** 合订本导出负载复用 `00`/`09` 的既有 DTO，不新建重复类型。 */
export type AnthologyWorkDto = AnthologyExportWorkDto;

export interface SalonThreadAnthologyBundle {
  readonly threadPostId: string;
  readonly works: readonly AnthologyWorkDto[];
  readonly skippedSlugs: readonly string[];
}

const IN_CHUNK = 100;

interface WorkSlugRow {
  readonly id: string;
  readonly slug: string;
}

function chunks<T>(items: readonly T[], size = IN_CHUNK): T[][] {
  const result: T[][] = [];
  for (let start = 0; start < items.length; start += size) {
    result.push(items.slice(start, start + size));
  }
  return result;
}

/** 1/2 篇不摆出合订本装置，3 篇起才提供入口。 */
export function shouldOfferSalonAnthology(cards: readonly SalonWorkMicroCardDto[]): boolean {
  return Array.isArray(cards) && cards.length >= SALON_ANTHOLOGY_MIN_WORKS;
}

/**
 * 按 `referenced_work_ids_json` 的去重保序顺序回读当前 slug：
 * 先取 `works.slug`（不判断可见性），再交给 `loadAnthologyBundle` 统一决定
 * 公开 / 已下架 / 剔除，保证 `skippedSlugs` 的顺序与引用顺序一致。
 */
async function loadSlugsForWorkIds(
  client: LibsqlClient,
  workIds: readonly string[],
): Promise<Map<string, string>> {
  const slugs = new Map<string, string>();
  for (const chunk of chunks(workIds)) {
    const placeholders = chunk.map(() => "?").join(",");
    const result = await client.execute({
      sql: `SELECT id, slug FROM works WHERE id IN (${placeholders})`,
      args: chunk,
    });
    for (const raw of result.rows) {
      const row = raw as unknown as WorkSlugRow;
      const id = typeof row.id === "string" ? row.id : "";
      const slug = typeof row.slug === "string" ? row.slug : "";
      if (id.length === 0 || slug.length === 0) continue;
      slugs.set(id, slug);
    }
  }
  return slugs;
}

/**
 * 讨论帖合订本负载：未知 id 静默忽略，非公开作品进入 `skippedSlugs`。
 * 无引用 / 脏 JSON 直接返回空槽，不产生任何 SQL。
 */
export async function loadSalonThreadAnthologyBundle(
  client: LibsqlClient,
  post: SalonPostRow,
): Promise<SalonThreadAnthologyBundle> {
  const empty: SalonThreadAnthologyBundle = {
    threadPostId: post.id,
    works: [],
    skippedSlugs: [],
  };
  const workIds = parseSalonReferenceIds(
    post.referenced_work_ids_json,
    isCollection(post.prefix_tag),
  );
  if (workIds.length === 0) return empty;

  const slugById = await loadSlugsForWorkIds(client, workIds);
  const slugs: string[] = [];
  for (const workId of workIds) {
    const slug = slugById.get(workId);
    if (typeof slug === "string" && slug.length > 0) slugs.push(slug);
  }
  if (slugs.length === 0) return empty;

  const bundle = await loadAnthologyBundle(client, slugs);
  return {
    threadPostId: post.id,
    works: bundle.works,
    skippedSlugs: bundle.skippedSlugs,
  };
}
