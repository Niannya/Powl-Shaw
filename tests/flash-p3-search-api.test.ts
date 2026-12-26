import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createMemoryDatabase, migrate, type DatabaseHandle } from "../packages/db/src/index.js";
import { ensureFtsTable, upsertFtsRow } from "../packages/db/src/fts.js";
import {
  buildExcerptSegments,
  buildSearchMatchExpression,
  emptySearchGroups,
  extractSearchTerms,
  searchMyBubbles,
  searchPublicGroups,
  selectSearchMatchStrategy,
} from "../apps/web/src/server/queries/search.js";
import { buildSegmentedColumns } from "../apps/web/src/lib/server/search-segmenter.js";
import {
  CLOCK_CORPUS_ENV,
  formatShichen,
  isValidClockValue,
  loadLiteraryClock,
  parseClockMinutes,
  resetLiteraryClockCorpusCache,
  selectClockQuotes,
  staticFallbackQuotes,
  type LiteraryClockCorpusEntry,
} from "../apps/web/src/server/queries/literary-clock.js";
import type { SessionActor } from "../apps/web/src/server/auth/session.js";
import {
  isoAt,
  seedAuthor,
  seedEvent,
  seedReadingBook,
  seedReadingEssay,
  seedReview,
  seedSalonPost,
  seedSiteSetting,
  seedSubmission,
  seedTrack,
  seedUser,
  seedWork,
  seedWorkAuthor,
} from "./helpers/p2-db.js";

interface DocumentSeed {
  readonly rowid: number;
  readonly docType: "work" | "work_chapter" | "review" | "essay" | "salon" | "book_chapter";
  readonly entityId: string;
  readonly relatedWorkId?: string | null;
  readonly scope?: "public" | "members_only";
  readonly spoiler?: 0 | 1;
  readonly text?: string;
  readonly title?: string;
}

