/**
 * P6 · 08 §4 R1 / §1.4 — salon quote visibility gates (`D48`, `D53`, `D75`).
 *
 * The resolver is the only place that may turn a client-supplied quote target
 * into the frozen `source_work_id` + `source_ref_json` snapshot, so every gate
 * is tested with public and members-only sources. Co-reading quotes stay behind the enrollment gate, and a
 * `taken_down` book is indistinguishable from a missing one.
 *
 * Evidence type: unit tests over the real `:memory:` schema. No Next runtime.
 */
import { randomUUID } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CreateSalonPostInput } from "@powlshaw/contracts";

import type { DatabaseHandle } from "../packages/db/src/client";
import type { SessionActor } from "../apps/web/src/server/auth/session";
import {
  loadSalonQuoteSourcesByWorkIds,
  resolveSalonQuoteSource,
  type ResolvedSalonQuote,
  type SalonQuoteErrorCode,
  type SalonQuoteResolution,
} from "../apps/web/src/server/salon/quotes";
import {
  createP2Database,
  P2_NOW,
  seedAuthor,
  seedChapter,
  seedReadingBook,
  seedUser,
  seedWork,
  seedWorkAuthor,
  type SeedWorkInput,
} from "./helpers/p2-db";

type QuoteInput = NonNullable<CreateSalonPostInput["quoteSource"]>;

let handle: DatabaseHandle;

beforeEach(async () => {
  handle = await createP2Database();
});

