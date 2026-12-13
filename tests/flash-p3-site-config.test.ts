/**
 * P3 — 管理站配置写动作（门廊短句池/音轨、全站文案覆写、公告）。
 *
 * 每个用例一份迁移后的 `:memory:` 数据库；`next/headers`、`next/cache` 与
 * `server/db` 全部就地 mock，真实走 `getSessionActor` 的验库 SQL，验证
 * 「匿名/普通成员 forbidden、非法输入零写入、公告 HTML 白名单清理」。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CopyOverridesMap } from "@powlshaw/contracts";
import { COPY_OVERRIDE_KEYS } from "@powlshaw/contracts";

import type { DatabaseHandle, LibsqlClient } from "../packages/db/src/client";
import { hashSessionToken } from "../apps/web/src/server/auth/session";
import { randomUrlSafeToken } from "../apps/web/src/server/auth/tokens";
import { getDatabase } from "../apps/web/src/server/db";
import {
  deleteBulletinAction,
  saveBulletinAction,
  savePrologueSettingsAction,
  saveSiteCopyOverridesAction,
} from "../apps/web/src/server/actions/site-config";
import {
  countRows,
  createP2Database,
  readSiteSetting,
  seedSession,
  seedUser,
} from "./helpers/p2-db";

const mocks = vi.hoisted(() => ({
  sessionToken: null as string | null,
  revalidateTag: vi.fn(),
}));

vi.mock("../apps/web/node_modules/next/headers.js", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "ps_session" && mocks.sessionToken !== null
        ? { name, value: mocks.sessionToken }
        : undefined,
  }),
}));

vi.mock("../apps/web/node_modules/next/cache.js", () => ({ revalidateTag: mocks.revalidateTag }));

vi.mock("../apps/web/src/server/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../apps/web/src/server/db")>()),
  getDatabase: vi.fn(),
}));

const AUDIO_PATH = "/audio/prologue/theme.mp3";

let client: LibsqlClient;
let adminUserId: string;
let curatorUserId: string;
let adminToken: string;
let curatorToken: string;
let memberToken: string;

function first<T>(items: readonly T[]): T {
  const item = items[0];
  if (item === undefined) throw new Error("expected at least one item");
  return item;
}

async function issueToken(userId: string): Promise<string> {
  const token = randomUrlSafeToken();
  await seedSession(client, {
    userId,
    tokenHash: hashSessionToken(token),
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  });
  return token;
}

async function countSettings(key: string): Promise<number> {
  return countRows(client, "site_settings", "key = ?", [key]);
}

async function countBulletins(): Promise<number> {
  return countRows(client, "bulletins");
}

const copyKey = first(COPY_OVERRIDE_KEYS);

beforeEach(async () => {
  const handle: DatabaseHandle = await createP2Database();
  client = handle.client;
  vi.mocked(getDatabase).mockResolvedValue(handle);
  mocks.revalidateTag.mockClear();

  adminUserId = await seedUser(client, { username: "site-admin", role: "admin" });
  curatorUserId = await seedUser(client, { username: "site-curator", role: "curator" });
  const memberUserId = await seedUser(client, { username: "site-member", role: "member" });
  adminToken = await issueToken(adminUserId);
  curatorToken = await issueToken(curatorUserId);
  memberToken = await issueToken(memberUserId);
  mocks.sessionToken = adminToken;
});

describe("savePrologueSettingsAction — 鉴权", () => {
  it("匿名与普通成员一律 forbidden，且不写库、不失效缓存", async () => {
    for (const token of [null, memberToken]) {
      mocks.sessionToken = token;
      const result = await savePrologueSettingsAction({
        epigraphs: ["第一句", "第二句"],
        audioAssetKey: AUDIO_PATH,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe("forbidden");
    }
    expect(await countSettings("prologue.epigraph_pool")).toBe(0);
    expect(await countSettings("prologue.audio_asset_key")).toBe(0);
    expect(mocks.revalidateTag).not.toHaveBeenCalled();
  });

  it("策展人可保存门廊配置", async () => {
    mocks.sessionToken = curatorToken;
    const result = await savePrologueSettingsAction({
      epigraphs: ["策展短句"],
      audioAssetKey: null,
    });
    expect(result.ok).toBe(true);
    expect(await readSiteSetting(client, "prologue.epigraph_pool")).toEqual(["策展短句"]);
  });
});

describe("savePrologueSettingsAction — 校验与落库", () => {
  it("短句池 0 句 / 201 句 / 重复 / 超 120 字 / 非字符串全部 invalid_input 且零写入", async () => {
    const invalidPools: unknown[] = [
      [],
      Array.from({ length: 201 }, (_, index) => `句${index}`),
      ["重复句", "重复句"],
      ["长".repeat(121)],
      ["甲", 42],
    ];
    for (const epigraphs of invalidPools) {
      const result = await savePrologueSettingsAction({
        epigraphs: epigraphs as string[],
        audioAssetKey: null,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe("invalid_input");
    }
    expect(await countSettings("prologue.epigraph_pool")).toBe(0);
    expect(await countSettings("prologue.audio_asset_key")).toBe(0);
  });

  it("合法保存去空白后落库，重复保存为幂等 upsert", async () => {
    const first = await savePrologueSettingsAction({
      epigraphs: ["  哦，对了。 ", "第二句"],
      audioAssetKey: AUDIO_PATH,
    });
    expect(first.ok).toBe(true);
    if (first.ok) expect(first.data.epigraphs).toEqual(["哦，对了。", "第二句"]);

    const second = await savePrologueSettingsAction({
      epigraphs: ["哦，对了。", "第二句"],
      audioAssetKey: AUDIO_PATH,
    });
    expect(second.ok).toBe(true);

    expect(await countSettings("prologue.epigraph_pool")).toBe(1);
    expect(await countSettings("prologue.audio_asset_key")).toBe(1);
    expect(await readSiteSetting(client, "prologue.epigraph_pool")).toEqual([
      "哦，对了。",
      "第二句",
    ]);
    expect(await readSiteSetting(client, "prologue.audio_asset_key")).toBe(AUDIO_PATH);

    const actors = await client.execute({
      sql: "SELECT updated_by_id FROM site_settings WHERE key = ?",
      args: ["prologue.epigraph_pool"],
    });
    expect(actors.rows[0]?.["updated_by_id"]).toBe(adminUserId);
    expect(mocks.revalidateTag).toHaveBeenCalledWith("prologue", { expire: 0 });
    expect(mocks.revalidateTag).toHaveBeenCalledWith("site-copy", { expire: 0 });
  });

  it("音轨路径越权/外链被拒，null 可保存", async () => {
    for (const audioAssetKey of ["/audio/../secret.mp3", "https://evil.example/x.mp3", "x.mp3"]) {
      const result = await savePrologueSettingsAction({
        epigraphs: ["短句"],
        audioAssetKey,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe("invalid_input");
    }
    expect(await countSettings("prologue.audio_asset_key")).toBe(0);

    const result = await savePrologueSettingsAction({ epigraphs: ["短句"], audioAssetKey: null });
    expect(result.ok).toBe(true);
    expect(await countSettings("prologue.audio_asset_key")).toBe(1);
    expect(await readSiteSetting(client, "prologue.audio_asset_key")).toBeNull();
  });
});

describe("saveSiteCopyOverridesAction", () => {
  it("未知文案键被拒绝且不写库", async () => {
    const overrides = { "definitely.not.a.copy.key": "改写" } as unknown as CopyOverridesMap;
    const result = await saveSiteCopyOverridesAction(overrides);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("invalid_input");
    expect(await countSettings("site.copy_overrides")).toBe(0);
  });

  it("合法覆写落库并失效 site-copy；空值与超长值被拒", async () => {
    const overrides = { [copyKey]: "覆写文案" } as unknown as CopyOverridesMap;
    const result = await saveSiteCopyOverridesAction(overrides);
    expect(result.ok).toBe(true);
    expect(await readSiteSetting(client, "site.copy_overrides")).toEqual(overrides);
    expect(mocks.revalidateTag).toHaveBeenCalledWith("site-copy", { expire: 0 });

    for (const badValue of ["", "长".repeat(501)]) {
      const bad = await saveSiteCopyOverridesAction({
        [copyKey]: badValue,
      } as unknown as CopyOverridesMap);
      expect(bad.ok).toBe(false);
      if (!bad.ok) expect(bad.error.code).toBe("invalid_input");
    }
    expect(await countSettings("site.copy_overrides")).toBe(1);
  });

  it("展厅和按届查找可独立保存，旧窗口不会覆盖新设置，同一项冲突不落库", async () => {
    const first = { "empty.salonThreads": "甲", "empty.salonNotes": "乙" };
    const second = {
      "empty.salonFolios": "丙",
      "empty.salonFoliosFiltered": "丁",
      "pages.events.activitiesByEdition": "目录",
    };
    expect((await saveSiteCopyOverridesAction(first, {})).ok).toBe(true);
    expect(await saveSiteCopyOverridesAction(second, {})).toMatchObject({
      ok: true,
      data: { overrides: { ...first, ...second } },
    });
    expect(await saveSiteCopyOverridesAction({ "empty.salonThreads": "冲突" }, {})).toMatchObject({
      ok: false,
      error: { code: "version_conflict" },
    });
    expect(await readSiteSetting(client, "site.copy_overrides")).toEqual({ ...first, ...second });
    expect((await saveSiteCopyOverridesAction({}, first)).ok).toBe(true);
    expect(await readSiteSetting(client, "site.copy_overrides")).toEqual(second);
  });

  it("普通成员 forbidden", async () => {
    mocks.sessionToken = memberToken;
    const result = await saveSiteCopyOverridesAction({
      [copyKey]: "x",
    } as unknown as CopyOverridesMap);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("forbidden");
    expect(await countSettings("site.copy_overrides")).toBe(0);
  });
});

describe("saveBulletinAction", () => {
  it("公告正文与详情经白名单清理后落库，作者静默记为 actor", async () => {
    const result = await saveBulletinAction({
      bodyMarkdown:
        '<p>正文</p><script>alert(1)</script><img src="x" onerror="alert(2)">' +
        '<a href="javascript:alert(3)" onmouseover="x">链接</a>',
      detailMarkdown: "<p>详情</p><script>alert(4)</script>",
      isPinned: true,
      publishedAt: "2026-11-05T00:00:00.000Z",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected ok");
    expect(result.data.bodyHtml).not.toMatch(/<script|onerror|javascript:|<img/i);
    expect(result.data.bodyHtml).toContain("正文");
    expect(result.data.bodyHtml).toContain("链接");
    expect(result.data.detailHtml).toContain("详情");
    expect(result.data.detailHtml).not.toMatch(/<script/i);

    const rows = await client.execute({
      sql: `SELECT body_html, detail_html, detail_markdown, author_user_id, is_pinned, published_at
              FROM bulletins WHERE id = ?`,
      args: [result.data.id],
    });
    const row = first(rows.rows);
    expect(row["body_html"]).toBe(result.data.bodyHtml);
    expect(row["detail_html"]).toBe(result.data.detailHtml);
    expect(row["detail_markdown"]).toBe("<p>详情</p><script>alert(4)</script>");
    expect(row["author_user_id"]).toBe(adminUserId);
    expect(Number(row["is_pinned"])).toBe(1);
    expect(row["published_at"]).toBe("2026-11-05T00:00:00.000Z");
    expect(mocks.revalidateTag).toHaveBeenCalledWith("home", { expire: 0 });
  });

  it("纯文本段落化；空详情归一为 detail_html = NULL", async () => {
    const result = await saveBulletinAction({
      bodyMarkdown: "第一段\n\n第二段",
      detailMarkdown: "   ",
      isPinned: false,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected ok");
    expect(result.data.bodyHtml).toBe("<p>第一段</p><p>第二段</p>");
    expect(result.data.detailHtml).toBeNull();
    const rows = await client.execute({
      sql: "SELECT detail_html, detail_markdown, is_pinned FROM bulletins WHERE id = ?",
      args: [result.data.id],
    });
    expect(rows.rows[0]?.["detail_html"]).toBeNull();
    expect(rows.rows[0]?.["detail_markdown"]).toBeNull();
    expect(Number(rows.rows[0]?.["is_pinned"])).toBe(0);
  });

  it("空正文 / 非布尔置顶 / 非法发布时间 / 超长正文全部 invalid_input 且零写入", async () => {
    const invalidInputs = [
      { bodyMarkdown: "   ", isPinned: false },
      { bodyMarkdown: "正文", isPinned: "yes" as unknown as boolean },
      { bodyMarkdown: "正文", isPinned: false, publishedAt: "not-a-date" },
      { bodyMarkdown: "长".repeat(501), isPinned: false },
    ];
    for (const input of invalidInputs) {
      const result = await saveBulletinAction(input);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe("invalid_input");
    }
    expect(await countBulletins()).toBe(0);
    expect(mocks.revalidateTag).not.toHaveBeenCalled();
  });

  it("更新既有公告保留原发布时间、作者归属更新为当前 actor", async () => {
    const created = await saveBulletinAction({
      bodyMarkdown: "初版",
      isPinned: false,
      publishedAt: "2026-10-01T00:00:00.000Z",
    });
    if (!created.ok) throw new Error("expected ok");

    mocks.sessionToken = curatorToken;
    const updated = await saveBulletinAction({
      id: created.data.id,
      bodyMarkdown: "更新后",
      detailMarkdown: "补充说明",
      isPinned: true,
    });
    expect(updated.ok).toBe(true);
    if (!updated.ok) throw new Error("expected ok");
    expect(updated.data.id).toBe(created.data.id);
    expect(updated.data.bodyHtml).toBe("<p>更新后</p>");
    expect(updated.data.publishedAt).toBe("2026-10-01T00:00:00.000Z");

    expect(await countBulletins()).toBe(1);
    const rows = await client.execute({
      sql: "SELECT author_user_id, is_pinned, published_at FROM bulletins WHERE id = ?",
      args: [created.data.id],
    });
    expect(rows.rows[0]?.["author_user_id"]).toBe(curatorUserId);
    expect(Number(rows.rows[0]?.["is_pinned"])).toBe(1);
    expect(rows.rows[0]?.["published_at"]).toBe("2026-10-01T00:00:00.000Z");
  });

  it("更新不存在的公告返回 not_found；普通成员写公告 forbidden", async () => {
    const missing = await saveBulletinAction({
      id: "missing-bulletin",
      bodyMarkdown: "正文",
      isPinned: false,
    });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error.code).toBe("not_found");

    mocks.sessionToken = memberToken;
    const forbidden = await saveBulletinAction({ bodyMarkdown: "正文", isPinned: false });
    expect(forbidden.ok).toBe(false);
    if (!forbidden.ok) expect(forbidden.error.code).toBe("forbidden");
    expect(await countBulletins()).toBe(0);
  });
});

describe("deleteBulletinAction", () => {
  it("管理员删除成功并失效 home 缓存", async () => {
    const created = await saveBulletinAction({ bodyMarkdown: "待删", isPinned: false });
    if (!created.ok) throw new Error("expected ok");
    const result = await deleteBulletinAction(created.data.id);
    expect(result.ok).toBe(true);
    expect(await countBulletins()).toBe(0);
    expect(mocks.revalidateTag).toHaveBeenCalledWith("home", { expire: 0 });
  });

  it("普通成员 forbidden、不存在的公告 not_found、空 id invalid_input", async () => {
    const created = await saveBulletinAction({ bodyMarkdown: "保留", isPinned: false });
    if (!created.ok) throw new Error("expected ok");
    mocks.sessionToken = memberToken;
    const forbidden = await deleteBulletinAction(created.data.id);
    expect(forbidden.ok).toBe(false);
    if (!forbidden.ok) expect(forbidden.error.code).toBe("forbidden");
    expect(await countBulletins()).toBe(1);

    mocks.sessionToken = adminToken;
    const missing = await deleteBulletinAction("missing-bulletin");
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error.code).toBe("not_found");
    const empty = await deleteBulletinAction("   ");
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.error.code).toBe("invalid_input");
  });
});