async function upsertDocument(handle: DatabaseHandle, seed: DocumentSeed): Promise<void> {
  await handle.client.execute({
    sql: `INSERT INTO search_documents
            (rowid, doc_type, entity_id, related_work_id, visibility_scope,
             is_spoiler_zone, plain_excerpt_text, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      seed.rowid,
      seed.docType,
      seed.entityId,
      seed.relatedWorkId ?? null,
      seed.scope ?? "public",
      seed.spoiler ?? 0,
      seed.text ?? "",
      isoAt(),
    ],
  });
  const title = buildSegmentedColumns(seed.title ?? "");
  const body = buildSegmentedColumns(seed.text ?? "");
  await upsertFtsRow(handle.db, {
    rowid: seed.rowid,
    titleSegTokens: title.segTokens,
    titleBigramTokens: title.bigramTokens,
    bodySegTokens: body.segTokens,
    bodyBigramTokens: body.bigramTokens,
  });
}

async function insertReadingChapter(
  handle: DatabaseHandle,
  input: {
    readonly id: string;
    readonly bookId: string;
    readonly chapterIndex: number;
    readonly title: string;
  },
): Promise<void> {
  await handle.client.execute({
    sql: `INSERT INTO reading_chapters (id, book_id, chapter_index, title, sanitized_html, word_count)
          VALUES (?, ?, ?, ?, '<p>章</p>', 1)`,
    args: [input.id, input.bookId, input.chapterIndex, input.title],
  });
}

async function insertBubble(
  handle: DatabaseHandle,
  input: {
    readonly id: string;
    readonly targetType: "work" | "work_chapter" | "book_chapter";
    readonly targetId: string;
    readonly userId: string;
    readonly note: string;
  },
): Promise<void> {
  await handle.client.execute({
    sql: `INSERT INTO margin_bubbles
            (id, target_type, target_id, user_id, display_name, quote_exact, note_text,
             visibility, paragraph_index, created_at, updated_at)
          VALUES (?, ?, ?, ?, '读者', '引文', ?, 'co_reading_shared', 0, ?, ?)`,
    args: [input.id, input.targetType, input.targetId, input.userId, input.note, isoAt(), isoAt()],
  });
}

function actorOf(id: string, role: SessionActor["role"] = "member"): SessionActor {
  return { id, username: `user-${id.slice(0, 6)}`, role, status: "active" };
}

describe("09 §3 — buildExcerptSegments", () => {
  it("highlights a CJK query inside plain text", () => {
    const segments = buildExcerptSegments("夜色里翻到星图那一页，灯还亮着", ["星图"]);
    expect(segments).toHaveLength(3);
    expect(segments[0]?.highlighted).toBe(false);
    expect(segments[1]).toEqual({ text: "星图", highlighted: true });
    expect(segments[2]?.highlighted).toBe(false);
  });

  it("highlights Latin case-insensitively", () => {
    const segments = buildExcerptSegments("The Lantern Keeper waited.", ["lantern"]);
    expect(segments.some((segment) => segment.highlighted && segment.text === "Lantern")).toBe(
      true,
    );
  });

  it("returns a single plain segment when nothing matches", () => {
    const segments = buildExcerptSegments("无匹配的正文", ["星图"]);
    expect(segments).toEqual([{ text: "无匹配的正文", highlighted: false }]);
  });

  it("caps output at three segments and 160 code points each", () => {
    const text = `${"前".repeat(300)}星图${"后".repeat(300)}`;
    const segments = buildExcerptSegments(text, ["星图"]);
    expect(segments.length).toBeLessThanOrEqual(3);
    for (const segment of segments) {
      expect(Array.from(segment.text).length).toBeLessThanOrEqual(160);
    }
    expect(segments.some((segment) => segment.highlighted)).toBe(true);
  });

  it("never re-encodes markup-looking input", () => {
    const segments = buildExcerptSegments("<b>星图</b> & “quote”", ["星图"]);
    expect(segments.map((segment) => segment.text).join("")).toContain("<b>");
    expect(segments.map((segment) => segment.text).join("")).toContain("& “quote”");
  });

  it("extracts segmenter terms for highlighting", () => {
    const terms = extractSearchTerms("夜航星图");
    expect(terms).toContain("星图");
    expect(terms.length).toBeGreaterThan(0);
  });
});

describe("09 §4 R7 — match strategy", () => {
  it("routes one-character and pure-symbol queries to LIKE", () => {
    expect(selectSearchMatchStrategy("星")).toBe("like");
    expect(selectSearchMatchStrategy("★※")).toBe("like");
    expect(selectSearchMatchStrategy("a")).toBe("like");
  });

  it("routes multi-character queries to FTS and empty to none", () => {
    expect(selectSearchMatchStrategy("星图")).toBe("fts");
    expect(selectSearchMatchStrategy("lantern")).toBe("fts");
    expect(selectSearchMatchStrategy("   ")).toBe("none");
  });

  it("keeps the _s_ sentinel between sentence phrases", () => {
    const expression = buildSearchMatchExpression("夜航。星图");
    expect(expression).toContain("_s_");
    expect(expression).toContain("title_seg_tokens");
    expect(expression).toContain("title_bigram_tokens");
  });
});

describe("searchPublicGroups — FTS and LIKE branches", () => {
  let handle: DatabaseHandle;

  beforeAll(async () => {
    handle = await createMemoryDatabase().then(async (created) => {
      await migrate(created.client);
      await ensureFtsTable(created.db);
      return created;
    });
    const authorId = await seedAuthor(handle.client, {
      slug: "star-author",
      displayName: "林守夜",
    });
    const workId = await seedWork(handle.client, {
      slug: "night-star-map",
      title: "夜航星图",
      subtitleHook: "长夜与航线",
      visibility: "published",
    });
    await seedWorkAuthor(handle.client, { workId, authorId, isRevealed: 1 });
    await upsertDocument(handle, {
      rowid: 1,
      docType: "work",
      entityId: workId,
      relatedWorkId: workId,
      text: "夜航星图：灯下翻页，星图在海上展开。",
      title: "夜航星图",
    });
    const unlistedWork = await seedWork(handle.client, {
      slug: "unrevealed-work",
      title: "未揭面作品",
      visibility: "published",
    });
    const hiddenAuthor = await seedAuthor(handle.client, {
      slug: "hidden-author",
      displayName: "暗署名",
    });
    await seedWorkAuthor(handle.client, {
      workId: unlistedWork,
      authorId: hiddenAuthor,
      isRevealed: 0,
    });
    await upsertDocument(handle, {
      rowid: 2,
      docType: "work",
      entityId: unlistedWork,
      relatedWorkId: unlistedWork,
      text: "未揭面作品正文，星图仍可被检索。",
      title: "未揭面作品",
    });
  });

  it("finds a seeded work through the FTS MATCH branch", async () => {
    const groups = await searchPublicGroups(handle.client, null, "星图");
    expect(groups.works.length).toBeGreaterThanOrEqual(1);
    const hit = groups.works.find((candidate) => candidate.title === "夜航星图");
    expect(hit).toBeDefined();
    expect(hit?.excerptSegments.some((segment) => segment.highlighted)).toBe(true);
  });

  it("matches multi-character phrases through the segmenter expression", async () => {
    const groups = await searchPublicGroups(handle.client, null, "夜航星图");
    expect(groups.works.some((hit) => hit.title === "夜航星图")).toBe(true);
  });

  it("finds a single-character query through the escaped LIKE branch", async () => {
    const groups = await searchPublicGroups(handle.client, null, "星");
    expect(groups.works.length).toBeGreaterThanOrEqual(2);
  });

  it("treats pure symbols as literal LIKE text", async () => {
    const groups = await searchPublicGroups(handle.client, null, "★");
    expect(groups.works).toEqual([]);
  });

  it("keeps unclaimed historical names out of the hit subtitle", async () => {
    const groups = await searchPublicGroups(handle.client, null, "揭");
    const hit = groups.works.find((candidate) => candidate.title === "未揭面作品");
    expect(hit).toBeDefined();
    expect(JSON.stringify(hit)).not.toContain("暗署名");
  });

  it("returns the six public groups and never a lore group (D73)", async () => {
    const groups = await searchPublicGroups(handle.client, null, "星图");
    expect(Object.keys(groups).sort()).toEqual(
      ["authors", "book_chapters", "essays", "reviews", "salon", "works"].sort(),
    );
    expect("lore" in groups).toBe(false);
    expect(emptySearchGroups()).toEqual({
      works: [],
      authors: [],
      reviews: [],
      essays: [],
      salon: [],
      book_chapters: [],
    });
  });

  it("returns empty groups for an empty query", async () => {
    const groups = await searchPublicGroups(handle.client, null, "   ");
    expect(groups).toEqual(emptySearchGroups());
  });

  it("does not leak the reviewer user id in review hits (I-10)", async () => {
    const eventId = await seedEvent(handle.client, {
      slug: "review-event",
      status: "talk",
      blindReleaseMode: "immediate",
    });
    const trackId = await seedTrack(handle.client, {
      eventId,
      slug: "literary",
      trackVariant: "literary",
    });
    const reviewerUserId = await seedUser(handle.client, { username: "hidden-reviewer" });
    const reviewId = await seedReview(handle.client, {
      eventId,
      trackId,
      judgeDisplayName: "自由署名评议",
      reviewerUserId,
      bodyMarkdown: "星图评议：结构清晰。",
    });
    await upsertDocument(handle, {
      rowid: 10,
      docType: "review",
      entityId: reviewId,
      scope: "public",
      text: "星图评议：结构清晰。",
    });
    const groups = await searchPublicGroups(handle.client, null, "评");
    expect(groups.reviews).toHaveLength(1);
    expect(groups.reviews[0]?.subtitleMeta).toContain("自由署名评议");
    expect(groups.reviews[0]?.href).toBe(`/reviews/review-event?track=literary#review-${reviewId}`);
    expect(JSON.stringify(groups)).not.toContain(reviewerUserId);
  });
});

