/**
 * P6 — `/lab` 实验室静态总厅（08 §3.4 / §4 R2 / `D73`）。
 *
 * `/lab` 是不落数据库的纯排印编目：7 项实验企划全部取自 `SITE_COPY.lab` 与
 * contracts 的 `LAB_CATALOG_IDS` / `LAB_CATALOG_STATUS_BY_ID`，条目不可点击，
 * 也不存在任何 `/lab/*` 子路由。`'use cache'` + `cacheTag('lab')` 只包裹同一份
 * 确定性视图，编辑文案通过 site-copy 标签失效即可，无需业务表查询。
 */
import { cacheTag } from "next/cache";

import {
  CACHE_TAGS,
  LAB_CATALOG_IDS,
  LAB_CATALOG_STATUS_BY_ID,
  type LabCatalogId,
  type SiteCopyCatalog,
  type LabHallViewDto,
} from "@powlshaw/contracts";

import { SITE_COPY } from "../../config/site-copy";

interface LabCatalogCopy {
  readonly title: string;
  readonly lead: string;
}

/** 逐项绑定既有 site-copy 键；新增键必须先进入 D67 词典，此处不得自造文案。 */
type LabCopy = SiteCopyCatalog["pages"]["lab"];

export function buildLabHallView(lab: LabCopy = SITE_COPY.pages.lab): LabHallViewDto {
  const catalog: Record<LabCatalogId, LabCatalogCopy> = {
    lore_cocreation: {
      title: lab.itemLoreTitle,
      lead: lab.itemLoreLead,
    },
    crisis_contract: {
      title: lab.itemCrisisTitle,
      lead: lab.itemCrisisLead,
    },
    exchange_writing: {
      title: lab.itemExchangeTitle,
      lead: lab.itemExchangeLead,
    },
    relay_writing: {
      title: lab.itemRelayTitle,
      lead: lab.itemRelayLead,
    },
    literary_map: { title: lab.itemMapTitle, lead: lab.itemMapLead },
    pawlkmon_go: {
      title: lab.itemPawlkmonTitle,
      lead: lab.itemPawlkmonLead,
    },
  };
  return {
    eyebrow: lab.eyebrow,
    title: lab.title,
    lead: lab.lead,
    items: LAB_CATALOG_IDS.map((id) => {
      const copy = catalog[id];
      const status = LAB_CATALOG_STATUS_BY_ID[id];
      return {
        id,
        title: copy.title,
        lead: copy.lead,
        status,
        statusLabel: status === "planning" ? lab.statusPlanning : lab.statusComingSoon,
      };
    }),
  };
}

/** `/lab` 的唯一数据入口：静态视图进 `'lab'` 缓存标签。 */
export async function getLabHallViewCached(
  lab: LabCopy = SITE_COPY.pages.lab,
): Promise<LabHallViewDto> {
  "use cache";
  cacheTag(CACHE_TAGS.lab());
  return buildLabHallView(lab);
}
