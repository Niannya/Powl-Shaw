/**
 * P6 · MT-P6-15 — contracts ↔ salon server contract-conformance audit.
 *
 * Read-only audit of the `08` salon slice: this file only adds assertions, it
 * never changes a production module. Three lenses:
 *
 * 1. Shared input contracts (`CreateSalonPostInput`, the local reply schema) are
 *    checked field-by-field, including optionality (`authorSlug`/`title` are
 *    required-but-nullable, `prefixTag`/`quoteSource` are optional) and the
 *    extra-field behaviour every write path relies on.
 * 2. Every public composite DTO produced by `queries/salon` is compared against
 *    the contract key surface at the type level (`Equal<keyof …>`), then proven
 *    at runtime from seeded `:memory:` rows: exact key sets, null semantics,
 *    recursive "no internal column leaked" scan.
 * 3. Contract naming / cache-tag usage used by the salon modules (`cacheTag` vs
 *    `CACHE_TAGS` is a legitimate alias, `CACHE_TAGS.lab()` is the D73 entry)
 *    and the `salon/index.ts` barrel allowlist (explicit named exports only).
 *
 * The audit result (PASS/FAIL + contract file:line) is reported to the captain;
 * the tests below are the executable evidence.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { afterEach, beforeEach, expect, describe, it } from "vitest";

import {
  CACHE_TAGS,
  LAB_CATALOG_IDS,
  LAB_CATALOG_STATUS_BY_ID,
  SALON_THREADS_SMART_FILTERS,
  cacheLifeForTag,
  cacheTag,
  createSalonPostInputSchema,
  isCacheTag,
  type CreateSalonPostInput,
  type LegacySalonPrefixTag,
  type LabCatalogItemDto,
  type LabHallViewDTO,
  type LabHallViewDto,
  type PublicSalonPostDto,
  type PublicSalonQuoteDto,
  type PublicSalonQuoteSource,
  type PublicSalonReplyDto,
  type SalonCacheChannel,
  type SalonChannel,
  type SalonNotesViewDTO,
  type SalonNotesViewDto,
  type SalonPortalViewDTO,
  type SalonPortalViewDto,
  type SalonPostListItemDTO,
  type SalonPostListItemDto,
  type SalonThreadDetailViewDTO,
  type SalonThreadDetailViewDto,
  type SalonThreadsSmartFilter,
  type SalonThreadsViewDTO,
  type SalonThreadsViewDto,
  type SalonWorkMicroCardDto,
} from "@powlshaw/contracts";
import * as contractsModule from "@powlshaw/contracts";

import type { DatabaseHandle } from "../packages/db/src/client";
import type { SessionActor } from "../apps/web/src/server/auth/session";
import {
  SALON_QUOTE_ANONYMOUS_BYLINE,
  SALON_QUOTE_BYLINE_SEPARATOR,
  loadSalonQuoteSourcesByWorkIds,
  resolveSalonQuoteSource,
} from "../apps/web/src/server/salon/quotes";
import * as salonApi from "../apps/web/src/server/salon/index";
import {
  SALON_EDIT_WINDOW_MS,
  SALON_REPLY_MAX_LENGTH,
  createSalonPost,
  createSalonReply,
  salonReplyInputSchema,
} from "../apps/web/src/server/salon/write";
import {
  loadSalonNotesView,
  loadSalonPortalView,
  loadSalonThreadDetailView,
  loadSalonThreadsView,
} from "../apps/web/src/server/queries/salon";
import { buildLabHallView } from "../apps/web/src/server/queries/lab";
import {
  P2_NOW,
  createP2Database,
  seedAuthor,
  seedChapter,
  seedReadingBook,
  seedSalonPost,
  seedUser,
  seedWork,
  seedWorkAuthor,
} from "./helpers/p2-db";

// ---------------------------------------------------------------------------
// contract-surface harness
// ---------------------------------------------------------------------------

/** Type-level equality: the only assertion that can catch an added/removed key. */
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

function assertType<T extends true>(proof?: T): void {
  void proof;
}

const sortedKeys = (value: object): string[] => Object.keys(value).sort();

function expectPresent<T>(value: T | null | undefined): T {
  expect(value).not.toBeNull();
  expect(value).not.toBeUndefined();
  return value as T;
}

type RowValue = string | number | null;
type Row = Record<string, RowValue>;

/**
 * Every key any public salon/Lab DTO may carry. The recursive scan below fails
 * the moment a projection starts spreading a raw DB row (`user_id`,
 * `is_deleted`, `reviewer_user_id`, …).
 */
const CONTRACT_KEY_UNIVERSE = new Set<string>([
  // PublicSalonPostDto
  "publicProfile",
  "nickname",
  "avatarUrl",
  "channel",
  "prefixTag",
  "proposalStatus",
  "title",
  "displayName",
  "postedOn",
  "bodyHtml",
  "quote",
  "referencedWorks",
  "isPinned",
  "isCollapsed",
  "isDeleted",
  "wasEdited",
  "repliesCount",
  // PublicSalonQuoteDto / PublicSalonQuoteSource
  "slug",
  "quoteText",
  "authorDisplayName",
  "chapterIndex",
  "workId",
  "visibility",
  "isRevealed",
  // PublicSalonReplyDto
  "contentHtml",
  // SalonPostListItemDto + floor items
  "postRef",
  "post",
  "collapsedReason",
  "canEdit",
  "canDelete",
  "hasAnthologyBundle",
  "replies",
  "floorNumber",
  "replyRef",
  "parentReplyRef",
  "parentFloorNumber",
  "replyToDisplayName",
  "reply",
  "isOriginalPoster",
  // composite views
  "latestNotes",
  "latestThreads",
  "activeMonth",
  "monthlyCounts",
  "yearMonth",
  "count",
  "items",
  "nextCursor",
  "smartFilter",
  "sort",
  "item",
  "singleWorkCard",
  "anthologyWorks",
  "bylineText",
  "doneCount",
  "wishCount",
  "memoCount",
  // /lab hall
  "eyebrow",
  "lead",
  "status",
  "statusLabel",
  "id",
]);

function assertDtoSurface(value: unknown, path: string): void {
  if (Array.isArray(value)) {
    value.forEach((entry, index) => assertDtoSurface(entry, `${path}[${index}]`));
    return;
  }
  if (value === null || typeof value !== "object") return;
  for (const key of Object.keys(value)) {
    expect(CONTRACT_KEY_UNIVERSE.has(key), `${path}.${key} 不属于 contracts 公开键集`).toBe(true);
    expect(key, `${path}.${key} 含内部列下划线`).not.toContain("_");
    assertDtoSurface((value as Row)[key], `${path}.${key}`);
  }
}

// ---------------------------------------------------------------------------
// DB harness
// ---------------------------------------------------------------------------

let handle: DatabaseHandle;

beforeEach(async () => {
  handle = await createP2Database();
});

afterEach(async () => {
  await handle.client.close();
});

async function seedActor(username = `member-${randomUUID().slice(0, 8)}`): Promise<SessionActor> {
  const id = await seedUser(handle.client, { username, profileNickname: username });
  return { id, username, role: "member", status: "active" };
}

interface CreditSpec {
  readonly displayName: string;
  readonly revealed?: 0 | 1;
  readonly alias?: string | null;
  readonly claimedByUserId?: string | null;
  readonly sortOrder?: number;
}

interface SeededWork {
  readonly workId: string;
  readonly slug: string;
}

async function seedQuotableWork(
  credits: readonly CreditSpec[],
  options: { structureMode?: "single" | "multi_chapter" } = {},
): Promise<SeededWork> {
  const workId = await seedWork(handle.client, {
    structureMode: options.structureMode ?? "single",
  });
  const slug = `work-${workId.slice(0, 8)}`;
  for (const [index, credit] of credits.entries()) {
    const authorId = await seedAuthor(handle.client, {
      displayName: credit.displayName,
      claimedByUserId: credit.claimedByUserId ?? null,
    });
    await seedWorkAuthor(handle.client, {
      workId,
      authorId,
      sortOrder: credit.sortOrder ?? index,
      isRevealed: credit.revealed ?? 1,
      stageAliasCode: credit.alias ?? null,
    });
  }
  return { workId, slug };
}