describe("searchPublicGroups — ACL gates", () => {
  let handle: DatabaseHandle;
  let memberId: string;

  beforeAll(async () => {
    handle = await createMemoryDatabase().then(async (created) => {
      await migrate(created.client);
      await ensureFtsTable(created.db);
      return created;
    });
    memberId = await seedUser(handle.client, { username: "member-reader" });
    await seedUser(handle.client, { username: "guest-nobody" });

    const draftWork = await seedWork(handle.client, {
      slug: "draft-work",
      title: "草稿星图",
      visibility: "draft",
    });
    await upsertDocument(handle, {
      rowid: 20,
      docType: "work",
      entityId: draftWork,
      relatedWorkId: draftWork,
      text: "草稿甲字正文",
      title: "草稿甲字",
    });

    const memberWork = await seedWork(handle.client, {
      slug: "member-work",
      title: "会员星图",
      visibility: "members_only",
    });
    await upsertDocument(handle, {
      rowid: 21,
      docType: "work",
      entityId: memberWork,
      relatedWorkId: memberWork,
      text: "会员乙字正文",
      title: "会员乙字",
    });

    const postId = await seedSalonPost(handle.client, {
      userId: memberId,
      title: "会员讨论星图",
      bodyMarkdown: "会员丙字正文",
      visibility: "members_only",
    });
    await upsertDocument(handle, {
      rowid: 22,
      docType: "salon",
      entityId: postId,
      scope: "public",
      text: "会员丙字正文",
      title: "会员丙字",
    });

    const bookId = await seedReadingBook(handle.client, {
      slug: "taken-down-book",
      title: "下架书",
      status: "taken_down",
      uploadedById: memberId,
    });
    await insertReadingChapter(handle, {
      id: "chapter-taken-down",
      bookId,
      chapterIndex: 1,
      title: "第一章",
    });
    await upsertDocument(handle, {
      rowid: 23,
      docType: "book_chapter",
      entityId: "chapter-taken-down",
      text: "下架戊字章节",
      title: "下架戊字章节",
    });

    const authorId = await seedAuthor(handle.client, { slug: "essay-author", displayName: "评者" });
    const essayBook = await seedReadingBook(handle.client, {
      slug: "essay-book",
      title: "书评集",
      status: "active",
      uploadedById: memberId,
    });
    const essayId = await seedReadingEssay(handle.client, {
      bookId: essayBook,
      authorId,
      title: "会员书评星图",
      visibility: "members_only",
    });
    await upsertDocument(handle, {
      rowid: 24,
      docType: "essay",
      entityId: essayId,
      text: "会员丁字正文",
      title: "会员丁字",
    });
  });

  it("hides draft works from guests", async () => {
    const groups = await searchPublicGroups(handle.client, null, "甲");
    expect(groups.works).toEqual([]);
  });

  it("hides members-only works from guests", async () => {
    const groups = await searchPublicGroups(handle.client, null, "乙");
    expect(groups.works).toEqual([]);
  });

  it("hides members-only salon posts from guests but shows them to members", async () => {
    const guest = await searchPublicGroups(handle.client, null, "丙");
    expect(guest.salon).toEqual([]);
    const member = await searchPublicGroups(handle.client, actorOf(memberId), "丙");
    expect(member.salon).toHaveLength(1);
    expect(member.salon[0]?.group).toBe("salon");
  });

  it("hides members-only essays from guests but shows them to members", async () => {
    const guest = await searchPublicGroups(handle.client, null, "丁");
    expect(guest.essays).toEqual([]);
    const member = await searchPublicGroups(handle.client, actorOf(memberId), "丁");
    expect(member.essays).toHaveLength(1);
  });

  it("hides taken-down reading chapters", async () => {
    const guest = await searchPublicGroups(handle.client, null, "戊");
    expect(guest.book_chapters).toEqual([]);
    const member = await searchPublicGroups(handle.client, actorOf(memberId), "戊");
    expect(member.book_chapters).toEqual([]);
  });
});