afterEach(async () => {
  await handle.client.close();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// local helpers (p2-db has no reading-chapter / enrollment seeder yet)
// ---------------------------------------------------------------------------

async function seedActor(username = `reader-${randomUUID().slice(0, 8)}`): Promise<SessionActor> {
  const id = await seedUser(handle.client, { username });
  return { id, username, role: "member", status: "active" };
}

interface WorkCreditSeed {
  displayName: string;
  revealed?: boolean;
  alias?: string | null;
  claimedByUserId?: string | null;
  sortOrder?: number;
}

async function seedQuotableWork(
  options: {
    slug?: string;
    title?: string;
    visibility?: SeedWorkInput["visibility"];
    structureMode?: SeedWorkInput["structureMode"];
    credits?: readonly WorkCreditSeed[];
  } = {},
): Promise<{ workId: string; slug: string; authorIds: string[] }> {
  const slug = options.slug ?? `work-${randomUUID().slice(0, 8)}`;
  const workId = await seedWork(handle.client, {
    slug,
    title: options.title ?? "门廊上的书",
    visibility: options.visibility ?? "published",
    structureMode: options.structureMode ?? "single",
  });
  const credits = options.credits ?? [{ displayName: "甲" }];
  const authorIds: string[] = [];
  for (const [index, credit] of credits.entries()) {
    const authorId = await seedAuthor(handle.client, {
      displayName: credit.displayName,
      claimedByUserId:
        credit.claimedByUserId === undefined
          ? await seedUser(handle.client)
          : credit.claimedByUserId,
    });
    await seedWorkAuthor(handle.client, {
      workId,
      authorId,
      sortOrder: credit.sortOrder ?? index,
      stageAliasCode: credit.alias ?? null,
      isRevealed: credit.revealed === false ? 0 : 1,
    });
    authorIds.push(authorId);
  }
  return { workId, slug, authorIds };
}

async function seedBookChapter(bookId: string, chapterIndex: number): Promise<void> {
  await handle.client.execute({
    sql: `INSERT INTO reading_chapters
            (id, book_id, chapter_index, title, sanitized_html, word_count)
          VALUES (?, ?, ?, ?, ?, ?)`,
    args: [
      randomUUID(),
      bookId,
      chapterIndex,
      `第${chapterIndex}章`,
      `<p>ch${chapterIndex}</p>`,
      10,
    ],
  });
}

async function seedBook(
  options: { status?: string; chapters?: number } = {},
): Promise<{ bookId: string; slug: string }> {
  const uploader = await seedUser(handle.client, { role: "admin" });
  const slug = `book-${randomUUID().slice(0, 8)}`;
  const bookId = await seedReadingBook(handle.client, {
    slug,
    uploadedById: uploader,
    status: options.status ?? "active",
    accessMode: "enrolled_only",
  });
  const total = options.chapters ?? 3;
  for (let index = 1; index <= total; index += 1) {
    await seedBookChapter(bookId, index);
  }
  await handle.client.execute({
    sql: "UPDATE reading_books SET total_chapters = ? WHERE id = ?",
    args: [total, bookId],
  });
  return { bookId, slug };
}

async function enroll(
  bookId: string,
  userId: string,
  options: { lastChapterIndex?: number; spoilerLockEnabled?: 0 | 1 } = {},
): Promise<void> {
  await handle.client.execute({
    sql: `INSERT INTO reading_enrollments
            (id, book_id, user_id, author_id, last_chapter_index, last_scroll_paragraph,
             completed_chapters_json, spoiler_lock_enabled, enrolled_at, updated_at)
          VALUES (?, ?, ?, NULL, ?, 0, '[]', ?, ?, ?)`,
    args: [
      randomUUID(),
      bookId,
      userId,
      options.lastChapterIndex ?? 1,
      options.spoilerLockEnabled ?? 1,
      P2_NOW,
      P2_NOW,
    ],
  });
}

const workQuote = (slug: string, quoteText = "　原文照录，保留标点。　"): QuoteInput => ({
  targetType: "work",
  slug,
  quoteText,
});

const workChapterQuote = (
  slug: string,
  chapterIndex: number,
  quoteText = "章节引文",
): QuoteInput => ({ targetType: "work_chapter", slug, chapterIndex, quoteText });

const bookChapterQuote = (
  slug: string,
  chapterIndex: number,
  quoteText = "共读引文",
): QuoteInput => ({ targetType: "book_chapter", slug, chapterIndex, quoteText });

function expectOk(result: SalonQuoteResolution): ResolvedSalonQuote {
  if (!result.ok) {
    throw new Error(`expected ok, got ${result.status} ${result.code}`);
  }
  return result.value;
}

function expectFail(
  result: SalonQuoteResolution,
  status: 400 | 403 | 404,
  code: SalonQuoteErrorCode,
): void {
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.status).toBe(status);
  expect(result.code).toBe(code);
}

function parseRef(value: ResolvedSalonQuote): Record<string, unknown> {
  return JSON.parse(value.sourceRefJson) as Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// work
// ---------------------------------------------------------------------------

describe("resolveSalonQuoteSource · work", () => {
  it("public 帖引用 published 且全揭面的作品：返回公开来源、连接署名并原样保留 quoteText", async () => {
    const { workId, slug } = await seedQuotableWork({
      title: "门廊上的书",
      credits: [{ displayName: "甲" }, { displayName: "乙" }],
    });
    const quoteText = "　原文照录，保留标点。<br> 与空白。　";

    const value = expectOk(
      await resolveSalonQuoteSource(
        handle.client,
        await seedActor(),
        workQuote(slug, quoteText),
        "public",
      ),
    );

    expect(value.displayNameOverride).toBeNull();
    expect(value.quoteText).toBe(quoteText);
    expect(value.sourceWorkId).toBe(workId);
    expect(value.source).not.toBeNull();
    expect(value.source).toMatchObject({
      slug,
      title: "门廊上的书",
      quoteText,
      authorDisplayName: "甲 · 乙",
      workId,
      visibility: "published",
      isRevealed: true,
    });
    expect(value.source !== null && "chapterIndex" in value.source).toBe(false);
    expect(parseRef(value)).toEqual({
      targetType: "work",
      workId,
      slug,
      chapterIndex: null,
      quoteText,
    });
  });

  it("公开引用只展示已认领的署名", async () => {
    const { slug } = await seedQuotableWork({
      credits: [
        { displayName: "甲" },
        { displayName: "未揭面", revealed: false, claimedByUserId: null },
      ],
    });

    expect(
      expectOk(
        await resolveSalonQuoteSource(handle.client, await seedActor(), workQuote(slug), "public"),
      ).source?.authorDisplayName,
    ).toBe("甲");
  });

  it("自引公开作品也显示已认领笔名", async () => {
    const actor = await seedActor();
    const { slug } = await seedQuotableWork({
      credits: [
        { displayName: "公开作者" },
        { displayName: "本人", revealed: false, claimedByUserId: actor.id, alias: "夜航船" },
      ],
    });

    expect(
      expectOk(await resolveSalonQuoteSource(handle.client, actor, workQuote(slug), "public"))
        .source?.authorDisplayName,
    ).toBe("公开作者 · 本人");
  });

  it("成员帖自引公开作品不覆盖发帖人署名", async () => {
    const actor = await seedActor();
    const { workId, slug } = await seedQuotableWork({
      credits: [
        { displayName: "公开作者" },
        { displayName: "本人", revealed: false, claimedByUserId: actor.id, alias: "  夜航船  " },
      ],
    });

    const value = expectOk(
      await resolveSalonQuoteSource(handle.client, actor, workQuote(slug, "摘句"), "members_only"),
    );

    expect(value.source?.authorDisplayName).toBe("公开作者 · 本人");
    expect(value.sourceWorkId).toBe(workId);
    expect(value.displayNameOverride).toBeNull();
    expect(value.quoteText).toBe("摘句");
    expect(parseRef(value)).toEqual({
      targetType: "work",
      workId,
      slug,
      chapterIndex: null,
      quoteText: "摘句",
    });
  });

  it("成员引用无认领笔名的公开作品时来源署名留空", async () => {
    const { slug } = await seedQuotableWork({
      credits: [{ displayName: "未揭面", revealed: false, claimedByUserId: null }],
    });

    const value = expectOk(
      await resolveSalonQuoteSource(
        handle.client,
        await seedActor(),
        workQuote(slug),
        "members_only",
      ),
    );

    expect(value.source?.authorDisplayName).toBe("");
    expect(value.displayNameOverride).toBeNull();
  });

  it("public 帖引用 works.visibility='members_only' 的作品：403 同一错误码", async () => {
    const { slug } = await seedQuotableWork({ visibility: "members_only" });

    expectFail(
      await resolveSalonQuoteSource(handle.client, await seedActor(), workQuote(slug), "public"),
      403,
      "blind_work_public_quote_blocked",
    );
  });

  it("members_only 帖引用 members_only 作品（全揭面）：允许但 source 置 null，snapshot 仍写入", async () => {
    const { workId, slug } = await seedQuotableWork({ visibility: "members_only" });

    const value = expectOk(
      await resolveSalonQuoteSource(
        handle.client,
        await seedActor(),
        workQuote(slug),
        "members_only",
      ),
    );

    expect(value.source).toBeNull();
    expect(value.sourceWorkId).toBe(workId);
    expect(value.displayNameOverride).toBeNull();
    expect(parseRef(value)["workId"]).toBe(workId);
  });

  it("未发布作品（draft / pending_review / submitted_sealed）对两种帖一律 404 quote_source_not_found", async () => {
    const actor = await seedActor();
    for (const visibility of ["draft", "pending_review", "submitted_sealed"] as const) {
      const { slug } = await seedQuotableWork({ visibility });
      for (const postVisibility of ["public", "members_only"] as const) {
        expectFail(
          await resolveSalonQuoteSource(handle.client, actor, workQuote(slug), postVisibility),
          404,
          "quote_source_not_found",
        );
      }
    }
  });

  it("未知 slug、ULID 形 slug、超长与含空格 slug 一律 404（不触达查询）", async () => {
    const actor = await seedActor();
    const { slug: ulidSlug } = await seedQuotableWork({ slug: "01ARZ3NDEKTSV4RRFFQ69G5FAV" });
    for (const slug of [
      `missing-${randomUUID().slice(0, 8)}`,
      ulidSlug,
      "带 空格",
      "",
      "a".repeat(81),
      "  padded  ",
    ]) {
      expectFail(
        await resolveSalonQuoteSource(handle.client, actor, workQuote(slug), "members_only"),
        404,
        "quote_source_not_found",
      );
    }
  });
});

// ---------------------------------------------------------------------------
// work_chapter
// ---------------------------------------------------------------------------

describe("resolveSalonQuoteSource · work_chapter", () => {
  it("public 帖引用 published 章节：source.chapterIndex 为读者序位，source 指向所属作品", async () => {
    const { workId, slug } = await seedQuotableWork({ structureMode: "multi_chapter" });
    await seedChapter(handle.client, {
      workId,
      sortOrder: 0,
      title: "一",
      visibility: "published",
    });
    await seedChapter(handle.client, {
      workId,
      sortOrder: 1,
      title: "二",
      slug: "second",
      visibility: "published",
    });
    await seedChapter(handle.client, {
      workId,
      sortOrder: 2,
      title: "三",
      visibility: "published",
    });

    const value = expectOk(
      await resolveSalonQuoteSource(
        handle.client,
        await seedActor(),
        workChapterQuote(slug, 2, "第二章引文"),
        "public",
      ),
    );

    expect(value.source).toMatchObject({
      slug,
      title: "门廊上的书",
      quoteText: "第二章引文",
      authorDisplayName: "甲",
      chapterIndex: 2,
      workId,
      visibility: "published",
      isRevealed: true,
    });
    expect(value.sourceWorkId).toBe(workId);
    expect(parseRef(value)).toEqual({
      targetType: "work_chapter",
      chapterSlug: "second",
      workId,
      slug,
      chapterIndex: 2,
      quoteText: "第二章引文",
    });
  });

  it("章节序位不存在：404 chapter_not_found", async () => {
    const { workId, slug } = await seedQuotableWork({ structureMode: "multi_chapter" });
    await seedChapter(handle.client, { workId, sortOrder: 0, visibility: "published" });

    expectFail(
      await resolveSalonQuoteSource(
        handle.client,
        await seedActor(),
        workChapterQuote(slug, 9),
        "members_only",
      ),
      404,
      "chapter_not_found",
    );
  });

  it("public 帖引用 work_chapters.visibility='members_only' 的章节：403", async () => {
    const { workId, slug } = await seedQuotableWork({ structureMode: "multi_chapter" });
    await seedChapter(handle.client, { workId, sortOrder: 0, visibility: "published" });
    await seedChapter(handle.client, { workId, sortOrder: 1, visibility: "members_only" });

    expectFail(
      await resolveSalonQuoteSource(
        handle.client,
        await seedActor(),
        workChapterQuote(slug, 2),
        "public",
      ),
      403,
      "blind_work_public_quote_blocked",
    );
  });

  it("members_only 帖引用 members_only 章节：允许，source 置 null 但 ref 保留章节序位", async () => {
    const { workId, slug } = await seedQuotableWork({ structureMode: "multi_chapter" });
    await seedChapter(handle.client, { workId, sortOrder: 0, visibility: "published" });
    await seedChapter(handle.client, { workId, sortOrder: 1, visibility: "members_only" });

    const value = expectOk(
      await resolveSalonQuoteSource(
        handle.client,
        await seedActor(),
        workChapterQuote(slug, 2),
        "members_only",
      ),
    );

    expect(value.source).toBeNull();
    expect(value.sourceWorkId).toBe(workId);
    expect(value.displayNameOverride).toBeNull();
    expect(parseRef(value)["chapterIndex"]).toBe(2);
    expect(parseRef(value)["targetType"]).toBe("work_chapter");
  });

  it("members_only 帖引用 published 章节：source 仍按公开来源投影（非 null）", async () => {
    const { workId, slug } = await seedQuotableWork({ structureMode: "multi_chapter" });
    await seedChapter(handle.client, { workId, sortOrder: 0, visibility: "published" });

    const value = expectOk(
      await resolveSalonQuoteSource(
        handle.client,
        await seedActor(),
        workChapterQuote(slug, 1),
        "members_only",
      ),
    );

    expect(value.source).not.toBeNull();
    expect(value.source?.chapterIndex).toBe(1);
    expect(value.displayNameOverride).toBeNull();
  });

  it("draft 章节不占序位、也不可被引用：越界请求 404，引用仍按读者可见章节计数", async () => {
    const { workId, slug } = await seedQuotableWork({ structureMode: "multi_chapter" });
    await seedChapter(handle.client, { workId, sortOrder: 0, visibility: "published" });
    await seedChapter(handle.client, { workId, sortOrder: 1, visibility: "draft" });
    await seedChapter(handle.client, { workId, sortOrder: 2, visibility: "published" });

    const value = expectOk(
      await resolveSalonQuoteSource(
        handle.client,
        await seedActor(),
        workChapterQuote(slug, 2),
        "members_only",
      ),
    );
    expect(value.source?.chapterIndex).toBe(2);

    expectFail(
      await resolveSalonQuoteSource(
        handle.client,
        await seedActor(),
        workChapterQuote(slug, 3),
        "members_only",
      ),
      404,
      "chapter_not_found",
    );
  });

  it("work_chapter 省略 chapterIndex：按读者序位第 1 章解析（契约字段可缺省）", async () => {
    const { workId, slug } = await seedQuotableWork({ structureMode: "multi_chapter" });
    await seedChapter(handle.client, { workId, sortOrder: 0, visibility: "published" });
    await seedChapter(handle.client, { workId, sortOrder: 1, visibility: "published" });

    const value = expectOk(
      await resolveSalonQuoteSource(
        handle.client,
        await seedActor(),
        { targetType: "work_chapter", slug, quoteText: "首章引文" },
        "members_only",
      ),
    );
    expect(value.source?.chapterIndex).toBe(1);
    expect(parseRef(value)["chapterIndex"]).toBe(1);
  });

  it("work_chapter 省略 chapterIndex 且首章 members_only：public 帖 403（章节闸不因缺省放行）", async () => {
    const { workId, slug } = await seedQuotableWork({ structureMode: "multi_chapter" });
    await seedChapter(handle.client, { workId, sortOrder: 0, visibility: "members_only" });

    expectFail(
      await resolveSalonQuoteSource(
        handle.client,
        await seedActor(),
        { targetType: "work_chapter", slug, quoteText: "越界摘录" },
        "public",
      ),
      403,
      "blind_work_public_quote_blocked",
    );
  });

  it("work_chapter 非法 chapterIndex 与无章节：404 chapter_not_found", async () => {
    const { workId, slug } = await seedQuotableWork({ structureMode: "multi_chapter" });
    await seedChapter(handle.client, { workId, sortOrder: 0, visibility: "published" });
    const actor = await seedActor();
    for (const chapterIndex of [0, -1, 1.5, Number.NaN]) {
      expectFail(
        await resolveSalonQuoteSource(
          handle.client,
          actor,
          { targetType: "work_chapter", slug, chapterIndex, quoteText: "引文" },
          "members_only",
        ),
        404,
        "chapter_not_found",
      );
    }

    const empty = await seedQuotableWork({ structureMode: "multi_chapter" });
    expectFail(
      await resolveSalonQuoteSource(
        handle.client,
        actor,
        { targetType: "work_chapter", slug: empty.slug, quoteText: "无章节引文" },
        "members_only",
      ),
      404,
      "chapter_not_found",
    );
  });
});

// ---------------------------------------------------------------------------
// book_chapter
// ---------------------------------------------------------------------------

describe("resolveSalonQuoteSource · book_chapter", () => {
  it("public 帖引用共读章节：403 reading_book_public_quote_blocked（不查报名）", async () => {
    const actor = await seedActor();
    const { slug } = await seedBook();

    expectFail(
      await resolveSalonQuoteSource(handle.client, actor, bookChapterQuote(slug, 1), "public"),
      403,
      "reading_book_public_quote_blocked",
    );
  });

  it("members_only 帖未报名：403 book_chapter_not_enrolled", async () => {
    const { slug } = await seedBook();

    expectFail(
      await resolveSalonQuoteSource(
        handle.client,
        await seedActor(),
        bookChapterQuote(slug, 1),
        "members_only",
      ),
      403,
      "book_chapter_not_enrolled",
    );
  });

  it("已报名成员可引用超出进度的章节", async () => {
    const actor = await seedActor();
    const { bookId, slug } = await seedBook({ chapters: 3 });
    await enroll(bookId, actor.id, { lastChapterIndex: 1, spoilerLockEnabled: 1 });

    const value = expectOk(
      await resolveSalonQuoteSource(
        handle.client,
        actor,
        bookChapterQuote(slug, 2),
        "members_only",
      ),
    );
    expect(parseRef(value)).toMatchObject({ bookId, chapterIndex: 2 });
    expect(value.source).toBeNull();
  });

  it("已报名且进度内：允许，source 恒 null、sourceWorkId 恒 null、ref 为 book_chapter 形状", async () => {
    const actor = await seedActor();
    const { bookId, slug } = await seedBook({ chapters: 3 });
    await enroll(bookId, actor.id, { lastChapterIndex: 2, spoilerLockEnabled: 1 });
    const quoteText = "第 2 章的一句原文";

    const value = expectOk(
      await resolveSalonQuoteSource(
        handle.client,
        actor,
        bookChapterQuote(slug, 2, quoteText),
        "members_only",
      ),
    );

    expect(value.source).toBeNull();
    expect(value.sourceWorkId).toBeNull();
    expect(value.displayNameOverride).toBeNull();
    expect(value.quoteText).toBe(quoteText);
    expect(parseRef(value)).toEqual({
      targetType: "book_chapter",
      bookId,
      bookSlug: slug,
      chapterIndex: 2,
      quoteText,
    });
  });

  it("防剧透关闭后，超出当前进度的章节也允许引用", async () => {
    const actor = await seedActor();
    const { bookId, slug } = await seedBook({ chapters: 3 });
    await enroll(bookId, actor.id, { lastChapterIndex: 1, spoilerLockEnabled: 0 });

    const value = expectOk(
      await resolveSalonQuoteSource(
        handle.client,
        actor,
        bookChapterQuote(slug, 3),
        "members_only",
      ),
    );
    expect(value.source).toBeNull();
    expect(parseRef(value)["chapterIndex"]).toBe(3);
  });

  it("taken_down 的共读：两种可见性均 404 quote_source_not_found（报名也救不回）", async () => {
    const actor = await seedActor();
    const { bookId, slug } = await seedBook({ status: "taken_down", chapters: 2 });
    await enroll(bookId, actor.id, { lastChapterIndex: 2, spoilerLockEnabled: 0 });

    for (const postVisibility of ["public", "members_only"] as const) {
      expectFail(
        await resolveSalonQuoteSource(
          handle.client,
          actor,
          bookChapterQuote(slug, 1),
          postVisibility,
        ),
        404,
        "quote_source_not_found",
      );
    }
  });

  it("已报名且进度内但章节不存在：404 chapter_not_found", async () => {
    const actor = await seedActor();
    const { bookId, slug } = await seedBook({ chapters: 2 });
    await enroll(bookId, actor.id, { lastChapterIndex: 5, spoilerLockEnabled: 0 });

    expectFail(
      await resolveSalonQuoteSource(
        handle.client,
        actor,
        bookChapterQuote(slug, 3),
        "members_only",
      ),
      404,
      "chapter_not_found",
    );
  });

  it("共读书不存在：两种可见性均 404 quote_source_not_found", async () => {
    const actor = await seedActor();
    for (const postVisibility of ["public", "members_only"] as const) {
      expectFail(
        await resolveSalonQuoteSource(
          handle.client,
          actor,
          bookChapterQuote(`missing-${randomUUID().slice(0, 8)}`, 1),
          postVisibility,
        ),
        404,
        "quote_source_not_found",
      );
    }
  });
});

// ---------------------------------------------------------------------------
// identity & serialization
// ---------------------------------------------------------------------------

describe("resolveSalonQuoteSource · identity & serialization", () => {
  it("单作者署名直接使用 display_name，不加连接符", async () => {
    const { slug } = await seedQuotableWork({ credits: [{ displayName: "独舟" }] });

    const value = expectOk(
      await resolveSalonQuoteSource(handle.client, await seedActor(), workQuote(slug), "public"),
    );
    expect(value.source?.authorDisplayName).toBe("独舟");
  });

  it("多作者署名按 sort_order 以 ' · ' 连接（与微匣一致），不受创建顺序影响", async () => {
    const { slug } = await seedQuotableWork({
      credits: [
        { displayName: "后", sortOrder: 2 },
        { displayName: "先", sortOrder: 1 },
        { displayName: "更后", sortOrder: 3 },
      ],
    });

    const value = expectOk(
      await resolveSalonQuoteSource(handle.client, await seedActor(), workQuote(slug), "public"),
    );
    expect(value.source?.authorDisplayName).toBe("先 · 后 · 更后");
  });

  it("quoteText 只做快照，不做 HTML 清洗或裁剪", async () => {
    const quoteText = '  第一行\n第二行 <b>粗体</b> & "引号"  ';
    const { slug } = await seedQuotableWork();

    const value = expectOk(
      await resolveSalonQuoteSource(
        handle.client,
        await seedActor(),
        workQuote(slug, quoteText),
        "public",
      ),
    );
    expect(value.quoteText).toBe(quoteText);
    expect(value.source?.quoteText).toBe(quoteText);
    expect(parseRef(value)["quoteText"]).toBe(quoteText);
  });

  it("sourceRefJson 是可解析的稳定快照，sourceWorkId 与 work/work_chapter 的 works.id 对齐", async () => {
    const { workId, slug } = await seedQuotableWork({ structureMode: "multi_chapter" });
    await seedChapter(handle.client, { workId, sortOrder: 0, visibility: "published" });

    const workValue = expectOk(
      await resolveSalonQuoteSource(handle.client, await seedActor(), workQuote(slug), "public"),
    );
    const chapterValue = expectOk(
      await resolveSalonQuoteSource(
        handle.client,
        await seedActor(),
        workChapterQuote(slug, 1),
        "public",
      ),
    );

    expect(workValue.sourceWorkId).toBe(workId);
    expect(chapterValue.sourceWorkId).toBe(workId);
    expect(Object.keys(parseRef(workValue)).sort()).toEqual(
      ["chapterIndex", "quoteText", "slug", "targetType", "workId"].sort(),
    );
    expect(Object.keys(parseRef(chapterValue)).sort()).toEqual(
      ["chapterIndex", "chapterSlug", "quoteText", "slug", "targetType", "workId"].sort(),
    );
  });
});

// ---------------------------------------------------------------------------
// batch projection
// ---------------------------------------------------------------------------

describe("loadSalonQuoteSourcesByWorkIds", () => {
  it("批量来源只需公开且 slug 安全", async () => {
    const visible = await seedQuotableWork({
      title: "公开全书",
      credits: [{ displayName: "甲" }, { displayName: "乙" }],
    });
    const unrevealed = await seedQuotableWork({
      credits: [{ displayName: "甲" }, { displayName: "隐", revealed: false }],
    });
    const membersOnly = await seedQuotableWork({ visibility: "members_only" });
    const draft = await seedQuotableWork({ visibility: "draft" });
    const ulidSlug = await seedQuotableWork({ slug: "01ARZ3NDEKTSV4RRFFQ69G5FAV" });
    const unknownId = randomUUID();

    const map = await loadSalonQuoteSourcesByWorkIds(handle.client, [
      visible.workId,
      unrevealed.workId,
      membersOnly.workId,
      draft.workId,
      ulidSlug.workId,
      unknownId,
      // 红队形状：参数化查询不得让拼接串改变结果集
      "x') OR 1=1 --",
      "",
    ]);

    expect(map.size).toBe(2);
    expect(map.get(unrevealed.workId)?.authorDisplayName).toBe("甲 · 隐");
    expect(map.get(visible.workId)).toEqual({
      slug: visible.slug,
      title: "公开全书",
      quoteText: "",
      authorDisplayName: "甲 · 乙",
      workId: visible.workId,
      visibility: "published",
      isRevealed: true,
    });
    expect(map.has(unknownId)).toBe(false);
  });

  it("空输入返回空 Map；重复 id 去重；批量查询不产生 N+1", async () => {
    const first = await seedQuotableWork({ credits: [{ displayName: "甲" }] });
    const second = await seedQuotableWork({ credits: [{ displayName: "乙" }] });

    const empty = await loadSalonQuoteSourcesByWorkIds(handle.client, []);
    expect(empty.size).toBe(0);

    const execute = vi.spyOn(handle.client, "execute");
    const map = await loadSalonQuoteSourcesByWorkIds(handle.client, [
      first.workId,
      first.workId,
      second.workId,
    ]);
    const queries = execute.mock.calls.length;

    expect(map.size).toBe(2);
    expect(map.get(second.workId)?.authorDisplayName).toBe("乙");
    // one works query + one credits query, independent of the number of posts
    expect(queries).toBeGreaterThanOrEqual(1);
    expect(queries).toBeLessThanOrEqual(2);
  });
});