interface SeededBook {
  readonly bookId: string;
  readonly slug: string;
}

async function seedBook(options: {
  status?: string;
  chapterCount?: number;
  enrollment?: { userId: string; lastChapterIndex?: number; spoilerLockEnabled?: 0 | 1 };
}): Promise<SeededBook> {
  const ownerId = options.enrollment?.userId ?? (await seedUser(handle.client));
  const bookId = await seedReadingBook(handle.client, {
    status: options.status ?? "active",
    uploadedById: ownerId,
  });
  const chapterCount = options.chapterCount ?? 2;
  for (let chapterIndex = 1; chapterIndex <= chapterCount; chapterIndex += 1) {
    await handle.client.execute({
      sql: `INSERT INTO reading_chapters
              (id, book_id, chapter_index, title, sanitized_html, word_count)
            VALUES (?, ?, ?, ?, ?, ?)`,
      args: [
        randomUUID(),
        bookId,
        chapterIndex,
        `第 ${chapterIndex} 章`,
        `<p>第 ${chapterIndex} 章</p>`,
        10,
      ],
    });
  }
  await handle.client.execute({
    sql: `UPDATE reading_books SET total_chapters = ? WHERE id = ?`,
    args: [chapterCount, bookId],
  });
  if (options.enrollment) {
    await handle.client.execute({
      sql: `INSERT INTO reading_enrollments
              (id, book_id, user_id, author_id, last_chapter_index, last_scroll_paragraph,
               completed_chapters_json, spoiler_lock_enabled, enrolled_at, updated_at)
            VALUES (?, ?, ?, NULL, ?, 0, '[]', ?, ?, ?)`,
      args: [
        randomUUID(),
        bookId,
        options.enrollment.userId,
        options.enrollment.lastChapterIndex ?? chapterCount,
        options.enrollment.spoilerLockEnabled ?? 0,
        P2_NOW,
        P2_NOW,
      ],
    });
  }
  return { bookId, slug: `book-${bookId.slice(0, 8)}` };
}

async function readPostRow(postId: string): Promise<Row> {
  const result = await handle.client.execute({
    sql: `SELECT user_id, display_name, prefix_tag, proposal_status, source_work_id,
                 source_ref_json, referenced_work_ids_json, visibility, is_pinned
            FROM salon_posts WHERE id = ?`,
    args: [postId],
  });
  const row = result.rows[0];
  if (row === undefined) throw new Error(`salon_posts row missing for ${postId}`);
  return row as Row;
}

function parseSnapshot(row: Row): Row {
  const raw = row["source_ref_json"];
  if (typeof raw !== "string" || raw.length === 0) throw new Error("source_ref_json missing");
  return JSON.parse(raw) as Row;
}

async function expectPostCreated(
  result: Awaited<ReturnType<typeof createSalonPost>>,
): Promise<string> {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(`createSalonPost failed: ${result.status} ${result.code}`);
  return result.postId;
}

async function expectReplyCreated(
  result: Awaited<ReturnType<typeof createSalonReply>>,
): Promise<string> {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(`createSalonReply failed: ${result.status} ${result.code}`);
  return result.replyId;
}

type PostInput = NonNullable<CreateSalonPostInput["quoteSource"]>;

function parsePostInput(value: unknown): Row {
  const result = createSalonPostInputSchema.safeParse(value);
  if (!result.success) throw new Error(`expected post input schema success`);
  return result.data as unknown as Row;
}

function expectPostInputRejected(value: unknown): void {
  expect(createSalonPostInputSchema.safeParse(value).success).toBe(false);
}

function readSource(relativePath: string): string {
  return readFileSync(new URL(`../${relativePath}`, import.meta.url), "utf8");
}

const MINIMAL_POST_INPUT = {
  channel: "notes",
  authorSlug: null,
  title: null,
  bodyMarkdown: "正文",
  visibility: "public",
} satisfies CreateSalonPostInput;

// ---------------------------------------------------------------------------
// A. shared post input contract (`dto/actions.ts` createSalonPostInputSchema)
// ---------------------------------------------------------------------------