describe("searchPublicGroups — legacy sealed work and public reviews", () => {
  let handle: DatabaseHandle;
  let curator: SessionActor;

  beforeAll(async () => {
    handle = await createMemoryDatabase().then(async (created) => {
      await migrate(created.client);
      await ensureFtsTable(created.db);
      return created;
    });
    const curatorId = await seedUser(handle.client, { username: "curator-one", role: "curator" });
    curator = actorOf(curatorId, "curator");
    const eventId = await seedEvent(handle.client, {
      slug: "blind-event",
      status: "review",
      blindReleaseMode: "at_deadline",
      reviewDeadlineAt: isoAt(86_400_000),
    });
    const trackId = await seedTrack(handle.client, { eventId, trackVariant: "literary" });
    const reviewId = await seedReview(handle.client, {
      eventId,
      trackId,
      judgeDisplayName: "盲审评者",
      bodyMarkdown: "盲审评议正文",
    });
    await upsertDocument(handle, {
      rowid: 30,
      docType: "review",
      entityId: reviewId,
      scope: "public",
      text: "盲审评议正文",
    });
    for (const [index, visibility] of (["published", "submitted_sealed"] as const).entries()) {
      const workId = await seedWork(handle.client, { slug: `legacy-${index}`, visibility });
      if (visibility === "published") {
        const authorId = await seedAuthor(handle.client, { slug: "masked-pen" });
        await seedWorkAuthor(handle.client, { workId, authorId, isRevealed: 0 });
      }
      const submissionId = await seedSubmission(handle.client, { workId, trackId, eventId });
      const entityId = await seedReview(handle.client, {
        eventId,
        trackId,
        submissionId,
        bodyMarkdown: "盲稿不可见",
      });
      await upsertDocument(handle, {
        rowid: 31 + index,
        docType: "review",
        entityId,
        scope: "public",
        text: "盲稿不可见",
        relatedWorkId: workId,
      });
    }
  });

  it("shows public discussion despite a historical deadline, excluding legacy sealed entries", async () => {
    const groups = await searchPublicGroups(handle.client, null, "盲");
    expect(groups.reviews).toHaveLength(2);
    expect(JSON.stringify(groups.reviews)).not.toContain("legacy-1");
    expect(
      groups.reviews.map((hit) => hit.excerptSegments.map((part) => part.text).join("")),
    ).toEqual(expect.arrayContaining(["盲审评议正文", "盲稿不可见"]));
  });

  it("shows the same reviews to curators", async () => {
    const groups = await searchPublicGroups(handle.client, curator, "盲");
    expect(groups.reviews).toHaveLength(2);
  });
});

