/**
 * P6 — `/lab` 纯静态实验室总厅（08 §3.4 / §4 R2 / `D73` / §MT-P6-04）。
 *
 * `buildLabHallView` 必须是零数据库调用的纯函数：6 项固定编目只读
 * `SITE_COPY.lab` 与 contracts 的 `LAB_CATALOG_IDS` / `LAB_CATALOG_STATUS_BY_ID`；
 * `getLabHallViewCached` 用 `'use cache'` + `cacheTag('lab')` 包裹同一视图。
 * proxy 纯函数边界：`/lab/*` 一律 404，`/lore` 与 `/lore/*` 永久 308 到 `/lab`。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { LAB_CATALOG_IDS, LAB_CATALOG_STATUS_BY_ID, type LabCatalogId } from "@powlshaw/contracts";

const mocks = vi.hoisted(() => ({
  getDatabase: vi.fn(),
  cacheTag: vi.fn(),
}));

vi.mock("../apps/web/src/server/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../apps/web/src/server/db")>()),
  getDatabase: mocks.getDatabase,
}));

vi.mock("../apps/web/node_modules/next/cache.js", () => ({ cacheTag: mocks.cacheTag }));

import { SITE_COPY } from "../apps/web/src/config/site-copy";
import { buildLabHallView, getLabHallViewCached } from "../apps/web/src/server/queries/lab";
import { getDatabase } from "../apps/web/src/server/db";
import {
  isRetiredLabSubpath,
  resolveV6StaticRedirect,
} from "../apps/web/src/server/proxy/v6-redirects";
import { proxy } from "../apps/web/src/proxy";

const ITEM_COPY: Record<LabCatalogId, { readonly title: string; readonly lead: string }> = {
  lore_cocreation: {
    title: SITE_COPY.pages.lab.itemLoreTitle,
    lead: SITE_COPY.pages.lab.itemLoreLead,
  },
  crisis_contract: {
    title: SITE_COPY.pages.lab.itemCrisisTitle,
    lead: SITE_COPY.pages.lab.itemCrisisLead,
  },
  exchange_writing: {
    title: SITE_COPY.pages.lab.itemExchangeTitle,
    lead: SITE_COPY.pages.lab.itemExchangeLead,
  },
  relay_writing: {
    title: SITE_COPY.pages.lab.itemRelayTitle,
    lead: SITE_COPY.pages.lab.itemRelayLead,
  },
  literary_map: {
    title: SITE_COPY.pages.lab.itemMapTitle,
    lead: SITE_COPY.pages.lab.itemMapLead,
  },
  pawlkmon_go: {
    title: SITE_COPY.pages.lab.itemPawlkmonTitle,
    lead: SITE_COPY.pages.lab.itemPawlkmonLead,
  },
};

function fakeRequest(pathname: string): never {
  const url = new URL(`http://localhost${pathname}`);
  return {
    method: "GET",
    url: url.toString(),
    nextUrl: url,
    headers: new Headers({ accept: "text/html" }),
  } as never;
}

beforeEach(() => {
  mocks.getDatabase.mockClear();
  mocks.cacheTag.mockClear();
});

describe("buildLabHallView — 6 项静态编目", () => {
  it("按 contracts 顺序陈列 6 项，id 精确匹配", () => {
    const view = buildLabHallView();
    expect(LAB_CATALOG_IDS).toHaveLength(6);
    expect(view.items.map((item) => item.id)).toEqual([...LAB_CATALOG_IDS]);
  });

  it("状态取 LAB_CATALOG_STATUS_BY_ID：5 项待上线 + pawlkmon go 策划中", () => {
    const view = buildLabHallView();
    const statuses = Object.fromEntries(view.items.map((item) => [item.id, item.status]));
    expect(statuses).toEqual({
      lore_cocreation: "coming_soon",
      crisis_contract: "coming_soon",
      exchange_writing: "coming_soon",
      relay_writing: "coming_soon",
      literary_map: "coming_soon",
      pawlkmon_go: "planning",
    });
    expect(view.items.filter((item) => item.status === "coming_soon")).toHaveLength(5);
    expect(view.items.filter((item) => item.status === "planning")).toHaveLength(1);
    for (const item of view.items) {
      expect(item.status).toBe(LAB_CATALOG_STATUS_BY_ID[item.id]);
    }
    const planning = view.items.find((item) => item.id === "pawlkmon_go");
    expect(planning?.statusLabel).toBe("策划中");
    expect(LAB_CATALOG_IDS as readonly string[]).not.toContain("bp_duel");
  });

  it("标题与导语逐项取自 SITE_COPY.lab 既有键", () => {
    const view = buildLabHallView();
    expect(Object.fromEntries(view.items.map((item) => [item.id, item.title]))).toEqual(
      Object.fromEntries(LAB_CATALOG_IDS.map((id) => [id, ITEM_COPY[id].title])),
    );
    expect(Object.fromEntries(view.items.map((item) => [item.id, item.lead]))).toEqual(
      Object.fromEntries(LAB_CATALOG_IDS.map((id) => [id, ITEM_COPY[id].lead])),
    );
    for (const item of view.items) {
      expect(item.title.length).toBeGreaterThan(0);
      expect(item.lead.length).toBeGreaterThan(0);
    }
  });

  it("页头文案取自 SITE_COPY.lab，条目不带任何 href 路由", () => {
    const view = buildLabHallView();
    expect(view.eyebrow).toBe(SITE_COPY.pages.lab.eyebrow);
    expect(view.title).toBe(SITE_COPY.pages.lab.title);
    expect(view.lead).toBe(SITE_COPY.pages.lab.lead);
    for (const item of view.items) {
      expect(Object.keys(item).sort()).toEqual(["id", "lead", "status", "statusLabel", "title"]);
      expect("href" in item).toBe(false);
    }
  });

  it("纯函数不触碰数据库", () => {
    buildLabHallView();
    expect(mocks.getDatabase).not.toHaveBeenCalled();
    expect(getDatabase).not.toHaveBeenCalled();
  });
});

describe("getLabHallViewCached — 'use cache' + cacheTag('lab')", () => {
  it("返回与纯函数相同的视图并只登记 lab 标签", async () => {
    const view = await getLabHallViewCached();
    expect(view).toEqual(buildLabHallView());
    expect(mocks.cacheTag).toHaveBeenCalledTimes(1);
    expect(mocks.cacheTag).toHaveBeenCalledWith("lab");
    expect(mocks.getDatabase).not.toHaveBeenCalled();
  });
});

describe("proxy — /lab 与 /lore 边界", () => {
  it("/lab/* 任意子路径首字节 404", async () => {
    for (const path of ["/lab/lore", "/lab/", "/lab/catalog/1", "/lab/anything/deep"]) {
      const response = await proxy(fakeRequest(path));
      expect(response.status, path).toBe(404);
      expect(response.headers.get("cache-control"), path).toContain("no-store");
    }
  });

  it("/lore 与 /lore/* 永久 308 到 /lab 并保留 query", async () => {
    for (const path of ["/lore", "/lore/any", "/lore/any/entry"]) {
      const response = await proxy(fakeRequest(path));
      expect(response.status, path).toBe(308);
      expect(response.headers.get("location"), path).toBe("http://localhost/lab");
    }
    const withQuery = await proxy(fakeRequest("/lore/legacy?from=2"));
    expect(withQuery.status).toBe(308);
    expect(withQuery.headers.get("location")).toBe("http://localhost/lab?from=2");
  });

  it("/lab 本体与既有 308 映射不回归", async () => {
    expect(isRetiredLabSubpath("/lab")).toBe(false);
    expect(isRetiredLabSubpath("/lorex")).toBe(false);
    expect(resolveV6StaticRedirect("/lab", "")).toBeNull();
    expect(resolveV6StaticRedirect("/lorex", "")).toBeNull();
    expect(resolveV6StaticRedirect("/archive", "?page=2")).toBe("/search?page=2");
    expect(resolveV6StaticRedirect("/archive/print", "")).toBe("/bindery/print");
    const archived = await proxy(fakeRequest("/archive"));
    expect(archived.status).toBe(308);
    expect(archived.headers.get("location")).toBe("http://localhost/search");
  });
});