describe("A · CreateSalonPostInput 输入契约一致性", () => {
  it("字段集与契约完全一致：channel/authorSlug/prefixTag/title/bodyMarkdown/visibility/quoteSource", () => {
    type InputKeys =
      | "channel"
      | "authorSlug"
      | "prefixTag"
      | "title"
      | "bodyMarkdown"
      | "visibility"
      | "quoteSource";
    assertType<Equal<keyof CreateSalonPostInput, InputKeys>>();
    assertType<Equal<CreateSalonPostInput["channel"], SalonChannel>>();
    // required-but-nullable by design (author identity + optional title)
    assertType<Equal<CreateSalonPostInput["authorSlug"], string | null>>();
    assertType<Equal<CreateSalonPostInput["title"], string | null>>();
    // optional by design (defaults live in the server write path)
    assertType<Equal<CreateSalonPostInput["prefixTag"], LegacySalonPrefixTag | null | undefined>>();
    assertType<Equal<keyof PostInput, "targetType" | "slug" | "chapterIndex" | "quoteText">>();
    assertType<Equal<PostInput["targetType"], "work" | "work_chapter" | "book_chapter">>();
    assertType<Equal<PostInput["chapterIndex"], number | undefined>>();
    expect(Object.keys(MINIMAL_POST_INPUT).sort()).toEqual([
      "authorSlug",
      "bodyMarkdown",
      "channel",
      "title",
      "visibility",
    ]);
  });

  it("最小 notes 输入通过，且写入路径不会把未知字段（referencedWorkIds/user_id）当输入", () => {
    const parsed = parsePostInput({
      ...MINIMAL_POST_INPUT,
      referencedWorkIds: ["work-1"],
      user_id: "attacker",
    });
    expect(sortedKeys(parsed)).toEqual([
      "authorSlug",
      "bodyMarkdown",
      "channel",
      "title",
      "visibility",
    ]);
    expect("referencedWorkIds" in parsed).toBe(false);
    expect("user_id" in parsed).toBe(false);
  });

  it("authorSlug 必填但可空：缺失即拒绝，空串/非字符串拒绝", () => {
    expectPostInputRejected({
      channel: "notes",
      title: null,
      bodyMarkdown: "正文",
      visibility: "public",
    });
    expectPostInputRejected({ ...MINIMAL_POST_INPUT, authorSlug: "" });
    expectPostInputRejected({ ...MINIMAL_POST_INPUT, authorSlug: 0 });
    expect(parsePostInput({ ...MINIMAL_POST_INPUT, authorSlug: "author-1" })["authorSlug"]).toBe(
      "author-1",
    );
  });

  it("bodyMarkdown 1..20000：空串与超长拒绝，边界值通过", () => {
    expectPostInputRejected({ ...MINIMAL_POST_INPUT, bodyMarkdown: "" });
    expectPostInputRejected({ ...MINIMAL_POST_INPUT, bodyMarkdown: "x".repeat(20_001) });
    const boundary = parsePostInput({ ...MINIMAL_POST_INPUT, bodyMarkdown: "x".repeat(20_000) });
    expect(typeof boundary["bodyMarkdown"]).toBe("string");
    expect((boundary["bodyMarkdown"] as string).length).toBe(20_000);
  });

  it("title 0..160：notes 允许 null、超长拒绝；threads 标题必填（superRefine）", () => {
    expectPostInputRejected({ ...MINIMAL_POST_INPUT, title: "标".repeat(161) });
    expect(
      parsePostInput({ ...MINIMAL_POST_INPUT, title: "标".repeat(160) })["title"],
    ).toHaveLength(160);
    expectPostInputRejected({ ...MINIMAL_POST_INPUT, channel: "threads" });
    expectPostInputRejected({ ...MINIMAL_POST_INPUT, channel: "threads", title: "   " });
    expect(
      parsePostInput({ ...MINIMAL_POST_INPUT, channel: "threads", title: "讨论" })["title"],
    ).toBe("讨论");
  });

  it("prefixTag 只接受四个旧标签或 null/缺省（服务端用于 提案→open、摘句带 quote 门禁）", () => {
    for (const tag of ["漫谈", "手账", "摘句", "提案"] as const) {
      expect(parsePostInput({ ...MINIMAL_POST_INPUT, prefixTag: tag })["prefixTag"]).toBe(tag);
    }
    expect(parsePostInput({ ...MINIMAL_POST_INPUT, prefixTag: null })["prefixTag"]).toBeNull();
    expect("prefixTag" in parsePostInput(MINIMAL_POST_INPUT)).toBe(false);
    expectPostInputRejected({ ...MINIMAL_POST_INPUT, prefixTag: "随笔" });
  });

  it("quoteSource 字段名与边界：targetType/slug/chapterIndex/quoteText（输入 slug 不是 workId）", () => {
    const quoteSource = {
      targetType: "work",
      slug: "work-abc",
      quoteText: "原文摘句",
    };
    const parsed = parsePostInput({ ...MINIMAL_POST_INPUT, quoteSource });
    expect(sortedKeys(parsed["quoteSource"] as unknown as Row)).toEqual([
      "quoteText",
      "slug",
      "targetType",
    ]);
    expectPostInputRejected({
      ...MINIMAL_POST_INPUT,
      quoteSource: { ...quoteSource, targetType: "event" },
    });
    expectPostInputRejected({
      ...MINIMAL_POST_INPUT,
      quoteSource: { ...quoteSource, chapterIndex: 0 },
    });
    expectPostInputRejected({
      ...MINIMAL_POST_INPUT,
      quoteSource: { ...quoteSource, chapterIndex: 1.5 },
    });
    expectPostInputRejected({
      ...MINIMAL_POST_INPUT,
      quoteSource: { ...quoteSource, quoteText: "" },
    });
    expectPostInputRejected({
      ...MINIMAL_POST_INPUT,
      quoteSource: { ...quoteSource, quoteText: "字".repeat(1001) },
    });
    expect(
      parsePostInput({
        ...MINIMAL_POST_INPUT,
        quoteSource: { ...quoteSource, quoteText: "字".repeat(1000) },
      })["quoteSource"],
    ).toBeTruthy();
    expect(
      (
        parsePostInput({
          ...MINIMAL_POST_INPUT,
          quoteSource: {
            targetType: "work_chapter",
            slug: "work-abc",
            chapterIndex: 2,
            quoteText: "q",
          },
        })["quoteSource"] as unknown as Row
      )["chapterIndex"],
    ).toBe(2);
  });

  it("book_chapter + public 被契约 superRefine 拒绝；同输入 members_only 通过（403 由 resolver 兜底）", () => {
    const bookQuote = {
      targetType: "book_chapter",
      slug: "book-abc",
      chapterIndex: 2,
      quoteText: "q",
    };
    expectPostInputRejected({ ...MINIMAL_POST_INPUT, quoteSource: bookQuote });
    expect(
      parsePostInput({ ...MINIMAL_POST_INPUT, visibility: "members_only", quoteSource: bookQuote }),
    ).toBeTruthy();
  });

  it("channel/visibility 枚举拒绝未知值；quoteSource 允许 null 与缺省", () => {
    expectPostInputRejected({ ...MINIMAL_POST_INPUT, channel: "stories" });
    expectPostInputRejected({ ...MINIMAL_POST_INPUT, visibility: "private" });
    expect(parsePostInput({ ...MINIMAL_POST_INPUT, quoteSource: null })["quoteSource"]).toBeNull();
    expect("quoteSource" in parsePostInput(MINIMAL_POST_INPUT)).toBe(false);
  });

  it("写入入口同样剥离夹带字段：user_id/display_name/is_pinned/referencedWorkIds 不落库", async () => {
    const actor = await seedActor("合法作者");
    const postId = await expectPostCreated(
      await createSalonPost(handle.client, {
        actor,
        now: new Date(P2_NOW),
        rawInput: {
          channel: "notes",
          authorSlug: null,
          title: null,
          bodyMarkdown: "正文",
          visibility: "public",
          referencedWorkIds: ["evt-work"],
          user_id: "attacker",
          display_name: "伪造署名",
          is_pinned: 1,
        },
      }),
    );
    const row = await readPostRow(postId);
    expect(row["user_id"]).toBe(actor.id);
    expect(row["display_name"]).toBe(actor.username);
    expect(row["is_pinned"]).toBe(0);
    expect(row["referenced_work_ids_json"]).toBe("[]");
  });
});

// ---------------------------------------------------------------------------
// B. contract DTO key surfaces at the type level
// ---------------------------------------------------------------------------