describe("searchPublicGroups — event origin", () => {
  it("drops removed events and their reviews without removing independent works", async () => {
    const handle = await createMemoryDatabase();
    try {
      await migrate(handle.client);
      await ensureFtsTable(handle.db);
      const eventId = await seedEvent(handle.client, { slug: "event-search" });
      const trackId = await seedTrack(handle.client, { eventId, trackVariant: "literary" });
      const workId = await seedWork(handle.client, { slug: "event-search-work", title: "追月" });
      const submissionId = await seedSubmission(handle.client, { eventId, trackId, workId });
      const reviewId = await seedReview(handle.client, {
        eventId,
        trackId,
        submissionId,
        bodyMarkdown: "追月",
      });
      await upsertDocument(handle, {
        rowid: 1,
        docType: "work",
        entityId: workId,
        scope: "public",
        text: "追月",
      });
      await upsertDocument(handle, {
        rowid: 2,
        docType: "review",
        entityId: reviewId,
        relatedWorkId: workId,
        scope: "public",
        text: "追月",
      });
      for (const timestamp of [null, isoAt(1), null]) {
        await handle.client.execute({
          sql: "UPDATE events SET taken_down_at=? WHERE id=?",
          args: [timestamp, eventId],
        });
        const groups = await searchPublicGroups(handle.client, null, "追");
        expect(groups.works).toHaveLength(1);
        expect(groups.works?.[0]?.trackVariant).toBe(timestamp ? null : "literary");
        expect(groups.reviews).toHaveLength(timestamp ? 0 : 1);
      }
    } finally {
      handle.client.close();
    }
  });
});

describe("searchMyBubbles", () => {
  let handle: DatabaseHandle;
  let ownerId: string;
  let otherId: string;

  beforeAll(async () => {
    handle = await createMemoryDatabase().then(async (created) => {
      await migrate(created.client);
      await ensureFtsTable(created.db);
      return created;
    });
    ownerId = await seedUser(handle.client, { username: "bubble-owner" });
    otherId = await seedUser(handle.client, { username: "bubble-other" });
    const workId = await seedWork(handle.client, {
      slug: "bubble-work",
      title: "气泡之书",
      visibility: "members_only",
    });
    await insertBubble(handle, {
      id: "bubble-own",
      targetType: "work",
      targetId: workId,
      userId: ownerId,
      note: "我在这里记下星图笔记",
    });
    const takenWork = await seedWork(handle.client, {
      slug: "bubble-taken",
      title: "下架之书",
      visibility: "draft",
    });
    await insertBubble(handle, {
      id: "bubble-taken",
      targetType: "work",
      targetId: takenWork,
      userId: ownerId,
      note: "下架书星图笔记",
    });
  });

  it("returns a bubble only to its owner", async () => {
    const own = await searchMyBubbles(handle.client, actorOf(ownerId), "星图笔记");
    expect(own).toHaveLength(1);
    expect(own[0]?.group).toBe("my_bubbles");
    const other = await searchMyBubbles(handle.client, actorOf(otherId), "星图笔记");
    expect(other).toEqual([]);
  });

  it("returns nothing for guests and empty queries", async () => {
    expect(await searchMyBubbles(handle.client, null, "星图笔记")).toEqual([]);
    expect(await searchMyBubbles(handle.client, actorOf(ownerId), " ")).toEqual([]);
  });
});

