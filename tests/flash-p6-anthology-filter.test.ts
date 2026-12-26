/**
 * P6 — 讨论室长谈一键转合订本的触发阈值与过滤（08 §3.1 R1 / 09 §3 R2 / §MT-P6-04）。
 *
 * 触发只看「当前可见作品」数量：1/2 篇不浮现，>= 3 篇浮现。取稿完全复用
 * `server/queries/anthology.ts` 的 `loadAnthologyBundle`，因此与正赛、活动、
 * 个人主页、`/search` 四处入口共享同一套 published 过滤、50 篇上限、
 * 去重与 `skippedSlugs`（D22 下架转 members_only 的作品同样落进 skipped）。
 */
import { beforeEach, describe, expect, it } from "vitest";

import type { SalonPostRow, SalonWorkMicroCardDto } from "@powlshaw/contracts";

import type { DatabaseHandle, LibsqlClient } from "../packages/db/src/client";
import {
  SALON_ANTHOLOGY_MIN_WORKS,
  loadSalonThreadAnthologyBundle,
  shouldOfferSalonAnthology,
} from "../apps/web/src/server/salon/anthology";
import { loadAnthologyBundle } from "../apps/web/src/server/queries/anthology";
import { createP2Database, seedAuthor, seedWork, seedWorkAuthor } from "./helpers/p2-db";

let handle: DatabaseHandle;
let client: LibsqlClient;

beforeEach(async () => {
  handle = await createP2Database();
  client = handle.client;
});

function microCard(slug: string): SalonWorkMicroCardDto {
  return { slug, title: slug, bylineText: "匿名", doneCount: 0, wishCount: 0, memoCount: 0 };
}

interface SeedBundleWorkInput {
  readonly id?: string;
  readonly slug: string;
  readonly title?: string;
  readonly visibility?:
    "draft" | "pending_review" | "submitted_sealed" | "published" | "members_only";
}

async function seedBundleWork(input: SeedBundleWorkInput): Promise<string> {
  const workId = await seedWork(client, {
    slug: input.slug,
    title: input.title ?? input.slug,
    visibility: input.visibility ?? "published",
    ...(input.id === undefined ? {} : { id: input.id }),
  });
  const authorId = await seedAuthor(client, { displayName: "作者甲" });
  await seedWorkAuthor(client, { workId, authorId });
  return workId;
}

function threadPost(id: string, referencedWorkIdsJson: string): SalonPostRow {
  return { id, referenced_work_ids_json: referencedWorkIdsJson } as unknown as SalonPostRow;
}

function thread(workIds: readonly string[]): SalonPostRow {
  return threadPost("post-thread-1", JSON.stringify(workIds));
}

describe("shouldOfferSalonAnthology — 触发阈值", () => {
  it("少于 3 篇不浮现一键合订本", () => {
    expect(SALON_ANTHOLOGY_MIN_WORKS).toBe(3);
    expect(shouldOfferSalonAnthology([])).toBe(false);
    expect(shouldOfferSalonAnthology([microCard("one")])).toBe(false);
    expect(shouldOfferSalonAnthology([microCard("one"), microCard("two")])).toBe(false);
  });

  it("3 篇及以上浮现一键合订本", () => {
    expect(
      shouldOfferSalonAnthology([microCard("one"), microCard("two"), microCard("three")]),
    ).toBe(true);
    expect(
      shouldOfferSalonAnthology(
        Array.from({ length: 7 }, (_, index) => microCard(`work-${index}`)),
      ),
    ).toBe(true);
  });
});

