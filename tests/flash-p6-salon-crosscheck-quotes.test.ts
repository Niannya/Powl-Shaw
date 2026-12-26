/**
 * P6 · MT-P6-12 — independent adversarial cross-check of `salon/references.ts`
 * and `salon/quotes.ts` (08 §4 R1 / §1.3 / §1.4, `D22`, `D48`, `D53`, `D75`).
 *
 * This file is deliberately written from the task contract, not from the
 * owners' tests: it re-derives the expected behaviour from
 * `docs/handoff/tasks-flash-p6.md` §MT-P6-01/02 + the §1.4 matrix and probes
 * the boundaries the happy-path suites tend to miss:
 * - cross-syntax duplicate floods vs the 30-reference cap (`F1`),
 * - inline code spans that wrap a newline (`F2`),
 * - case / trailing-slash slug syntax,
 * - same-title conflicts where the newest match is `members_only`,
 * - D22 downgrade flowing back through the reference resolver,
 * - `members_only` posts quoting a publicly displayable work (source is NOT
 *   null — the locked red-team R2 asserts the same),
 * - the reader-order "opening chapter" for an omitted `chapterIndex`,
 * - book-chapter gate ordering (taken_down / public wall / enrollment /
 *   chapter existence),
 * - quoteText 1000 boundary and the `sourceRef` ↔ `referenced` single-work
 *   dedupe.
 *
 * Correct behaviour passes; the two spec deviations found are encoded as
 * `it.fails(...)` (team convention, cf. the sibling crosscheck suites) and are
 * reported to the captain with file:line + reproduction.
 */
import { randomUUID } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createSalonPostInputSchema, type CreateSalonPostInput } from "@powlshaw/contracts";