describe("literary clock — pure selection", () => {
  const entry = (id: string, label: string, slug: string): LiteraryClockCorpusEntry => ({
    id,
    workId: null,
    workSlug: slug,
    workTitle: slug,
    authorDisplayText: null,
    minutes: parseClockMinutes(label) ?? 0,
    timeLabel: label,
    quoteBefore: "钟声",
    matchedTimePhrase: "九点半",
    quoteAfter: "，灯亮。",
  });

  it("formats 巳时 for 09:30 and validates hhmm", () => {
    expect(formatShichen(570)).toBe("巳时");
    expect(isValidClockValue("0930")).toBe(true);
    expect(isValidClockValue("9:30")).toBe(false);
    expect(isValidClockValue("2400")).toBe(false);
    expect(parseClockMinutes("0930")).toBe(570);
  });

  it("returns a matched quote plus padding for the requested minute", () => {
    const quotes = selectClockQuotes([entry("a", "09:30", "work-a")], {
      minutes: 570,
      requestedLabel: "09:30",
    });
    expect(quotes).toHaveLength(3);
    expect(quotes[0]?.kind).toBe("matched");
    expect(quotes[0]?.workSlug).toBe("work-a");
    expect(quotes[0]?.timeLabel).toBe("09:30");
  });

  it("matches entries within the 15-minute window and falls back strictly to current shichen/period without cross-time leakage", () => {
    const within15 = selectClockQuotes([entry("a", "09:15", "work-a")], {
      minutes: 570,
      requestedLabel: "09:30",
      random: () => 0,
    });
    expect(within15[0]?.kind).toBe("matched");
    expect(within15[0]?.workSlug).toBe("work-a");

    const periodFallback = selectClockQuotes(
      [
        {
          ...entry("wrong-yidian", "01:00", "work-yidian"),
          matchedTimePhrase: "一点",
          precision: "exact",
          period: "late_night",
          twelveHour: true,
        },
        {
          ...entry("wrong-afternoon", "14:20", "work-afternoon"),
          precision: "exact",
          period: "afternoon",
        },
        {
          ...entry("sishi", "10:00", "work-sishi"),
          matchedTimePhrase: "巳时",
          precision: "shichen",
          period: "late_morning",
        },
        {
          ...entry("shangwu", "10:15", "work-shangwu"),
          matchedTimePhrase: "上午",
          precision: "period",
          period: "late_morning",
        },
      ],
      { minutes: 570, requestedLabel: "09:30", random: () => 0.4 },
    );
    expect(periodFallback).toHaveLength(3);
    const siteSlugs = periodFallback
      .filter((quote) => quote.workSlug !== null)
      .map((quote) => quote.workSlug);
    expect(siteSlugs).toEqual(expect.arrayContaining(["work-sishi", "work-shangwu"]));
    expect(siteSlugs).not.toContain("work-yidian");
    expect(siteSlugs).not.toContain("work-afternoon");
    expect(periodFallback.every((quote) => quote.kind === "fallback")).toBe(true);
    expect(periodFallback[2]?.workSlug).toBeNull();
  });

  it("matches 12-hour bare phrases at both AM and PM windows only", () => {
    const yidian = {
      ...entry("yidian", "01:00", "work-yidian"),
      matchedTimePhrase: "一点",
      precision: "exact" as const,
      period: "late_night" as const,
      twelveHour: true,
    };
    expect(selectClockQuotes([yidian], { minutes: 65, requestedLabel: "01:05" })[0]?.workSlug).toBe(
      "work-yidian",
    );
    expect(
      selectClockQuotes([yidian], { minutes: 785, requestedLabel: "13:05" })[0]?.workSlug,
    ).toBe("work-yidian");
    const evening = selectClockQuotes([yidian], { minutes: 1225, requestedLabel: "20:25" });
    expect(evening.every((quote) => quote.workSlug === null)).toBe(true);
  });

  it("falls back to static quotes when no exact or current-period match exists", () => {
    const quotes = selectClockQuotes(
      [entry("a", "09:00", "work-a"), entry("b", "10:00", "work-b")],
      { minutes: 570, requestedLabel: "09:30" },
    );
    expect(quotes).toHaveLength(3);
    expect(quotes.every((quote) => quote.kind === "fallback" && quote.workSlug === null)).toBe(
      true,
    );
  });

  it("returns three built-in fallbacks for an empty corpus", () => {
    const quotes = selectClockQuotes([], { minutes: 570, requestedLabel: "09:30" });
    expect(quotes).toHaveLength(3);
    for (const quote of quotes) {
      expect(quote.kind).toBe("fallback");
      expect(quote.workSlug).toBeNull();
    }
    expect(staticFallbackQuotes("09:30")).toHaveLength(3);
  });
});