describe("loadSalonThreadAnthologyBundle — 取稿与过滤", () => {
  it("引用 3 篇公开作品时按发文顺序返回整本", async () => {
    const first = await seedBundleWork({ slug: "first-work", title: "第一篇" });
    const second = await seedBundleWork({ slug: "second-work", title: "第二篇" });
    const third = await seedBundleWork({ slug: "third-work", title: "第三篇" });
    const bundle = await loadSalonThreadAnthologyBundle(client, thread([third, first, second]));
    expect(bundle.threadPostId).toBe("post-thread-1");
    expect(bundle.works.map((work) => work.slug)).toEqual([
      "third-work",
      "first-work",
      "second-work",
    ]);
    expect(bundle.skippedSlugs).toEqual([]);
  });

  it("members_only / draft / pending_review / submitted_sealed 全部进入 skippedSlugs", async () => {
    const publishedA = await seedBundleWork({ slug: "published-a" });
    const members = await seedBundleWork({ slug: "members-work", visibility: "members_only" });
    const draft = await seedBundleWork({ slug: "draft-work", visibility: "draft" });
    const pending = await seedBundleWork({ slug: "pending-work", visibility: "pending_review" });
    const sealed = await seedBundleWork({ slug: "sealed-work", visibility: "submitted_sealed" });
    const publishedF = await seedBundleWork({ slug: "published-f" });
    const bundle = await loadSalonThreadAnthologyBundle(
      client,
      thread([publishedA, members, draft, pending, sealed, publishedF]),
    );
    expect(bundle.works.map((work) => work.slug)).toEqual(["published-a", "published-f"]);
    expect(bundle.skippedSlugs).toEqual([
      "members-work",
      "draft-work",
      "pending-work",
      "sealed-work",
    ]);
  });

  it("D22 下架（发布后转 members_only）的作品从合订本剔除", async () => {
    const takenDown = await seedBundleWork({ slug: "taken-down-work" });
    await client.execute({
      sql: "UPDATE works SET visibility = 'members_only' WHERE id = ?",
      args: [takenDown],
    });
    const bundle = await loadSalonThreadAnthologyBundle(client, thread([takenDown]));
    expect(bundle.works).toEqual([]);
    expect(bundle.skippedSlugs).toEqual(["taken-down-work"]);
  });

  it("重复引用按 workId 去重且保序", async () => {
    const first = await seedBundleWork({ slug: "first-work" });
    const second = await seedBundleWork({ slug: "second-work" });
    const bundle = await loadSalonThreadAnthologyBundle(
      client,
      thread([second, first, second, first]),
    );
    expect(bundle.works.map((work) => work.slug)).toEqual(["second-work", "first-work"]);
    expect(bundle.skippedSlugs).toEqual([]);
  });

  it("读路径复用写入侧 30 篇上限：历史超长 JSON 只取前 30 篇", async () => {
    const ids: string[] = [];
    const slugs: string[] = [];
    for (let index = 0; index < 55; index += 1) {
      const slug = `bulk-work-${String(index).padStart(2, "0")}`;
      slugs.push(slug);
      ids.push(await seedBundleWork({ slug }));
    }
    const bundle = await loadSalonThreadAnthologyBundle(client, thread(ids));
    expect(bundle.works).toHaveLength(30);
    expect(bundle.works.map((work) => work.slug)).toEqual(slugs.slice(0, 30));
    expect(bundle.skippedSlugs).toEqual([]);
  });

  it("已不存在的 workId 静默跳过且不污染 works", async () => {
    const published = await seedBundleWork({ slug: "published-work" });
    const bundle = await loadSalonThreadAnthologyBundle(
      client,
      thread([published, "00000000-0000-4000-8000-000000000000"]),
    );
    expect(bundle.works.map((work) => work.slug)).toEqual(["published-work"]);
    expect(bundle.skippedSlugs).toEqual([]);
  });

  it("与 /search、正赛、活动、个人主页共享同一 loadAnthologyBundle 过滤结果", async () => {
    const published = await seedBundleWork({ slug: "published-work" });
    const members = await seedBundleWork({ slug: "members-work", visibility: "members_only" });
    const draft = await seedBundleWork({ slug: "draft-work", visibility: "draft" });
    const shared = await loadAnthologyBundle(client, [
      "published-work",
      "members-work",
      "draft-work",
    ]);
    const salon = await loadSalonThreadAnthologyBundle(client, thread([published, members, draft]));
    expect(salon.works).toEqual(shared.works);
    expect(salon.skippedSlugs).toEqual(shared.skippedSlugs);
  });

  it("空引用或损坏的 JSON 返回空整本而不抛错", async () => {
    expect(await loadSalonThreadAnthologyBundle(client, threadPost("post-empty", "[]"))).toEqual({
      threadPostId: "post-empty",
      works: [],
      skippedSlugs: [],
    });
    expect(
      await loadSalonThreadAnthologyBundle(client, threadPost("post-broken", "not-json")),
    ).toEqual({ threadPostId: "post-broken", works: [], skippedSlugs: [] });
  });
});