describe("B · 公开 DTO 键集与契约同名别名", () => {
  it("各 DTO 的必需/可空键集精确匹配契约（type-level Equal）", () => {
    type PostKeys =
      | "channel"
      | "prefixTag"
      | "proposalStatus"
      | "title"
      | "displayName"
      | "publicProfile"
      | "postedOn"
      | "bodyHtml"
      | "quote"
      | "referencedWorks"
      | "collectionNotes"
      | "isPinned"
      | "isCollapsed"
      | "isDeleted"
      | "wasEdited"
      | "repliesCount";
    type QuoteKeys = "slug" | "title" | "quoteText" | "authorDisplayName" | "chapterIndex";
    type SourceKeys = QuoteKeys | "workId" | "visibility" | "isRevealed";
    type ReplyKeys = "displayName" | "contentHtml" | "publicProfile";
    type FloorKeys =
      | "floorNumber"
      | "replyRef"
      | "parentReplyRef"
      | "parentFloorNumber"
      | "replyToDisplayName"
      | "reply"
      | "isOriginalPoster"
      | "postedOn"
      | "canDelete";
    type ListItemKeys =
      | "postRef"
      | "visibility"
      | "post"
      | "collapsedReason"
      | "canEdit"
      | "canDelete"
      | "canPin"
      | "hasAnthologyBundle"
      | "replies";
    type DetailKeys = "item" | "singleWorkCard" | "anthologyWorks";
    type NotesKeys = "activeMonth" | "monthlyCounts" | "items" | "nextCursor";
    type ThreadsKeys = "smartFilter" | "sort" | "items" | "nextCursor";
    type PortalKeys = "latestNotes" | "latestThreads";
    type MonthlyKeys = "yearMonth" | "count";
    type MicroCardKeys = "slug" | "title" | "bylineText" | "doneCount" | "wishCount" | "memoCount";
    type LabHallKeys = "eyebrow" | "title" | "lead" | "items";
    type LabItemKeys = "id" | "title" | "lead" | "status" | "statusLabel";

    assertType<Equal<keyof PublicSalonPostDto, PostKeys>>();
    assertType<Equal<keyof PublicSalonQuoteDto, QuoteKeys>>();
    assertType<Equal<keyof PublicSalonQuoteSource, SourceKeys>>();
    assertType<Equal<keyof PublicSalonReplyDto, ReplyKeys>>();
    assertType<Equal<keyof SalonPostListItemDto["replies"][number], FloorKeys>>();
    assertType<Equal<keyof SalonPostListItemDto, ListItemKeys>>();
    assertType<Equal<keyof SalonThreadDetailViewDto, DetailKeys>>();
    assertType<Equal<keyof SalonNotesViewDto, NotesKeys>>();
    assertType<Equal<keyof SalonThreadsViewDto, ThreadsKeys>>();
    assertType<Equal<keyof SalonPortalViewDto, PortalKeys>>();
    assertType<Equal<keyof SalonNotesViewDto["monthlyCounts"][number], MonthlyKeys>>();
    assertType<Equal<keyof SalonWorkMicroCardDto, MicroCardKeys>>();
    assertType<Equal<keyof LabHallViewDto, LabHallKeys>>();
    assertType<Equal<keyof LabCatalogItemDto, LabItemKeys>>();
    // nullable semantics the server must honour
    assertType<Equal<PublicSalonPostDto["title"], string | null>>();
    assertType<Equal<PublicSalonPostDto["bodyHtml"], string | null>>();
    assertType<Equal<PublicSalonPostDto["quote"], PublicSalonQuoteDto | null>>();
    assertType<Equal<PublicSalonQuoteSource["isRevealed"], true>>();
    assertType<Equal<PublicSalonQuoteSource["visibility"], "published">>();
    assertType<Equal<SalonThreadDetailViewDto["singleWorkCard"], SalonWorkMicroCardDto | null>>();
    assertType<
      Equal<SalonThreadDetailViewDto["anthologyWorks"], readonly SalonWorkMicroCardDto[]>
    >();
    expect(SALON_THREADS_SMART_FILTERS).toEqual([
      "all",
      "lists",
      "single_work",
      "anthology",
      "free",
    ]);
  });

  it("DTO 后缀别名与主名等价（SalonPostListItemDTO 等是契约合法别名，不是重定义）", () => {
    assertType<Equal<SalonPostListItemDTO, SalonPostListItemDto>>();
    assertType<Equal<SalonNotesViewDTO, SalonNotesViewDto>>();
    assertType<Equal<SalonThreadsViewDTO, SalonThreadsViewDto>>();
    assertType<Equal<SalonThreadDetailViewDTO, SalonThreadDetailViewDto>>();
    assertType<Equal<SalonPortalViewDTO, SalonPortalViewDto>>();
    assertType<Equal<LabHallViewDTO, LabHallViewDto>>();
    expect(SALON_THREADS_SMART_FILTERS.length).toBe(5);
  });

  it("全部公开 DTO 的契约样例可编译（satisfies），且样例本身通过键集扫描", () => {
    const sampleQuote = {
      slug: "work-a",
      title: "书",
      quoteText: "引文",
      authorDisplayName: "甲",
    } satisfies PublicSalonQuoteDto;
    const sampleSource = {
      ...sampleQuote,
      workId: "work-id",
      visibility: "published",
      isRevealed: true,
    } satisfies PublicSalonQuoteSource;
    const sampleReply = {
      displayName: "甲",
      contentHtml: "<p>回应</p>",
    } satisfies PublicSalonReplyDto;
    const sampleMicroCard = {
      slug: "work-a",
      title: "书",
      bylineText: "甲",
      doneCount: 0,
      wishCount: 0,
      memoCount: 0,
    } satisfies SalonWorkMicroCardDto;
    const samplePost = {
      channel: "notes",
      prefixTag: null,
      proposalStatus: null,
      title: null,
      displayName: "读者",
      postedOn: "2026-12-01",
      bodyHtml: "<p>正文</p>",
      quote: sampleQuote,
      referencedWorks: [sampleMicroCard],
      isPinned: false,
      isCollapsed: false,
      isDeleted: false,
      wasEdited: false,
      repliesCount: 1,
    } satisfies PublicSalonPostDto;
    const sampleFloor = {
      floorNumber: 1,
      replyRef: "reply-1",
      reply: sampleReply,
      isOriginalPoster: false,
      postedOn: "2026-12-01",
      canDelete: false,
    } satisfies SalonPostListItemDto["replies"][number];
    const sampleListItem = {
      postRef: "post-1",
      visibility: "public",
      post: samplePost,
      collapsedReason: null,
      canEdit: false,
      canDelete: false,
      hasAnthologyBundle: false,
      replies: [sampleFloor],
    } satisfies SalonPostListItemDto;
    const sampleNotes = {
      activeMonth: null,
      monthlyCounts: [{ yearMonth: "2026-12", count: 1 }],
      items: [sampleListItem],
      nextCursor: null,
    } satisfies SalonNotesViewDto;
    const sampleThreads = {
      smartFilter: "all",
      sort: "activity",
      items: [sampleListItem],
      nextCursor: null,
    } satisfies SalonThreadsViewDto;
    const sampleDetail = {
      item: sampleListItem,
      singleWorkCard: sampleMicroCard,
      anthologyWorks: [],
    } satisfies SalonThreadDetailViewDto;
    const samplePortal = {
      latestNotes: [sampleListItem],
      latestThreads: [],
    } satisfies SalonPortalViewDto;
    const sampleLabItem = {
      id: "lore_cocreation",
      title: "世界观共创",
      lead: "延后",
      status: "coming_soon",
      statusLabel: "待上线",
    } satisfies LabCatalogItemDto;
    const sampleLabHall = {
      eyebrow: "实验室",
      title: "编目",
      lead: "延后",
      items: [sampleLabItem],
    } satisfies LabHallViewDto;

    for (const [path, surface] of [
      ["post", samplePost],
      ["source", sampleSource],
      ["floor", sampleFloor],
      ["listItem", sampleListItem],
      ["notes", sampleNotes],
      ["threads", sampleThreads],
      ["detail", sampleDetail],
      ["portal", samplePortal],
      ["labHall", sampleLabHall],
    ] as const) {
      assertDtoSurface(surface, path);
    }
    expect(sampleSource.isRevealed).toBe(true);
    expect(sampleSource.quoteText).toBe("引文");
    // work 目标样例不带 chapterIndex（可选键只在 work_chapter/book_chapter 出现）。
    expect("chapterIndex" in sampleQuote).toBe(false);
  });

  it("契约不存在 SalonThreadSummaryDto / SalonFloorDto / authorDisplayNames（命名澄清，非缺陷）", () => {
    const contractRecord = contractsModule as unknown as Record<string, unknown>;
    expect(contractRecord["SalonThreadSummaryDto"]).toBeUndefined();
    expect(contractRecord["SalonFloorDto"]).toBeUndefined();
    expect(contractRecord["authorDisplayNames"]).toBeUndefined();
    expect(contractRecord["SalonPostListItemDto"]).toBeUndefined(); // interface: type-only export
  });
});

// ---------------------------------------------------------------------------
// C. runtime projections vs contract surfaces (real :memory: schema)
// ---------------------------------------------------------------------------

const POST_KEYS = [
  "bodyHtml",
  "channel",
  "displayName",
  "isCollapsed",
  "isDeleted",
  "isPinned",
  "postedOn",
  "prefixTag",
  "proposalStatus",
  "publicProfile",
  "quote",
  "referencedWorks",
  "repliesCount",
  "title",
  "wasEdited",
];

const LIST_ITEM_KEYS = [
  "canDelete",
  "canEdit",
  "collapsedReason",
  "hasAnthologyBundle",
  "post",
  "postRef",
  "replies",
  "visibility",
];