describe("literary clock — corpus integration", () => {
  let handle: DatabaseHandle;
  let tempDir: string;

  beforeAll(async () => {
    handle = await createMemoryDatabase().then(async (created) => {
      await migrate(created.client);
      return created;
    });
    tempDir = await mkdtemp(join(tmpdir(), "powlshaw-clock-"));
  });

  afterAll(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    resetLiteraryClockCorpusCache();
  });

  it("filters excluded and unpublished works, keeps published matched entries", async () => {
    const published = await seedWork(handle.client, {
      slug: "clock-published",
      title: "长夜",
      visibility: "published",
    });
    const excluded = await seedWork(handle.client, {
      slug: "clock-excluded",
      title: "被排除之书",
      visibility: "published",
    });
    const draft = await seedWork(handle.client, {
      slug: "clock-draft",
      title: "草稿之书",
      visibility: "draft",
    });
    await seedSiteSetting(handle.client, "clock.excluded_work_ids", [excluded]);
    const corpusPath = join(tempDir, "clock-1.json");
    await writeFile(
      corpusPath,
      JSON.stringify([
        {
          timeLabel: "09:30",
          workId: published,
          workSlug: "clock-published",
          workTitle: "长夜",
          authorDisplayText: "守夜人",
          quoteBefore: "钟敲九点",
          matchedTimePhrase: "九点半",
          quoteAfter: "，灯亮。",
        },
        {
          timeLabel: "09:30",
          workId: excluded,
          workSlug: "clock-excluded",
          workTitle: "被排除之书",
        },
        {
          timeLabel: "09:30",
          workId: draft,
          workSlug: "clock-draft",
          workTitle: "草稿之书",
        },
      ]),
      "utf8",
    );
    process.env[CLOCK_CORPUS_ENV] = corpusPath;
    const quotes = await loadLiteraryClock(handle.client, "0930");
    process.env[CLOCK_CORPUS_ENV] = "";
    expect(quotes).toHaveLength(3);
    expect(quotes[0]?.kind).toBe("matched");
    expect(quotes[0]?.workSlug).toBe("clock-published");
    const slugs = quotes.map((quote) => quote.workSlug);
    expect(slugs).not.toContain("clock-excluded");
    expect(slugs).not.toContain("clock-draft");
  });

  it("returns three static quotes for an empty corpus", async () => {
    const corpusPath = join(tempDir, "clock-empty.json");
    await writeFile(corpusPath, "[]", "utf8");
    process.env[CLOCK_CORPUS_ENV] = corpusPath;
    const quotes = await loadLiteraryClock(handle.client, "0930");
    process.env[CLOCK_CORPUS_ENV] = "";
    expect(quotes).toHaveLength(3);
    for (const quote of quotes) {
      expect(quote.kind).toBe("fallback");
      expect(quote.workSlug).toBeNull();
    }
  });
});
