import type { SalonFoliosQuery } from "@/server/salon/folios";

export interface SalonFoliosPatch {
  readonly view?: SalonFoliosQuery["view"];
  readonly scope?: SalonFoliosQuery["scope"];
  readonly mode?: SalonFoliosQuery["mode"];
  readonly motif?: string | null;
  readonly sort?: SalonFoliosQuery["sort"];
  readonly q?: string | null;
  /** 显式给出游标才翻页；任何筛选补丁都会把游标清空回第一页。 */
  readonly cursor?: string | null;
}

/**
 * `/salon/folios` 的链接生成器：默认值不进查询串，保持可分享的短 URL。
 * 所有筛选与分页都走真实 `<a>`（服务端渲染），不依赖客户端状态。
 */
export function salonFoliosHref(current: SalonFoliosQuery, patch: SalonFoliosPatch = {}): string {
  const view = patch.view ?? current.view;
  const scope = patch.scope ?? current.scope;
  const mode = patch.mode ?? current.mode;
  const sort = patch.sort ?? current.sort;
  const motif = Object.hasOwn(patch, "motif") ? (patch.motif ?? null) : current.motif;
  const q = Object.hasOwn(patch, "q") ? (patch.q?.trim() || null) : (current.q?.trim() || null);
  const cursor = Object.hasOwn(patch, "cursor") ? (patch.cursor ?? null) : null;

  const params = new URLSearchParams();
  if (view !== "stream") params.set("view", view);
  if (scope !== "all") params.set("scope", scope);
  if (mode !== "all") params.set("mode", mode);
  if (motif !== null) params.set("motif", motif);
  if (q !== null) params.set("q", q);
  if (sort !== "published") params.set("sort", sort);
  if (cursor !== null) params.set("cursor", cursor);

  const query = params.toString();
  return query.length > 0 ? `/salon/folios?${query}` : "/salon/folios";
}

/** 是否存在任何非默认筛选（用于「清除筛选」与筛选无结果态）。 */
export function salonFoliosIsFiltered(query: SalonFoliosQuery): boolean {
  return (
    query.scope !== "all" ||
    query.mode !== "all" ||
    query.motif !== null ||
    Boolean(query.q && query.q.trim().length > 0) ||
    query.sort !== "published"
  );
}
