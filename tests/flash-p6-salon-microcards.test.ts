/**
 * P6 — 单篇引用朱砂作品微匣（08 §3.1 / §MT-P6-01）。
 *
 * 每个用例一份迁移后的 `:memory:` 数据库。计数只认 `work_marks.is_public = 1`
 * 的公开点格子，按顺序展示所有已认领笔名。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SalonWorkMicroCardDto } from "@powlshaw/contracts";

import type { DatabaseHandle, LibsqlClient } from "../packages/db/src/client";
import {
  loadSalonWorkMicroCards,
  type SalonReferenceResolveOptions,
} from "../apps/web/src/server/salon/microcards";
import { loadSalonWorkMicroCards as loadFromReferences } from "../apps/web/src/server/salon/references";
import {
  createP2Database,
  seedAuthor,
  seedUser,
  seedWork,
  seedWorkAuthor,
  seedWorkMark,
} from "./helpers/p2-db";

const ALLOW_MEMBERS: SalonReferenceResolveOptions = { allowMembersOnly: true };
const GUEST: SalonReferenceResolveOptions = { allowMembersOnly: false };

let handle: DatabaseHandle;
let client: LibsqlClient;

beforeEach(async () => {
  handle = await createP2Database();
  client = handle.client;
});

interface SeedCreditInput {
  readonly name: string;
  readonly revealed?: 0 | 1;
}

interface SeedCardWorkInput {
  readonly slug: string;
  readonly title?: string;
  readonly visibility?:
    "draft" | "pending_review" | "submitted_sealed" | "published" | "members_only";
  readonly credits?: readonly SeedCreditInput[];
}

async function seedCardWork(input: SeedCardWorkInput): Promise<string> {
  const workId = await seedWork(client, {
    slug: input.slug,
    title: input.title ?? input.slug,
    visibility: input.visibility ?? "published",
  });
  const ownerId = (input.credits?.length ?? 0) > 0 ? await seedUser(client) : null;
  for (const [sortOrder, credit] of (input.credits ?? []).entries()) {
    const authorId = await seedAuthor(client, {
      displayName: credit.name,
      claimedByUserId: ownerId,
    });
    await seedWorkAuthor(client, {
      workId,
      authorId,
      sortOrder,
      isRevealed: credit.revealed ?? 1,
    });
  }
  return workId;
}

function card(slug: string, overrides: Partial<SalonWorkMicroCardDto> = {}): SalonWorkMicroCardDto {
  return {
    slug,
    title: slug,
    bylineText: "",
    doneCount: 0,
    wishCount: 0,
    memoCount: 0,
    ...overrides,
  };
}

describe("loadSalonWorkMicroCards — 聚合计数", () => {
  it("只统计 is_public = 1 的已读 / 想读 / 非空短评", async () => {
    const workId = await seedCardWork({
      slug: "marked-work",
      title: "被标记的作品",
      credits: [{ name: "甲" }],
    });
    const readerIds = await Promise.all(Array.from({ length: 6 }, () => seedUser(client)));
    await seedWorkMark(client, { userId: readerIds[0]!, targetId: workId, readStatus: "done" });
    await seedWorkMark(client, { userId: readerIds[1]!, targetId: workId, readStatus: "wish" });
    await seedWorkMark(client, {
      userId: readerIds[2]!,
      targetId: workId,
      shortMemo: "短评一则",
    });
    await seedWorkMark(client, {
      userId: readerIds[3]!,
      targetId: workId,
      readStatus: "done",
      isPublic: 0,
    });
    await seedWorkMark(client, {
      userId: readerIds[4]!,
      targetId: workId,
      readStatus: "done",
      targetType: "reading_book",
    });
    await seedWorkMark(client, {
      userId: readerIds[5]!,
      targetId: workId,
      shortMemo: "   ",
    });
    const cards = await loadSalonWorkMicroCards(client, [workId], ALLOW_MEMBERS);
    expect(cards).toEqual([
      card("marked-work", {
        title: "被标记的作品",
        bylineText: "甲",
        doneCount: 1,
        wishCount: 1,
        memoCount: 1,
      }),
    ]);
  });

  it("其他作品与 private 标记不串数", async () => {
    const first = await seedCardWork({ slug: "first-work" });
    const second = await seedCardWork({ slug: "second-work" });
    const readerId = await seedUser(client);
    await seedWorkMark(client, { userId: readerId, targetId: first, readStatus: "done" });
    await seedWorkMark(client, { userId: readerId, targetId: second, readStatus: "wish" });
    const cards = await loadSalonWorkMicroCards(client, [first, second], GUEST);
    expect(cards.map((item) => [item.slug, item.doneCount, item.wishCount])).toEqual([
      ["first-work", 1, 0],
      ["second-work", 0, 1],
    ]);
  });
});

describe("loadSalonWorkMicroCards — 署名降级", () => {
  it("按顺序展示已认领笔名，忽略旧标记", async () => {
    const workId = await seedCardWork({
      slug: "blind-work",
      credits: [
        { name: "甲", revealed: 1 },
        { name: "乙", revealed: 0 },
      ],
    });
    const cards = await loadSalonWorkMicroCards(client, [workId], ALLOW_MEMBERS);
    expect(cards[0]?.bylineText).toBe("甲 · 乙");
  });

  it("全部揭面时按 sort_order 用「 · 」连接署名", async () => {
    const workId = await seedCardWork({
      slug: "signed-work",
      credits: [{ name: "甲" }, { name: "乙" }, { name: "丙" }],
    });
    const cards = await loadSalonWorkMicroCards(client, [workId], ALLOW_MEMBERS);
    expect(cards[0]?.bylineText).toBe("甲 · 乙 · 丙");
  });

  it("没有 credit 的署名留空", async () => {
    const workId = await seedCardWork({ slug: "orphan-work" });
    const cards = await loadSalonWorkMicroCards(client, [workId], ALLOW_MEMBERS);
    expect(cards).toEqual([card("orphan-work")]);
  });
});

describe("loadSalonWorkMicroCards — 顺序与可见性", () => {
  it("按输入顺序去重返回，未知 workId 静默跳过", async () => {
    const first = await seedCardWork({ slug: "first-work" });
    const second = await seedCardWork({ slug: "second-work" });
    const cards = await loadSalonWorkMicroCards(
      client,
      [second, first, second, "missing-work-id"],
      GUEST,
    );
    expect(cards.map((item) => item.slug)).toEqual(["second-work", "first-work"]);
  });

  it("非公开可见性的作品即使被引用也不出微匣", async () => {
    const published = await seedCardWork({ slug: "published-work" });
    const members = await seedCardWork({ slug: "members-work", visibility: "members_only" });
    const draft = await seedCardWork({ slug: "draft-work", visibility: "draft" });
    const sealed = await seedCardWork({ slug: "sealed-work", visibility: "submitted_sealed" });
    const pending = await seedCardWork({ slug: "pending-work", visibility: "pending_review" });
    expect(
      (
        await loadSalonWorkMicroCards(client, [published, members, draft, sealed, pending], GUEST)
      ).map((item) => item.slug),
    ).toEqual(["published-work"]);
    expect(
      (
        await loadSalonWorkMicroCards(
          client,
          [published, members, draft, sealed, pending],
          ALLOW_MEMBERS,
        )
      ).map((item) => item.slug),
    ).toEqual(["published-work", "members-work"]);
  });

  it("空输入不查库即返回空数组", async () => {
    expect(await loadSalonWorkMicroCards(client, [], GUEST)).toEqual([]);
  });

  it("references.ts 与 microcards.ts 交付同一个微匣装载函数", () => {
    expect(loadFromReferences).toBe(loadSalonWorkMicroCards);
    expect(vi.isMockFunction(loadSalonWorkMicroCards)).toBe(false);
  });
});