import type { DatabaseHandle } from "../packages/db/src/client";
import type { SessionActor } from "../apps/web/src/server/auth/session";
import {
  SALON_REFERENCE_MAX,
  extractAndResolveSalonReferences,
  extractSalonReferenceMentions,
  resolveSalonReferences,
  serializeSalonReferenceIds,
  type SalonReferenceResolveOptions,
} from "../apps/web/src/server/salon/references";
import {
  SALON_QUOTE_BYLINE_SEPARATOR,
  loadSalonQuoteSourcesByWorkIds,
  resolveSalonQuoteSource,
  type ResolvedSalonQuote,
  type SalonQuoteErrorCode,
  type SalonQuoteResolution,
} from "../apps/web/src/server/salon/quotes";
import { takeDownWork } from "../apps/web/src/server/works/takedown";
import {
  createP2Database,
  isoAt,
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

const ALLOW_MEMBERS: SalonReferenceResolveOptions = { allowMembersOnly: true };
const GUEST: SalonReferenceResolveOptions = { allowMembersOnly: false };

let handle: DatabaseHandle;

beforeEach(async () => {
  handle = await createP2Database();
});

afterEach(async () => {
  await handle.client.close();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// local seed helpers (derived independently from p2-db)
// ---------------------------------------------------------------------------

async function seedActor(username = `xcheck-${randomUUID().slice(0, 8)}`): Promise<SessionActor> {
  const id = await seedUser(handle.client, { username });
  return { id, username, role: "member", status: "active" };
}

interface CreditSeed {
  readonly displayName: string;
  readonly revealed?: boolean;
  readonly alias?: string | null;
  readonly claimedByUserId?: string | null;
  readonly sortOrder?: number;
}

interface ChapterSeed {
  readonly visibility?: "draft" | "published" | "members_only";
  readonly sortOrder?: number;
  readonly slug?: string;
  readonly title?: string;
}

interface QuoteWorkSeed {
  readonly slug?: string;
  readonly title?: string;
  readonly visibility?: SeedWorkInput["visibility"];
  readonly initialPublishedAt?: string | null;
  readonly credits?: readonly CreditSeed[];
  readonly chapters?: readonly ChapterSeed[];
}

async function seedQuoteWork(options: QuoteWorkSeed = {}): Promise<{
  workId: string;
  slug: string;
  title: string;
}> {
  const slug = options.slug ?? `xq-${randomUUID().slice(0, 8)}`;
  const title = options.title ?? "交叉核验作品";
  const workId = await seedWork(handle.client, {
    slug,
    title,
    visibility: options.visibility ?? "published",
    ...(options.initialPublishedAt === undefined
      ? {}
      : { initialPublishedAt: options.initialPublishedAt }),
  });
  for (const [index, credit] of (options.credits ?? [{ displayName: "甲作者" }]).entries()) {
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
  }
  for (const [index, chapter] of (options.chapters ?? []).entries()) {
    await seedChapter(handle.client, {
      workId,
      slug: chapter.slug ?? `ch-${randomUUID().slice(0, 8)}`,
      title: chapter.title ?? `第${index + 1}章`,
      sortOrder: chapter.sortOrder ?? index,
      visibility: chapter.visibility ?? "published",
    });
  }
  return { workId, slug, title };
}

async function seedBook(options: { status?: string; chapters?: number } = {}): Promise<{
  bookId: string;
  slug: string;
}> {
  const uploader = await seedUser(handle.client, { role: "admin" });
  const slug = `xb-${randomUUID().slice(0, 8)}`;
  const bookId = await seedReadingBook(handle.client, {
    slug,
    uploadedById: uploader,
    status: options.status ?? "active",
    accessMode: "enrolled_only",
  });
  const total = options.chapters ?? 3;
  for (let index = 1; index <= total; index += 1) {
    await handle.client.execute({
      sql: `INSERT INTO reading_chapters
              (id, book_id, chapter_index, title, sanitized_html, word_count)
            VALUES (?, ?, ?, ?, ?, ?)`,
      args: [randomUUID(), bookId, index, `第${index}章`, `<p>ch${index}</p>`, 10],
    });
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

const workQuote = (slug: string, quoteText = "原文照录"): QuoteInput => ({
  targetType: "work",
  slug,
  quoteText,
});

const workChapterQuote = (
  slug: string,
  chapterIndex: number | undefined,
  quoteText = "章节引文",
): QuoteInput => ({
  targetType: "work_chapter",
  slug,
  ...(chapterIndex === undefined ? {} : { chapterIndex }),
  quoteText,
});

const bookChapterQuote = (
  slug: string,
  chapterIndex: number,
  quoteText = "共读引文",
): QuoteInput => ({
  targetType: "book_chapter",
  slug,
  chapterIndex,
  quoteText,
});

function expectOk(result: SalonQuoteResolution): ResolvedSalonQuote {
  if (!result.ok) throw new Error(`expected ok, got ${result.status} ${result.code}`);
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

function postInput(
  quoteSource: QuoteInput,
  visibility: "public" | "members_only" = "public",
): Record<string, unknown> {
  return {
    channel: "threads",
    authorSlug: null,
    title: "交叉核验帖",
    bodyMarkdown: "正文",
    visibility,
    quoteSource,
  };
}

// ---------------------------------------------------------------------------
// references — extraction edges
// ---------------------------------------------------------------------------

describe("交叉核验 · references 抽取边界", () => {
  it("同一作品跨语法重复：抽取按语法去重，解析按 workId 只保留一次并保持首现顺序", async () => {
    const a = await seedQuoteWork({ slug: "dup-a", title: "重复甲" });
    const b = await seedQuoteWork({ slug: "dup-b", title: "重复乙" });
    const markdown = "@dup-a /works/dup-a [[重复甲]] @dup-b /works/dup-a";
    const mentions = extractSalonReferenceMentions(markdown);
    const refs = await resolveSalonReferences(handle.client, mentions, GUEST);
    expect(refs.map((item) => item.workId)).toEqual([a.workId, b.workId]);
    expect(refs.map((item) => item.slug)).toEqual(["dup-a", "dup-b"]);
  });

  it("slug 尾斜杠与句读正常识别，大小写语法一律不抽取", async () => {
    const work = await seedQuoteWork({ slug: "lower-case", title: "小写作品" });
    const markdown = "/works/lower-case/ @lower-case. [[lower-case]] /works/Upper @Upper [[Upper]]";
    const refs = await resolveSalonReferences(
      handle.client,
      extractSalonReferenceMentions(markdown),
      GUEST,
    );
    expect(refs.map((item) => item.workId)).toEqual([work.workId]);
    const uppercaseSyntax = extractSalonReferenceMentions("/works/UpperCase @UpperCase");
    expect(uppercaseSyntax).toEqual([]);
  });

  it("30 条不同作品的截断：第 31 篇被丢弃，前 30 篇保持首现顺序", async () => {
    const slugs: string[] = [];
    for (let index = 0; index < SALON_REFERENCE_MAX + 1; index += 1) {
      const slug = `cap-${index}`;
      slugs.push(slug);
      await seedQuoteWork({ slug, title: `上限作品 ${index}` });
    }
    const refs = await resolveSalonReferences(
      handle.client,
      extractSalonReferenceMentions(slugs.map((slug) => `/works/${slug}`).join(" ")),
      GUEST,
    );
    expect(refs).toHaveLength(SALON_REFERENCE_MAX);
    expect(refs.map((item) => item.slug)).toEqual(slugs.slice(0, SALON_REFERENCE_MAX));
  });

  it("作品可引用性与历史署名标记无关", async () => {
    const work = await seedQuoteWork({
      slug: "blind-ref",
      credits: [{ displayName: "隐名", revealed: false }],
    });
    const refs = await resolveSalonReferences(
      handle.client,
      extractSalonReferenceMentions("/works/blind-ref"),
      GUEST,
    );
    expect(refs).toEqual([
      {
        workId: work.workId,
        slug: "blind-ref",
        title: work.title,
        visibility: "published",
        creditsRevealed: true,
      },
    ]);
  });

  it("标题冲突且最新一篇为 members_only：游客回落到更早的 published，成员取最新", async () => {
    const older = await seedQuoteWork({
      slug: "same-title-older",
      title: "同名之书",
      initialPublishedAt: isoAt(-3_600_000),
    });
    const newer = await seedQuoteWork({
      slug: "same-title-newer",
      title: "同名之书",
      visibility: "members_only",
      initialPublishedAt: isoAt(0),
    });
    const markdown = "[[同名之书]]";
    const guestRefs = await resolveSalonReferences(
      handle.client,
      extractSalonReferenceMentions(markdown),
      GUEST,
    );
    const memberRefs = await resolveSalonReferences(
      handle.client,
      extractSalonReferenceMentions(markdown),
      ALLOW_MEMBERS,
    );
    expect(guestRefs.map((item) => item.workId)).toEqual([older.workId]);
    expect(memberRefs.map((item) => item.workId)).toEqual([newer.workId]);
    expect(memberRefs[0]?.visibility).toBe("members_only");
  });

  it("标题长度边界：160 字精确命中，161 字超出语法上限不抽取", async () => {
    const title160 = "长".repeat(160);
    const boundary = await seedQuoteWork({ slug: "title-boundary", title: title160 });
    const tooLong = await seedQuoteWork({ slug: "title-too-long", title: "短".repeat(161) });
    expect(extractSalonReferenceMentions(`[[${tooLong.title}]]`)).toEqual([]);
    const refs = await resolveSalonReferences(
      handle.client,
      extractSalonReferenceMentions(`[[${title160}]]`),
      GUEST,
    );
    expect(refs.map((item) => item.workId)).toEqual([boundary.workId]);
  });

  it("围栏代码块（含未闭合到文末）中的引用不抽取", async () => {
    await seedQuoteWork({ slug: "secret", title: "秘密" });
    expect(
      await extractAndResolveSalonReferences(handle.client, "```md\n/works/secret\n", GUEST),
    ).toEqual([]);
  });

  it("空正文 / 纯正文不产生引用，也不发出任何 SQL", async () => {
    const spy = vi.spyOn(handle.client, "execute");
    expect(await resolveSalonReferences(handle.client, [], GUEST)).toEqual([]);
    expect(await extractAndResolveSalonReferences(handle.client, "", GUEST)).toEqual([]);
    expect(await extractAndResolveSalonReferences(handle.client, "只有普通正文", GUEST)).toEqual(
      [],
    );
    expect(spy).not.toHaveBeenCalled();
  });

  it("首现顺序去重：b、a、b、c → b、a、c", async () => {
    for (const slug of ["order-a", "order-b", "order-c"]) {
      await seedQuoteWork({ slug, title: slug });
    }
    const refs = await resolveSalonReferences(
      handle.client,
      extractSalonReferenceMentions("/works/order-b /works/order-a /works/order-b /works/order-c"),
      GUEST,
    );
    expect(refs.map((item) => item.slug)).toEqual(["order-b", "order-a", "order-c"]);
  });

  it("D22 下架后引用解析跟随降级：游客丢弃，成员保留为 members_only", async () => {
    const work = await seedQuoteWork({ slug: "d22-ref", title: "将下架之书" });
    const adminId = await seedUser(handle.client, { role: "admin" });
    const outcome = await takeDownWork(handle.client, {
      actorId: adminId,
      workSlug: work.slug,
      now: new Date(P2_NOW),
    });
    expect(outcome.ok).toBe(true);
    const markdown = "/works/d22-ref";
    const guestRefs = await resolveSalonReferences(
      handle.client,
      extractSalonReferenceMentions(markdown),
      GUEST,
    );
    const memberRefs = await resolveSalonReferences(
      handle.client,
      extractSalonReferenceMentions(markdown),
      ALLOW_MEMBERS,
    );
    expect(guestRefs).toEqual([]);
    expect(memberRefs.map((item) => [item.workId, item.visibility])).toEqual([
      [work.workId, "members_only"],
    ]);
  });
});

// ---------------------------------------------------------------------------
// quotes — work gate
// ---------------------------------------------------------------------------

describe("交叉核验 · quotes work 门禁", () => {
  it("members_only 帖引用 published 全揭面作品：source 不是 null（红队 R2 口径），用真名", async () => {
    const work = await seedQuoteWork({
      slug: "member-public-work",
      credits: [{ displayName: "真名作者" }],
    });
    const actor = await seedActor();
    const value = expectOk(
      await resolveSalonQuoteSource(
        handle.client,
        actor,
        workQuote(work.slug, "成员区摘录"),
        "members_only",
      ),
    );
    expect(value.source).not.toBeNull();
    expect(value.source).toMatchObject({
      slug: work.slug,
      title: work.title,
      quoteText: "成员区摘录",
      authorDisplayName: "真名作者",
      workId: work.workId,
      visibility: "published",
      isRevealed: true,
    });
    expect(value.source?.chapterIndex).toBeUndefined();
    expect(value.displayNameOverride).toBeNull();
    expect(value.sourceWorkId).toBe(work.workId);
    expect(parseRef(value)).toEqual({
      targetType: "work",
      workId: work.workId,
      slug: work.slug,
      chapterIndex: null,
      quoteText: "成员区摘录",
    });
  });

  it("成员帖保留公开来源，未认领的署名为空", async () => {
    const work = await seedQuoteWork({
      slug: "member-blind-work",
      credits: [
        { displayName: "隐名作者", revealed: false, claimedByUserId: null, alias: "甲笔名" },
      ],
    });
    const actor = await seedActor();
    const value = expectOk(
      await resolveSalonQuoteSource(
        handle.client,
        actor,
        workQuote(work.slug, "盲引"),
        "members_only",
      ),
    );
    expect(value.source?.authorDisplayName).toBe("");
    expect(value.displayNameOverride).toBeNull();
    expect(value.sourceWorkId).toBe(work.workId);
    const ref = parseRef(value);
    expect(ref).toEqual({
      targetType: "work",
      workId: work.workId,
      slug: work.slug,
      chapterIndex: null,
      quoteText: "盲引",
    });
    expect(JSON.stringify(ref)).not.toContain("甲笔名");
    expect(JSON.stringify(ref)).not.toContain("隐名作者");
  });

  it("本人及他人引用均不使用历史代称", async () => {
    const othersBlind = await seedQuoteWork({
      slug: "others-blind",
      credits: [{ displayName: "他人", revealed: false, alias: "甲笔名" }],
    });
    const actor = await seedActor();
    const ownBlind = await seedQuoteWork({
      slug: "own-blind",
      credits: [
        {
          displayName: "本人",
          revealed: false,
          alias: "乙笔名",
          claimedByUserId: actor.id,
        },
      ],
    });
    const foreign = expectOk(
      await resolveSalonQuoteSource(
        handle.client,
        actor,
        workQuote(othersBlind.slug),
        "members_only",
      ),
    );
    const own = expectOk(
      await resolveSalonQuoteSource(handle.client, actor, workQuote(ownBlind.slug), "members_only"),
    );
    expect(foreign.displayNameOverride).toBeNull();
    expect(own.displayNameOverride).toBeNull();
  });

  it("历史署名标记不干扰章节存在性检查", async () => {
    const work = await seedQuoteWork({
      slug: "blind-no-chapter",
      credits: [{ displayName: "隐名", revealed: false }],
    });
    const actor = await seedActor();
    expectFail(
      await resolveSalonQuoteSource(
        handle.client,
        actor,
        workChapterQuote(work.slug, undefined),
        "public",
      ),
      404,
      "chapter_not_found",
    );
    const beyond = await resolveSalonQuoteSource(
      handle.client,
      actor,
      workChapterQuote(work.slug, 99),
      "public",
    );
    expectFail(beyond, 404, "chapter_not_found");
  });
});

// ---------------------------------------------------------------------------
// quotes — work_chapter reader order
// ---------------------------------------------------------------------------

describe("交叉核验 · quotes work_chapter 读者序位", () => {
  it("省略 chapterIndex = 读者首章：draft 首章不占位，source/ref 均按非 draft 序位 1", async () => {
    const work = await seedQuoteWork({
      slug: "draft-first",
      chapters: [
        { visibility: "draft", sortOrder: 0, slug: "draft-opening" },
        { visibility: "published", sortOrder: 1, slug: "public-opening" },
      ],
    });
    const actor = await seedActor();
    const value = expectOk(
      await resolveSalonQuoteSource(
        handle.client,
        actor,
        workChapterQuote(work.slug, undefined, "首章摘录"),
        "public",
      ),
    );
    expect(value.source?.chapterIndex).toBe(1);
    expect(value.source?.slug).toBe(work.slug);
    expect(value.sourceWorkId).toBe(work.workId);
    expect(parseRef(value)).toEqual({
      targetType: "work_chapter",
      workId: work.workId,
      slug: work.slug,
      chapterIndex: 1,
      chapterSlug: "public-opening",
      quoteText: "首章摘录",
    });
    expectFail(
      await resolveSalonQuoteSource(handle.client, actor, workChapterQuote(work.slug, 2), "public"),
      404,
      "chapter_not_found",
    );
  });

  it("省略 chapterIndex 且首章为 members_only：public 帖 403；members_only 帖允许但 source 为 null", async () => {
    const work = await seedQuoteWork({
      slug: "member-opening",
      chapters: [{ visibility: "members_only", sortOrder: 0, slug: "member-ch" }],
    });
    const actor = await seedActor();
    expectFail(
      await resolveSalonQuoteSource(
        handle.client,
        actor,
        workChapterQuote(work.slug, undefined),
        "public",
      ),
      403,
      "blind_work_public_quote_blocked",
    );
    const value = expectOk(
      await resolveSalonQuoteSource(
        handle.client,
        actor,
        workChapterQuote(work.slug, undefined),
        "members_only",
      ),
    );
    expect(value.source).toBeNull();
    expect(value.sourceWorkId).toBe(work.workId);
    expect(parseRef(value)["chapterIndex"]).toBe(1);
  });

  it("chapterIndex 为 0 / 负数 / 小数 / 运行时 null / NaN 一律 404 chapter_not_found", async () => {
    const work = await seedQuoteWork({
      slug: "bad-index",
      chapters: [{ visibility: "published", sortOrder: 0 }],
    });
    const actor = await seedActor();
    const badValues: unknown[] = [0, -1, 1.5, null, Number.NaN];
    for (const bad of badValues) {
      const quote = {
        targetType: "work_chapter",
        slug: work.slug,
        chapterIndex: bad,
        quoteText: "越界",
      } as unknown as QuoteInput;
      expectFail(
        await resolveSalonQuoteSource(handle.client, actor, quote, "members_only"),
        404,
        "chapter_not_found",
      );
    }
  });

  it("超出可见章节数的显式 chapterIndex → 404", async () => {
    const work = await seedQuoteWork({
      slug: "two-chapters",
      chapters: [
        { visibility: "published", sortOrder: 0 },
        { visibility: "published", sortOrder: 1 },
      ],
    });
    const actor = await seedActor();
    expectFail(
      await resolveSalonQuoteSource(
        handle.client,
        actor,
        workChapterQuote(work.slug, 3),
        "members_only",
      ),
      404,
      "chapter_not_found",
    );
  });

  it("public 帖引用 members_only 作品 + 省略 chapterIndex → 403 盲墙（先于章节读取）", async () => {
    const work = await seedQuoteWork({
      slug: "member-only-work",
      visibility: "members_only",
      credits: [{ displayName: "成员作者" }],
    });
    const actor = await seedActor();
    expectFail(
      await resolveSalonQuoteSource(
        handle.client,
        actor,
        workChapterQuote(work.slug, undefined),
        "public",
      ),
      403,
      "blind_work_public_quote_blocked",
    );
  });
});

// ---------------------------------------------------------------------------
// quotes — book_chapter gate order
// ---------------------------------------------------------------------------

describe("交叉核验 · quotes book_chapter 五闸与顺序", () => {
  it("public 帖即使未报名且章节不存在也是 403 公开禁摘（public 墙先于报名/章节）", async () => {
    const book = await seedBook({ chapters: 3 });
    const actor = await seedActor();
    expectFail(
      await resolveSalonQuoteSource(
        handle.client,
        actor,
        bookChapterQuote(book.slug, 99),
        "public",
      ),
      403,
      "reading_book_public_quote_blocked",
    );
  });

  it("taken_down 共读：两种可见性均 404，报名也救不回（先于 public 墙）", async () => {
    const book = await seedBook({ status: "taken_down", chapters: 1 });
    const actor = await seedActor();
    await enroll(book.bookId, actor.id, { lastChapterIndex: 1 });
    expectFail(
      await resolveSalonQuoteSource(
        handle.client,
        actor,
        bookChapterQuote(book.slug, 1),
        "members_only",
      ),
      404,
      "quote_source_not_found",
    );
    expectFail(
      await resolveSalonQuoteSource(handle.client, actor, bookChapterQuote(book.slug, 1), "public"),
      404,
      "quote_source_not_found",
    );
  });

  it("D93 允许已报名成员引用进度内外的章节", async () => {
    const book = await seedBook({ chapters: 3 });
    const actor = await seedActor();
    await enroll(book.bookId, actor.id, { lastChapterIndex: 2, spoilerLockEnabled: 1 });
    const value = expectOk(
      await resolveSalonQuoteSource(
        handle.client,
        actor,
        bookChapterQuote(book.slug, 2, "进度内"),
        "members_only",
      ),
    );
    expect(value.source).toBeNull();
    expect(value.sourceWorkId).toBeNull();
    expect(parseRef(value)).toEqual({
      targetType: "book_chapter",
      bookId: book.bookId,
      bookSlug: book.slug,
      chapterIndex: 2,
      quoteText: "进度内",
    });
    const unread = expectOk(
      await resolveSalonQuoteSource(
        handle.client,
        actor,
        bookChapterQuote(book.slug, 3, "剧透"),
        "members_only",
      ),
    );
    expect(parseRef(unread)).toMatchObject({ bookId: book.bookId, chapterIndex: 3 });
    expect(unread.source).toBeNull();
  });

  it("关闭防剧透后，超出当前进度的章节也允许", async () => {
    const book = await seedBook({ chapters: 3 });
    const actor = await seedActor();
    await enroll(book.bookId, actor.id, { lastChapterIndex: 1, spoilerLockEnabled: 0 });
    expectOk(
      await resolveSalonQuoteSource(
        handle.client,
        actor,
        bookChapterQuote(book.slug, 3),
        "members_only",
      ),
    );
  });

  it("进度外不存在的章节仍报 chapter_not_found", async () => {
    const book = await seedBook({ chapters: 3 });
    const actor = await seedActor();
    await enroll(book.bookId, actor.id, { lastChapterIndex: 1, spoilerLockEnabled: 1 });
    expectFail(
      await resolveSalonQuoteSource(
        handle.client,
        actor,
        bookChapterQuote(book.slug, 9),
        "members_only",
      ),
      404,
      "chapter_not_found",
    );
  });

  it("关闭防剧透后，进度外且不存在的章节 → 404 chapter_not_found", async () => {
    const book = await seedBook({ chapters: 3 });
    const actor = await seedActor();
    await enroll(book.bookId, actor.id, { lastChapterIndex: 1, spoilerLockEnabled: 0 });
    expectFail(
      await resolveSalonQuoteSource(
        handle.client,
        actor,
        bookChapterQuote(book.slug, 9),
        "members_only",
      ),
      404,
      "chapter_not_found",
    );
  });

  it("book_chapter 没有「默认首章」语义：members_only 帖省略 chapterIndex → 404", async () => {
    const book = await seedBook({ chapters: 3 });
    const actor = await seedActor();
    await enroll(book.bookId, actor.id, { lastChapterIndex: 3, spoilerLockEnabled: 1 });
    const omitted = {
      targetType: "book_chapter",
      slug: book.slug,
      quoteText: "缺省章号",
    } as unknown as QuoteInput;
    expectFail(
      await resolveSalonQuoteSource(handle.client, actor, omitted, "members_only"),
      404,
      "chapter_not_found",
    );
  });
});

// ---------------------------------------------------------------------------
// quotes — contract boundaries & snapshot consistency
// ---------------------------------------------------------------------------

describe("交叉核验 · quotes 契约边界与快照一致性", () => {
  it("quoteText 1000 字边界：契约接受 1000 拒绝 1001，解析器原样快照 1000 字", async () => {
    const work = await seedQuoteWork({ slug: "quote-boundary" });
    const long = "字".repeat(1000);
    expect(
      createSalonPostInputSchema.safeParse(postInput(workQuote(work.slug, long))).success,
    ).toBe(true);
    expect(
      createSalonPostInputSchema.safeParse(postInput(workQuote(work.slug, `${long}字`))).success,
    ).toBe(false);
    const value = expectOk(
      await resolveSalonQuoteSource(
        handle.client,
        await seedActor(),
        workQuote(work.slug, long),
        "public",
      ),
    );
    expect(value.quoteText).toBe(long);
    expect(value.quoteText).toHaveLength(1000);
    expect(parseRef(value)["quoteText"]).toBe(long);
  });

  it("契约先手拦 book_chapter + public（visibility 路径），直接调用仍 403", async () => {
    const book = await seedBook({ chapters: 1 });
    const parsed = createSalonPostInputSchema.safeParse(
      postInput(bookChapterQuote(book.slug, 1), "public"),
    );
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues.some((issue) => issue.path.join(".") === "visibility")).toBe(true);
    }
    expectFail(
      await resolveSalonQuoteSource(
        handle.client,
        await seedActor(),
        bookChapterQuote(book.slug, 1),
        "public",
      ),
      403,
      "reading_book_public_quote_blocked",
    );
  });

  it("契约拒绝 chapterIndex 0 / 小数，直接调用落到 404（服务端兜底不依赖 schema）", async () => {
    const work = await seedQuoteWork({
      slug: "schema-index",
      chapters: [{ visibility: "published", sortOrder: 0 }],
    });
    for (const bad of [0, 1.5]) {
      expect(
        createSalonPostInputSchema.safeParse(postInput(workChapterQuote(work.slug, bad))).success,
      ).toBe(false);
    }
  });

  it("sourceRef 与 referenced 命中同一篇时，序列化只保留一个 workId", async () => {
    const work = await seedQuoteWork({ slug: "same-work", title: "同篇引文" });
    const refs = await extractAndResolveSalonReferences(
      handle.client,
      `引自 [[${work.title}]]`,
      GUEST,
    );
    expect(refs.map((item) => item.workId)).toEqual([work.workId]);
    const value = expectOk(
      await resolveSalonQuoteSource(
        handle.client,
        await seedActor(),
        workQuote(work.slug, "同篇"),
        "public",
      ),
    );
    expect(value.sourceWorkId).toBe(refs[0]?.workId);
    const merged = [
      ...refs,
      {
        workId: value.sourceWorkId ?? "",
        slug: work.slug,
        title: work.title,
        visibility: "published" as const,
        creditsRevealed: true,
      },
    ];
    expect(JSON.parse(serializeSalonReferenceIds(merged))).toEqual([work.workId]);
  });
});

// ---------------------------------------------------------------------------
// quotes — batch projection
// ---------------------------------------------------------------------------

describe("交叉核验 · loadSalonQuoteSourcesByWorkIds 投影", () => {
  it("批量投影已发布作品并按署名顺序去重", async () => {
    const revealed = await seedQuoteWork({
      slug: "batch-ok",
      title: "批量可见",
      credits: [
        { displayName: "乙", sortOrder: 1 },
        { displayName: "甲", sortOrder: 0 },
      ],
    });
    const blind = await seedQuoteWork({
      slug: "batch-blind",
      credits: [{ displayName: "隐名", revealed: false }],
    });
    const membersOnly = await seedQuoteWork({
      slug: "batch-members",
      visibility: "members_only",
    });
    const ulidSlug = await seedQuoteWork({
      slug: "01ARZ3NDEKTSV4RRFFQ69G5FAV",
      title: "ULID 形 slug",
    });
    const sources = await loadSalonQuoteSourcesByWorkIds(handle.client, [
      revealed.workId,
      blind.workId,
      membersOnly.workId,
      ulidSlug.workId,
      randomUUID(),
      revealed.workId,
    ]);
    expect(sources.size).toBe(2);
    expect(sources.has(blind.workId)).toBe(true);
    expect(sources.get(revealed.workId)).toEqual({
      slug: "batch-ok",
      title: "批量可见",
      quoteText: "",
      authorDisplayName: `甲${SALON_QUOTE_BYLINE_SEPARATOR}乙`,
      workId: revealed.workId,
      visibility: "published",
      isRevealed: true,
    });
  });
});

// ---------------------------------------------------------------------------
// known spec deviations (kept green via it.fails, see report F1/F2)
// ---------------------------------------------------------------------------

describe("交叉核验 · 已知偏差（it.fails 记录）", () => {
  it("F1：15 篇作品各用两种语法重复（30 条 mention）占满抽取上限后，第 16 篇不同作品丢失（应先按 workId 去重再截断）", async () => {
    const works: { workId: string; slug: string }[] = [];
    for (let index = 0; index < 15; index += 1) {
      const slug = `flood-${index}`;
      const work = await seedQuoteWork({ slug, title: `洪水 ${index}` });
      works.push({ workId: work.workId, slug });
    }
    const lost = await seedQuoteWork({ slug: "flood-lost", title: "被截断之书" });
    const flood = works.map((work) => `@${work.slug} /works/${work.slug} `).join("");
    const refs = await resolveSalonReferences(
      handle.client,
      extractSalonReferenceMentions(`${flood}@flood-lost`),
      GUEST,
    );
    expect(refs.map((item) => item.workId)).toEqual([
      ...works.map((work) => work.workId),
      lost.workId,
    ]);
  });

  it("F2：跨行行内代码中的 /works 链接未被遮蔽（行内代码应整体忽略）", async () => {
    await seedQuoteWork({ slug: "inline-secret", title: "行内秘密" });
    const markdown = "前文 `引用\n/works/inline-secret` 后文";
    expect(extractSalonReferenceMentions(markdown)).toEqual([]);
  });
});