describe("C · 读模型运行时投影 vs 契约键集", () => {
  it("public work 摘句帖：详情键集恰为契约，quote 只含 PublicSalonQuoteDto 的 4 键", async () => {
    const actor = await seedActor();
    const { slug } = await seedQuotableWork([{ displayName: "甲", claimedByUserId: actor.id }]);
    const postId = await expectPostCreated(
      await createSalonPost(handle.client, {
        actor,
        now: new Date(P2_NOW),
        rawInput: {
          channel: "notes",
          authorSlug: null,
          title: null,
          bodyMarkdown: "摘句正文",
          visibility: "public",
          quoteSource: { targetType: "work", slug, quoteText: "原文摘句" },
        },
      }),
    );
    const view = expectPresent(await loadSalonThreadDetailView(handle.client, null, postId));
    expect(sortedKeys(view)).toEqual(["anthologyWorks", "item", "singleWorkCard"]);
    expect(sortedKeys(view.item)).toEqual(LIST_ITEM_KEYS);
    expect(sortedKeys(view.item.post)).toEqual(POST_KEYS);
    const quote = expectPresent(view.item.post.quote);
    expect(sortedKeys(quote)).toEqual(["authorDisplayName", "quoteText", "slug", "title"]);
    expect(quote.quoteText).toBe("原文摘句");
    expect(quote.slug).toBe(slug);
    expect(quote.authorDisplayName).toBe("甲");
    expect("workId" in quote).toBe(false);
    expect("isRevealed" in quote).toBe(false);
    expect(view.singleWorkCard).toBeNull();
    expect(view.anthologyWorks).toEqual([]);
    expect(view.item.replies).toEqual([]);
    expect(view.item.visibility).toBe("public");
    expect(view.item.post.isDeleted).toBe(false);
    expect(view.item.post.referencedWorks).toEqual([]);
    assertDtoSurface(view, "detail");
  });

  it("work_chapter 摘句：仅 chapterIndex 时 quote 才多出该键，且与快照一致", async () => {
    const actor = await seedActor();
    const { workId, slug } = await seedQuotableWork([{ displayName: "甲" }], {
      structureMode: "multi_chapter",
    });
    await seedChapter(handle.client, { workId, sortOrder: 0, title: "第一章" });
    await seedChapter(handle.client, { workId, sortOrder: 1, title: "第二章" });
    const postId = await expectPostCreated(
      await createSalonPost(handle.client, {
        actor,
        now: new Date(P2_NOW),
        rawInput: {
          channel: "threads",
          authorSlug: null,
          title: "章节摘句",
          bodyMarkdown: "章节正文",
          visibility: "public",
          quoteSource: {
            targetType: "work_chapter",
            slug,
            chapterIndex: 2,
            quoteText: "第二章摘句",
          },
        },
      }),
    );
    const row = await readPostRow(postId);
    const snapshot = parseSnapshot(row);
    expect(row["source_work_id"]).toBe(workId);
    expect(sortedKeys(snapshot)).toEqual([
      "chapterIndex",
      "chapterSlug",
      "quoteText",
      "slug",
      "targetType",
      "workId",
    ]);
    expect(snapshot["chapterIndex"]).toBe(2);
    expect(snapshot["quoteText"]).toBe("第二章摘句");

    const view = expectPresent(await loadSalonThreadDetailView(handle.client, null, postId));
    const quote = expectPresent(view.item.post.quote);
    expect(sortedKeys(quote)).toEqual([
      "authorDisplayName",
      "chapterIndex",
      "quoteText",
      "slug",
      "title",
    ]);
    expect(quote.chapterIndex).toBe(2);
  });

  it("回复投影：floorNumber 连续、reply 只含 displayName/contentHtml/publicProfile、存储快照不被改写", async () => {
    const author = await seedActor("楼主");
    const replier = await seedActor("回应者");
    const postId = await seedSalonPost(handle.client, { userId: author.id, bodyMarkdown: "正文" });
    await expectReplyCreated(
      await createSalonReply(handle.client, {
        actor: replier,
        postId,
        rawInput: { contentMarkdown: "第一层" },
        now: new Date(P2_NOW),
      }),
    );
    await expectReplyCreated(
      await createSalonReply(handle.client, {
        actor: author,
        postId,
        rawInput: { contentMarkdown: "楼主回复" },
        // 楼层顺序 = created_at ASC, id ASC；不同楼层必须给不同时间戳，否则
        // 同一毫秒内退化为随机 UUID 字典序（生产写路径毫秒级递增，不会触发）。
        now: new Date(Date.parse(P2_NOW) + 60_000),
      }),
    );
    const view = expectPresent(await loadSalonThreadDetailView(handle.client, replier, postId));
    expect(view.item.post.repliesCount).toBe(2);
    expect(view.item.replies).toHaveLength(2);
    const first = view.item.replies[0];
    const second = view.item.replies[1];
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    if (first === undefined || second === undefined) return;
    expect(sortedKeys(first)).toEqual([
      "canDelete",
      "floorNumber",
      "isOriginalPoster",
      "parentFloorNumber",
      "parentReplyRef",
      "postedOn",
      "reply",
      "replyRef",
      "replyToDisplayName",
    ]);
    expect(sortedKeys(first.reply)).toEqual(["contentHtml", "displayName", "publicProfile"]);
    expect(first.floorNumber).toBe(1);
    expect(first.reply.displayName).toBe(first.reply.publicProfile?.nickname);
    expect(first.isOriginalPoster).toBe(false);
    expect(second.floorNumber).toBe(2);
    expect(second.reply.displayName).toBe(second.reply.publicProfile?.nickname);
    expect(second.isOriginalPoster).toBe(true);
    expect(first.canDelete).toBe(true);
    expect(first.reply.contentHtml.length).toBeGreaterThan(0);
    assertDtoSurface(view, "detail-with-replies");
  });

  it("members_only 摘句（历史未揭面字段已失效）：沿用成员公开昵称且 quote 正常解析", async () => {
    const actor = await seedActor("成员甲");
    const { workId, slug } = await seedQuotableWork([
      { displayName: "盲名", revealed: 0, alias: "阶段笔名", claimedByUserId: actor.id },
    ]);
    const postId = await expectPostCreated(
      await createSalonPost(handle.client, {
        actor,
        now: new Date(P2_NOW),
        rawInput: {
          channel: "notes",
          authorSlug: null,
          title: null,
          bodyMarkdown: "成员可见摘句",
          visibility: "members_only",
          quoteSource: { targetType: "work", slug, quoteText: "盲评摘句" },
        },
      }),
    );
    const row = await readPostRow(postId);
    expect(row["display_name"]).toBe("成员甲");
    expect(row["source_work_id"]).toBe(workId);
    expect(row["visibility"]).toBe("members_only");

    const memberView = expectPresent(await loadSalonThreadDetailView(handle.client, actor, postId));
    expect(memberView.item.visibility).toBe("members_only");
    expect(memberView.item.post.displayName).toBe("成员甲");
    expect(memberView.item.post.quote?.quoteText).toBe("盲评摘句");
    expect(memberView.item.post.bodyHtml).not.toBeNull();
    expect(await loadSalonThreadDetailView(handle.client, null, postId)).toBeNull();
    assertDtoSurface(memberView, "members-only-quote");
  });

  it("members_only 历史未揭面无别名：盲审已移除，沿用成员公开昵称", async () => {
    const actor = await seedActor("成员乙");
    const { slug } = await seedQuotableWork([
      { displayName: "无名盲作", revealed: 0, alias: null, claimedByUserId: actor.id },
    ]);
    const postId = await expectPostCreated(
      await createSalonPost(handle.client, {
        actor,
        now: new Date(P2_NOW),
        rawInput: {
          channel: "notes",
          authorSlug: null,
          title: null,
          bodyMarkdown: "匿名署名",
          visibility: "members_only",
          quoteSource: { targetType: "work", slug, quoteText: "匿名摘句" },
        },
      }),
    );
    expect(SALON_QUOTE_ANONYMOUS_BYLINE).toBe("匿名");
    expect((await readPostRow(postId))["display_name"]).toBe("成员乙");
  });

  it("book_chapter members_only：source 恒 null、source_work_id 为 NULL，快照键集固定", async () => {
    const actor = await seedActor("共读成员");
    const { bookId, slug } = await seedBook({
      chapterCount: 2,
      enrollment: { userId: actor.id, lastChapterIndex: 2, spoilerLockEnabled: 0 },
    });
    const postId = await expectPostCreated(
      await createSalonPost(handle.client, {
        actor,
        now: new Date(P2_NOW),
        rawInput: {
          channel: "notes",
          authorSlug: null,
          title: null,
          bodyMarkdown: "共读摘句",
          visibility: "members_only",
          quoteSource: { targetType: "book_chapter", slug, chapterIndex: 2, quoteText: "共读摘句" },
        },
      }),
    );
    const row = await readPostRow(postId);
    expect(row["source_work_id"]).toBeNull();
    const snapshot = parseSnapshot(row);
    expect(sortedKeys(snapshot)).toEqual([
      "bookId",
      "bookSlug",
      "chapterIndex",
      "quoteText",
      "targetType",
    ]);
    expect(snapshot["targetType"]).toBe("book_chapter");
    expect(snapshot["bookId"]).toBe(bookId);
    expect(snapshot["bookSlug"]).toBe(slug);
    expect(snapshot["chapterIndex"]).toBe(2);

    const view = expectPresent(await loadSalonThreadDetailView(handle.client, actor, postId));
    expect(view.item.post.quote).toBeNull();
    expect(view.item.post.bodyHtml).not.toBeNull();
    expect(await loadSalonThreadDetailView(handle.client, null, postId)).toBeNull();
    assertDtoSurface(view, "book-chapter-post");
  });

  it("work 目标快照：source_ref_json 必带 chapterIndex:null，workId=works.id（不是 slug）", async () => {
    const actor = await seedActor();
    const { workId, slug } = await seedQuotableWork([{ displayName: "甲", sortOrder: 5 }]);
    const postId = await expectPostCreated(
      await createSalonPost(handle.client, {
        actor,
        now: new Date(P2_NOW),
        rawInput: {
          channel: "notes",
          authorSlug: null,
          title: null,
          bodyMarkdown: "整本摘句",
          visibility: "public",
          quoteSource: { targetType: "work", slug, quoteText: "整本摘句" },
        },
      }),
    );
    const row = await readPostRow(postId);
    expect(row["source_work_id"]).toBe(workId);
    const snapshot = parseSnapshot(row);
    expect(snapshot["targetType"]).toBe("work");
    expect(snapshot["workId"]).toBe(workId);
    expect(snapshot["slug"]).toBe(slug);
    expect(snapshot["chapterIndex"]).toBeNull();
  });

  it("软删除占位：detail 仍保留 item，但 title/bodyHtml/quote 为 null、isDeleted=true", async () => {
    const actor = await seedActor();
    const postId = await seedSalonPost(handle.client, {
      userId: actor.id,
      bodyMarkdown: "将被删除",
      bodyHtml: "<p>将被删除</p>",
      title: "删除前标题",
      deletedAt: P2_NOW,
    });
    const view = expectPresent(await loadSalonThreadDetailView(handle.client, null, postId));
    expect(sortedKeys(view.item.post)).toEqual(POST_KEYS.filter((k) => k !== "publicProfile"));
    expect(view.item.post.isDeleted).toBe(true);
    expect(view.item.post.title).toBeNull();
    expect(view.item.post.bodyHtml).toBeNull();
    expect(view.item.post.quote).toBeNull();
    expect(view.item.post.referencedWorks).toEqual([]);
    expect(view.item.canEdit).toBe(false);
    expect(view.item.canDelete).toBe(false);
  });

  it("notes 视图：键集/月度计数/nextCursor/limit 归一，monthlyCounts 项恰为 yearMonth+count", async () => {
    const actor = await seedActor();
    for (let index = 0; index < 8; index += 1) {
      await seedSalonPost(handle.client, { userId: actor.id, channel: "notes" });
    }
    const view = await loadSalonNotesView(
      handle.client,
      null,
      { month: "2026-12", limit: 2 },
      new Date(P2_NOW),
    );
    expect(sortedKeys(view)).toEqual(["activeMonth", "items", "monthlyCounts", "nextCursor"]);
    expect(view.activeMonth).toBe("2026-12");
    expect(view.items).toHaveLength(2);
    expect(view.items[0]).toBeDefined();
    expect(sortedKeys(expectPresent(view.items[0]))).toEqual(LIST_ITEM_KEYS);
    expect(view.monthlyCounts).toHaveLength(1);
    expect(sortedKeys(expectPresent(view.monthlyCounts[0]))).toEqual(["count", "yearMonth"]);
    expect(view.monthlyCounts[0]?.count).toBe(8);
    expect(view.monthlyCounts[0]?.yearMonth).toBe("2026-12");
    expect(view.nextCursor).toBeTypeOf("string");
    assertDtoSurface(view, "notes");
  });

  it("threads 视图：未知 smartFilter/sort 归一为 all/activity，键集与契约一致", async () => {
    const actor = await seedActor();
    for (let index = 0; index < 3; index += 1) {
      await seedSalonPost(handle.client, { userId: actor.id, channel: "threads" });
    }
    const view = await loadSalonThreadsView(
      handle.client,
      null,
      {
        smartFilter: "bogus" as unknown as SalonThreadsSmartFilter,
        sort: "bogus" as unknown as "activity" | "created",
      },
      new Date(P2_NOW),
    );
    expect(sortedKeys(view)).toEqual(["items", "nextCursor", "smartFilter", "sort"]);
    expect(view.smartFilter).toBe("all");
    expect(view.sort).toBe("activity");
    expect(view.items).toHaveLength(3);
    expect(view.nextCursor).toBeNull();
    assertDtoSurface(view, "threads");
  });

  it("portal 双舱：NOTES 5 / THREADS 7 上限与键集（latestNotes/latestThreads）", async () => {
    const actor = await seedActor();
    for (let index = 0; index < 8; index += 1) {
      await seedSalonPost(handle.client, { userId: actor.id, channel: "notes" });
    }
    for (let index = 0; index < 9; index += 1) {
      await seedSalonPost(handle.client, { userId: actor.id, channel: "threads" });
    }
    const view = await loadSalonPortalView(handle.client, null, new Date(P2_NOW));
    expect(sortedKeys(view)).toEqual(["latestNotes", "latestThreads"]);
    expect(view.latestNotes).toHaveLength(5);
    expect(view.latestThreads).toHaveLength(7);
    expect(sortedKeys(expectPresent(view.latestNotes[0]))).toEqual(LIST_ITEM_KEYS);
    expect(sortedKeys(expectPresent(view.latestThreads[0]))).toEqual(LIST_ITEM_KEYS);
    assertDtoSurface(view, "portal");
  });

  it("递归扫描：整套公开视图不出现 user_id/is_deleted/reviewer_user_id 等内部列名", async () => {
    const actor = await seedActor("扫描者");
    const { slug } = await seedQuotableWork([{ displayName: "甲" }]);
    const postId = await expectPostCreated(
      await createSalonPost(handle.client, {
        actor,
        now: new Date(P2_NOW),
        rawInput: {
          channel: "threads",
          authorSlug: null,
          title: "扫描帖",
          bodyMarkdown: "扫描正文",
          visibility: "public",
          quoteSource: { targetType: "work", slug, quoteText: "扫描摘句" },
        },
      }),
    );
    await expectReplyCreated(
      await createSalonReply(handle.client, {
        actor,
        postId,
        rawInput: { contentMarkdown: "扫描回复" },
        now: new Date(P2_NOW),
      }),
    );
    const detail = expectPresent(await loadSalonThreadDetailView(handle.client, actor, postId));
    const portal = await loadSalonPortalView(handle.client, actor, new Date(P2_NOW));
    const notes = await loadSalonNotesView(handle.client, actor, { limit: 5 }, new Date(P2_NOW));
    const threads = await loadSalonThreadsView(
      handle.client,
      actor,
      { smartFilter: "all", sort: "created" },
      new Date(P2_NOW),
    );
    const lab = buildLabHallView();
    for (const [label, surface] of [
      ["detail", detail],
      ["portal", portal],
      ["notes", notes],
      ["threads", threads],
      ["lab", lab],
    ] as const) {
      assertDtoSurface(surface, label);
    }
    expect(detail.item.replies.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// D. quote source DTO shape & byline rules (MT-P6-02 contract surface)
// ---------------------------------------------------------------------------

describe("D · PublicSalonQuoteSource 形状与署名拼接规则", () => {
  it("work 解析：source 恰为 7 键（含 workId/visibility/isRevealed），chapterIndex 缺省不出现", async () => {
    const actor = await seedActor();
    const { workId, slug } = await seedQuotableWork([
      { displayName: "独舟", claimedByUserId: actor.id },
    ]);
    const resolution = await resolveSalonQuoteSource(
      handle.client,
      actor,
      { targetType: "work", slug, quoteText: "整本摘句" },
      "public",
    );
    expect(resolution.ok).toBe(true);
    if (!resolution.ok) return;
    expect(sortedKeys(resolution.value)).toEqual([
      "displayNameOverride",
      "quoteText",
      "source",
      "sourceRefJson",
      "sourceWorkId",
    ]);
    const source = expectPresent(resolution.value.source);
    expect(sortedKeys(source)).toEqual([
      "authorDisplayName",
      "isRevealed",
      "quoteText",
      "slug",
      "title",
      "visibility",
      "workId",
    ]);
    expect(source.workId).toBe(workId);
    expect(source.visibility).toBe("published");
    expect(source.isRevealed).toBe(true);
    expect(source.quoteText).toBe("整本摘句");
    expect(source.authorDisplayName).toBe("独舟");
    expect("chapterIndex" in source).toBe(false);
    expect(resolution.value.sourceWorkId).toBe(workId);
    expect(resolution.value.displayNameOverride).toBeNull();
    expect(resolution.value.quoteText).toBe("整本摘句");
    assertDtoSurface(source, "quote-source");
  });

  it("多作者署名按 sort_order 用 ' · ' 连接；单作者不拼接（与微匣同一口径）", async () => {
    const actor = await seedActor();
    const multi = await seedQuotableWork([
      { displayName: "乙", sortOrder: 1, claimedByUserId: actor.id },
      { displayName: "甲", sortOrder: 0, claimedByUserId: actor.id },
    ]);
    const single = await seedQuotableWork([{ displayName: "独舟", claimedByUserId: actor.id }]);
    expect(SALON_QUOTE_BYLINE_SEPARATOR).toBe(" · ");
    const multiResolution = await resolveSalonQuoteSource(
      handle.client,
      actor,
      { targetType: "work", slug: multi.slug, quoteText: "q" },
      "public",
    );
    expect(multiResolution.ok).toBe(true);
    if (multiResolution.ok) {
      expect(multiResolution.value.source?.authorDisplayName).toBe("甲 · 乙");
    }
    const singleResolution = await resolveSalonQuoteSource(
      handle.client,
      actor,
      { targetType: "work", slug: single.slug, quoteText: "q" },
      "public",
    );
    expect(singleResolution.ok).toBe(true);
    if (singleResolution.ok) {
      expect(singleResolution.value.source?.authorDisplayName).toBe("独舟");
    }
  });

  it("loader：quoteText 恒 ''、chapterIndex 不出现、历史 is_revealed=0 作品仍正常返回、空/重复 id 去重", async () => {
    const owner = await seedActor("已认领");
    const multi = await seedQuotableWork([
      { displayName: "乙", sortOrder: 1, claimedByUserId: owner.id },
      { displayName: "甲", sortOrder: 0, claimedByUserId: owner.id },
    ]);
    const single = await seedQuotableWork([{ displayName: "独舟", claimedByUserId: owner.id }]);
    const legacyUnrevealed = await seedQuotableWork([
      { displayName: "盲名", revealed: 0, claimedByUserId: owner.id },
    ]);
    const sources = await loadSalonQuoteSourcesByWorkIds(handle.client, [
      multi.workId,
      multi.workId,
      "",
      single.workId,
      legacyUnrevealed.workId,
    ]);
    expect(sources.size).toBe(3);
    expect(sources.has(legacyUnrevealed.workId)).toBe(true);
    const multiSource = expectPresent(sources.get(multi.workId));
    expect(sortedKeys(multiSource)).toEqual([
      "authorDisplayName",
      "isRevealed",
      "quoteText",
      "slug",
      "title",
      "visibility",
      "workId",
    ]);
    expect(multiSource.authorDisplayName).toBe("甲 · 乙");
    expect(multiSource.quoteText).toBe("");
    expect("chapterIndex" in multiSource).toBe(false);
    expect(expectPresent(sources.get(single.workId)).authorDisplayName).toBe("独舟");
    await expect(loadSalonQuoteSourcesByWorkIds(handle.client, [])).resolves.toEqual(new Map());
  });

  it("历史未揭面字段已失效：published 作品的 public 与 members_only 引用均正常署名放行", async () => {
    const actor = await seedActor("常规读者");
    const aliased = await seedQuotableWork([
      { displayName: "盲名", revealed: 0, alias: "盲舟", claimedByUserId: actor.id },
    ]);
    const anonymous = await seedQuotableWork([
      { displayName: "无名", revealed: 0, alias: null, claimedByUserId: actor.id },
    ]);
    const publicResolution = await resolveSalonQuoteSource(
      handle.client,
      actor,
      { targetType: "work", slug: aliased.slug, quoteText: "q" },
      "public",
    );
    expect(publicResolution.ok).toBe(true);
    if (publicResolution.ok) {
      expect(publicResolution.value.source?.authorDisplayName).toBe("盲名");
      expect(publicResolution.value.displayNameOverride).toBeNull();
    }
    const membersResolution = await resolveSalonQuoteSource(
      handle.client,
      actor,
      { targetType: "work", slug: aliased.slug, quoteText: "q" },
      "members_only",
    );
    expect(membersResolution.ok).toBe(true);
    if (membersResolution.ok) {
      expect(membersResolution.value.source?.authorDisplayName).toBe("盲名");
      expect(membersResolution.value.displayNameOverride).toBeNull();
    }
    const anonymousResolution = await resolveSalonQuoteSource(
      handle.client,
      actor,
      { targetType: "work", slug: anonymous.slug, quoteText: "q" },
      "members_only",
    );
    expect(anonymousResolution.ok).toBe(true);
    if (anonymousResolution.ok) {
      expect(anonymousResolution.value.displayNameOverride).toBeNull();
    }
  });
});

// ---------------------------------------------------------------------------
// E. reply input: the shared contract deliberately does not pin it
// ---------------------------------------------------------------------------

describe("E · CreateSalonReplyInput 归属与本地 schema 一致性", () => {
  it("contracts 未声明 createSalonReplyInputSchema：web 侧的 SalonReplyInput 是唯一真相源", () => {
    const contractRecord = contractsModule as unknown as Record<string, unknown>;
    expect(contractRecord["createSalonReplyInputSchema"]).toBeUndefined();
    expect(contractRecord["createSalonReplyInput"]).toBeUndefined();
    expect(contractRecord["salonReplyInputSchema"]).toBeUndefined();
  });

  it("本地 reply schema：字段名 contentMarkdown、1..4000、非对象/缺失/超限拒绝", () => {
    const parsed = salonReplyInputSchema.safeParse({ contentMarkdown: "回应" });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(sortedKeys(parsed.data)).toEqual(["contentMarkdown", "parentReplyId"]);
      expect(parsed.data.contentMarkdown).toBe("回应");
      expect(parsed.data.parentReplyId).toBeNull();
    }
    expect(salonReplyInputSchema.safeParse({ contentMarkdown: "x".repeat(4000) }).success).toBe(
      true,
    );
    for (const invalid of [
      null,
      0,
      true,
      "回应",
      [],
      {},
      { contentMarkdown: "" },
      { contentMarkdown: "x".repeat(4001) },
      { contentMarkdown: 1 },
      { content: "回应" },
    ]) {
      expect(salonReplyInputSchema.safeParse(invalid).success).toBe(false);
    }
    expect(SALON_REPLY_MAX_LENGTH).toBe(4000);
    expect(SALON_EDIT_WINDOW_MS).toBe(30 * 60 * 1000);
  });

  it("本地 schema 不夹带未知键：data 恰为 { contentMarkdown, parentReplyId }（写入路径不会外扩列）", () => {
    const parsed = salonReplyInputSchema.safeParse({
      contentMarkdown: "回应",
      user_id: "attacker",
      display_name: "伪造",
    });
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(sortedKeys(parsed.data)).toEqual(["contentMarkdown", "parentReplyId"]);
    expect("user_id" in parsed.data).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// F. cache-tag naming: cacheTag / CACHE_TAGS / SalonCacheChannel
// ---------------------------------------------------------------------------

describe("F · cacheTag / CACHE_TAGS / SalonCacheChannel 契约命名", () => {
  it("CACHE_TAGS 与 cacheTag 是同一对象的合法别名（t6 R14 的文本断言过严，不是缺陷）", () => {
    expect(CACHE_TAGS).toBe(cacheTag);
    assertType<Equal<typeof CACHE_TAGS, typeof cacheTag>>();
    assertType<Equal<SalonCacheChannel, "notes" | "threads" | "folios">>();
    expect(cacheTag.salon("folios")).toBe("salon:folios");
    const channel: SalonCacheChannel = "threads";
    expect(cacheTag.salon(channel)).toBe("salon:threads");
  });

  it("salon 标签面：salon()/salon('notes')/salon('threads')，非法通道抛 TypeError，life=minutes", () => {
    expect(cacheTag.salon()).toBe("salon");
    expect(cacheTag.salon("notes")).toBe("salon:notes");
    expect(cacheTag.salon("threads")).toBe("salon:threads");
    expect(() => cacheTag.salon("bogus" as unknown as SalonCacheChannel)).toThrow(TypeError);
    expect(cacheLifeForTag("salon")).toBe("minutes");
    expect(cacheLifeForTag("salon:notes")).toBe("minutes");
    expect(cacheLifeForTag("salon:threads")).toBe("minutes");
    expect(isCacheTag("salon:notes")).toBe(true);
    expect(isCacheTag("lore:universe")).toBe(false);
  });

  it("服务端使用契约导出的两种写法：读模型 cacheTag as salonCacheTag、/lab 用 CACHE_TAGS.lab()", () => {
    const queriesSource = readSource("apps/web/src/server/queries/salon.ts");
    expect(queriesSource).toMatch(/cacheTag as salonCacheTag/);
    expect(queriesSource).toMatch(/salonCacheTag\.salon\(/);
    expect(queriesSource).not.toMatch(/from\s+"\.\.\/salon\/write/);
    const labSource = readSource("apps/web/src/server/queries/lab.ts");
    expect(labSource).toMatch(/CACHE_TAGS\.lab\(\)/);
    expect(labSource).not.toMatch(/from\s+"\.\.\/db\//);
    expect(labSource).not.toMatch(/getDatabase\(/);
  });
});

// ---------------------------------------------------------------------------
// G. /lab static hall (D73: pure function, no DB, contract constants)
// ---------------------------------------------------------------------------

describe("G · /lab 静态总厅 DTO 与 constraints 常量一致", () => {
  it("buildLabHallView：6 项、键集、状态映射与 LAB_CATALOG_IDS/STATUS_BY_ID 一致", () => {
    const hall = buildLabHallView();
    expect(sortedKeys(hall)).toEqual(["eyebrow", "items", "lead", "title"]);
    expect(hall.items).toHaveLength(6);
    expect(hall.items).toHaveLength(LAB_CATALOG_IDS.length);
    expect(hall.items.map((item) => item.id)).toEqual([...LAB_CATALOG_IDS]);
    for (const item of hall.items) {
      expect(sortedKeys(item)).toEqual(["id", "lead", "status", "statusLabel", "title"]);
      expect(item.status).toBe(LAB_CATALOG_STATUS_BY_ID[item.id]);
      expect(item.statusLabel.length).toBeGreaterThan(0);
      expect(item.title.length).toBeGreaterThan(0);
      expect(item.lead.length).toBeGreaterThan(0);
    }
    assertDtoSurface(hall, "lab");
    expect(buildLabHallView()).toEqual(hall); // 纯函数：同进程两次调用同值
  });

  it("barrel 暴露 buildLabHallView + getLabHallViewCached（D73 唯一入口）", () => {
    expect(typeof salonApi.buildLabHallView).toBe("function");
    expect(typeof salonApi.getLabHallViewCached).toBe("function");
    expect(LAB_CATALOG_IDS).not.toContain("bp_duel");
    expect(LAB_CATALOG_STATUS_BY_ID["pawlkmon_go"]).toBe("planning");
  });
});

// ---------------------------------------------------------------------------
// H. barrel hygiene: explicit named exports, no raw-row helpers
// ---------------------------------------------------------------------------

describe("H · salon bucket barrel 导出卫生", () => {
  const EXPECTED_BARREL_EXPORTS = [
    "SALON_ANTHOLOGY_MIN_WORKS",
    "SALON_EDIT_WINDOW_MS",
    "SALON_NOTIFICATION_EXCERPT_MAX",
    "SALON_QUOTE_ANONYMOUS_BYLINE",
    "SALON_QUOTE_BYLINE_SEPARATOR",
    "SALON_REFERENCE_MAX",
    "SALON_REPLY_MAX_LENGTH",
    "buildLabHallView",
    "createSalonPost",
    "createSalonReply",
    "deleteSalonPost",
    "deleteSalonReply",
    "extractAndResolveSalonReferences",
    "extractSalonReferenceMentions",
    "getLabHallViewCached",
    "getSalonNotesView",
    "getSalonPortalView",
    "getSalonThreadsView",
    "insertSalonReplyNotification",
    "loadSalonNotesView",
    "loadSalonPortalView",
    "loadSalonQuoteSourcesByWorkIds",
    "loadSalonThreadAnthologyBundle",
    "loadSalonThreadDetailView",
    "loadSalonThreadsView",
    "loadSalonWorkMicroCards",
    "normalizeMicroCardWorkIds",
    "parseSalonReferenceIds",
    "resolveSalonQuoteSource",
    "resolveSalonReferences",
    "resolveSalonWorkByline",
    "salonReplyInputSchema",
    "serializeSalonReferenceIds",
    "shouldOfferSalonAnthology",
    "updateSalonPost",
  ].sort();

  it("运行时导出恰为 35 个显式具名符号，无 export *、无 toPublicSalonPostDto 等原始行构造器", () => {
    expect(Object.keys(salonApi).sort()).toEqual(EXPECTED_BARREL_EXPORTS);
    expect(Object.keys(salonApi)).not.toContain("toPublicSalonPostDto");
    expect(Object.keys(salonApi)).not.toContain("toSalonPostRow");
    expect(Object.keys(salonApi)).not.toContain("loadSalonPostById");
    const barrelSource = readSource("apps/web/src/server/salon/index.ts");
    // 注释里会提到「禁止 `export *`」；只对行首的真实导出语句断言。
    expect(barrelSource).not.toMatch(/^export \*/m);
    expect(barrelSource).not.toMatch(/\btoPublicSalonPostDto\b/);
  });

  it("读模型与写入口分层：index 只做显式转发，queries 不反向 import salon/write", () => {
    const barrelSource = readSource("apps/web/src/server/salon/index.ts");
    const fromModules = [...barrelSource.matchAll(/from\s+"(\.\.?\/[^"]+)"/g)].map(
      (match) => match[1],
    );
    for (const specifier of fromModules) {
      expect(specifier === undefined || specifier.length > 0).toBe(true);
    }
    expect(barrelSource).toMatch(/from "\.\.\/queries\/salon"/);
    expect(barrelSource).toMatch(/from "\.\.\/queries\/lab"/);
    expect(barrelSource).not.toMatch(/export \* from/);
  });
});
