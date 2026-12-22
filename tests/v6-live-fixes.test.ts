import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { workTypographyConfigSchema } from "@powlshaw/contracts";
import type { DatabaseHandle } from "../packages/db/src/client";
import { sanitizeEpubHtml, splitEpub } from "../apps/web/src/lib/server/epub-splitter";
import { splitTextBook } from "../apps/web/src/lib/server/text-book-splitter";
import {
  listAdminReadingChapters,
  mutateAdminReadingChapter,
} from "../apps/web/src/server/reading/admin";
import {
  loadRecentBookBubbles,
  loadSingleBookBubbleReveal,
} from "../apps/web/src/server/reading/bubble-queries";
import {
  archiveEvent,
  createEvent,
  decideSubmission,
  setEventIntake,
  setEventReview,
  updateEvent,
} from "../apps/web/src/server/events/state";
import { getEventVolumeView } from "../apps/web/src/server/events/queries";
import { getReviewEventView } from "../apps/web/src/server/reviews/queries";
import { upsertReview } from "../apps/web/src/server/reviews/write";
import { publishWork } from "../apps/web/src/server/works/publish";
import {
  createP2Database,
  seedAuthor,
  seedEvent,
  seedReadingBook,
  seedSubmission,
  seedTrack,
  seedUser,
  seedWork,
  seedWorkAuthor,
} from "./helpers/p2-db";

const enc = (value: string) => new TextEncoder().encode(value);

/** Minimal uncompressed ZIP builder matching `reading-system-audit.test.ts` (zero external deps). */
function buildStoredZip(
  files: ReadonlyArray<{ readonly name: string; readonly data: Uint8Array }>,
): Uint8Array {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (bytes: Uint8Array): number => {
    let c = 0xffffffff;
    for (const b of bytes) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const file of files) {
    const nameBytes = enc(file.name);
    const crc = crc32(file.data);
    const local = new Uint8Array(30 + nameBytes.length + file.data.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, file.data.length, true);
    lv.setUint32(22, file.data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(file.data, 30 + nameBytes.length);
    locals.push(local);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, file.data.length, true);
    cv.setUint32(24, file.data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centrals.push(central);
    offset += local.length;
  }
  const centralSize = centrals.reduce((s, c) => s + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  const out = new Uint8Array(offset + centralSize + 22);
  let pos = 0;
  for (const l of locals) {
    out.set(l, pos);
    pos += l.length;
  }
  for (const c of centrals) {
    out.set(c, pos);
    pos += c.length;
  }
  out.set(eocd, pos);
  return out;
}

async function insertReadingChapter(
  client: DatabaseHandle["client"],
  input: {
    id: string;
    bookId: string;
    chapterIndex: number;
    title: string;
    sanitizedHtml?: string;
  },
): Promise<string> {
  await client.execute({
    sql: `INSERT INTO reading_chapters (id, book_id, chapter_index, title, sanitized_html, word_count)
          VALUES (?, ?, ?, ?, ?, 10)`,
    args: [
      input.id,
      input.bookId,
      input.chapterIndex,
      input.title,
      input.sanitizedHtml ?? "<p>正文</p>",
    ],
  });
  return input.id;
}

async function insertReadingEnrollment(
  client: DatabaseHandle["client"],
  input: { bookId: string; userId: string; lastChapterIndex: number; spoilerLockEnabled: number },
): Promise<void> {
  await client.execute({
    sql: `INSERT INTO reading_enrollments
            (id, book_id, user_id, author_id, last_chapter_index, last_scroll_paragraph, completed_chapters_json, spoiler_lock_enabled, enrolled_at, updated_at)
          VALUES (?, ?, ?, NULL, ?, 0, '[]', ?, '2026-12-15T00:00:00.000Z', '2026-12-15T00:00:00.000Z')`,
    args: [
      `enr-${input.bookId}-${input.userId}`,
      input.bookId,
      input.userId,
      input.lastChapterIndex,
      input.spoilerLockEnabled,
    ],
  });
}

let db: DatabaseHandle;
beforeEach(async () => {
  db = await createP2Database();
});
afterEach(() => db.client.close());

describe("Issue 1: EPUB/TXT/MD splitting & admin chapter editing", () => {
  it("parses nested NCX navPoints, repairs XHTML self-closing tags, skips nav TOC spine, and balances fragments", async () => {
    const epub = buildStoredZip([
      { name: "mimetype", data: enc("application/epub+zip") },
      {
        name: "META-INF/container.xml",
        data: enc(
          '<?xml version="1.0"?><container version="1.0"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
        ),
      },
      {
        name: "OEBPS/content.opf",
        data: enc(
          '<?xml version="1.0"?><package><manifest>' +
            '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>' +
            '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>' +
            '<item id="c1" href="Text/Ch01.xhtml" media-type="application/xhtml+xml"/>' +
            '</manifest><spine toc="ncx">' +
            '<itemref idref="nav"/>' +
            '<itemref idref="c1"/>' +
            "</spine></package>",
        ),
      },
      {
        name: "OEBPS/nav.xhtml",
        data: enc(
          '<html><body><nav epub:type="toc"><ol><li><a href="Text/Ch01.xhtml#p1">上卷</a><ol><li><a href="Text/Ch01.xhtml#c1">第一章 &mdash; 开端</a></li><li><a href="Text/Ch01.xhtml#c2">第二章 &hellip; 转折</a></li></ol></li></ol></nav></body></html>',
        ),
      },
      {
        name: "OEBPS/toc.ncx",
        data: enc(
          '<?xml version="1.0"?><ncx><navMap>' +
            '<navPoint id="p1"><navLabel><text>上卷</text></navLabel><content src="Text/Ch01.xhtml#p1"/>' +
            '<navPoint id="c1"><navLabel><text>第一章 &mdash; 开端</text></navLabel><content src="Text/Ch01.xhtml#c1"/></navPoint>' +
            '<navPoint id="c2"><navLabel><text>第二章 &hellip; 转折</text></navLabel><content src="Text/Ch01.xhtml#c2"/></navPoint>' +
            "</navPoint></navMap></ncx>",
        ),
      },
      {
        name: "OEBPS/Text/Ch01.xhtml",
        data: enc(
          '<html><head><title>Unknown</title></head><body><section><div id="p1"><p>卷首引语</p></div>' +
            '<h2><a id="c1"/>第一章</h2><p><a name="a1"/>正文第一段。</p>' +
            '<h2><a id="c2"/>第二章</h2><p>正文第二段。</p></section></body></html>',
        ),
      },
    ]);

    const chapters = await splitEpub(epub);
    expect(chapters.map((c) => c.title)).toEqual(["上卷", "第一章 — 开端", "第二章 … 转折"]);
    // Self-closing XHTML non-void `<a id="c1"/>` must never leak into HTML5 as `<a />`
    expect(chapters[1]?.html).not.toContain("<a />");
    expect(chapters[1]?.html).toContain("正文第一段");
    expect(chapters[2]?.html).toContain("正文第二段");
    expect(sanitizeEpubHtml('<p><a id="x"/>hello<div class="sp"/></p>')).toBe("<p>hello</p>");
  });

  it("splits TXT and Markdown files into chapters with clean HTML", () => {
    const txt = enc(
      "序言\n\n这是开篇说明。\n\n第一章 黎明\n\n天色渐亮。\n\n第二章 远行\n\n踏上归途。",
    );
    const txtChapters = splitTextBook(txt, { isMarkdown: false });
    expect(txtChapters.map((c) => c.title)).toEqual(["序言", "第一章 黎明", "第二章 远行"]);
    expect(txtChapters[1]?.html).toContain("<p>天色渐亮。</p>");

    const md = enc("# 第一节 起风\n\n> 引文\n\n正文 **加粗**。\n\n# 第二节 落雨\n\n继续叙述。");
    const mdChapters = splitTextBook(md, { isMarkdown: true });
    expect(mdChapters.map((c) => c.title)).toEqual(["第一节 起风", "第二节 落雨"]);
    expect(mdChapters[0]?.html).toContain("<strong>加粗</strong>");
  });

  it("supports admin chapter rename, move, merge_prev, and delete safely", async () => {
    const adminId = await seedUser(db.client, { role: "admin" });
    const bookId = await seedReadingBook(db.client, {
      slug: "chap-edit-book",
      title: "章节编辑测试",
      uploadedById: adminId,
      status: "active",
    });
    const ch1 = await insertReadingChapter(db.client, {
      id: "ce-ch1",
      bookId,
      chapterIndex: 1,
      title: "多余封面",
      sanitizedHtml: "<p>封面</p>",
    });
    const ch2 = await insertReadingChapter(db.client, {
      id: "ce-ch2",
      bookId,
      chapterIndex: 2,
      title: "第一章",
      sanitizedHtml: "<p>正文甲</p>",
    });
    const ch3 = await insertReadingChapter(db.client, {
      id: "ce-ch3",
      bookId,
      chapterIndex: 3,
      title: "碎节",
      sanitizedHtml: "<p>正文乙</p>",
    });

    const del = await mutateAdminReadingChapter(db.client, adminId, "chap-edit-book", {
      action: "delete",
      chapterId: ch1,
    });
    expect(del.ok).toBe(true);
    if (del.ok)
      expect(del.chapters.map((c) => [c.chapterIndex, c.title])).toEqual([
        [1, "第一章"],
        [2, "碎节"],
      ]);

    const merged = await mutateAdminReadingChapter(db.client, adminId, "chap-edit-book", {
      action: "merge_prev",
      chapterId: ch3,
    });
    expect(merged.ok).toBe(true);
    if (merged.ok) expect(merged.totalChapters).toBe(1);

    const renamed = await mutateAdminReadingChapter(db.client, adminId, "chap-edit-book", {
      action: "rename",
      chapterId: ch2,
      title: "第一章 · 修订",
    });
    expect(renamed.ok).toBe(true);
    const list = await listAdminReadingChapters(db.client, "chap-edit-book");
    expect(list?.[0]?.title).toBe("第一章 · 修订");
  });
});

describe("Issue 6: Book page recent bubbles with spoiler fold & on-demand reveal", () => {
  it("folds spoiler chapters on initial load and reveals a single bubble on demand", async () => {
    const adminId = await seedUser(db.client, { role: "admin" });
    const memberId = await seedUser(db.client, { role: "member", username: "reader1" });
    const bookId = await seedReadingBook(db.client, {
      slug: "spoiler-recent",
      title: "防剧透测试书",
      uploadedById: adminId,
      status: "active",
    });
    const ch1 = await insertReadingChapter(db.client, {
      id: "sp-ch1",
      bookId,
      chapterIndex: 1,
      title: "一",
    });
    const ch3 = await insertReadingChapter(db.client, {
      id: "sp-ch3",
      bookId,
      chapterIndex: 3,
      title: "三",
    });
    await insertReadingEnrollment(db.client, {
      bookId,
      userId: memberId,
      lastChapterIndex: 1,
      spoilerLockEnabled: 1,
    });
    await db.client.execute({
      sql: `INSERT INTO margin_bubbles
              (id, target_type, target_id, user_id, author_id, display_name, visibility,
               paragraph_index, char_offset_start, char_offset_end, quote_exact, quote_prefix, quote_suffix,
               note_text, created_at, updated_at)
            VALUES (?, 'book_chapter', ?, ?, NULL, '读友A', 'co_reading_shared', 0, 0, 5, '第一章句', '', '', '第一章批', '2026-12-15T00:00:00.000Z', '2026-12-15T00:00:00.000Z'),
                   (?, 'book_chapter', ?, ?, NULL, '读友B', 'co_reading_shared', 0, 0, 5, '第三章剧透句', '', '', '第三章剧透批', '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z')`,
      args: ["b-ch1", ch1, adminId, "b-ch3", ch3, adminId],
    });

    expect(await loadRecentBookBubbles(db.client, null, "spoiler-recent")).toBeNull();

    const recent = await loadRecentBookBubbles(db.client, memberId, "spoiler-recent");
    expect(recent).toHaveLength(2);
    expect(recent?.[0]).toMatchObject({
      bubbleRef: "b-ch3",
      isSpoilerFolded: true,
      quoteExact: null,
      noteText: null,
    });
    expect(recent?.[1]).toMatchObject({
      bubbleRef: "b-ch1",
      isSpoilerFolded: false,
      quoteExact: "第一章句",
      noteText: "第一章批",
    });

    const revealed = await loadSingleBookBubbleReveal(
      db.client,
      memberId,
      "spoiler-recent",
      "b-ch3",
    );
    expect(revealed).toEqual({ ok: true, quoteExact: "第三章剧透句", noteText: "第三章剧透批" });
  });
});

describe("Issues 4 & 8: Strict intake/review toggles & multi-round special event merging + advancement", () => {
  it("enforces intake_open and review_open even for admin accounts on ordinary entry points", async () => {
    const adminId = await seedUser(db.client, { role: "admin" });
    await seedAuthor(db.client, {
      slug: "admin-pen",
      displayName: "管理笔名",
      claimedByUserId: adminId,
    });
    const eventId = await seedEvent(db.client, { slug: "strict-toggle", status: "writing" });
    await seedTrack(db.client, { eventId, slug: "main", name: "主赛道" });

    // Close both intake and review explicitly
    const closedIntake = await setEventIntake(db.client, {
      actorId: adminId,
      eventSlug: "strict-toggle",
      enabled: false,
      expectedVersion: 1,
    });
    expect(closedIntake.ok).toBe(true);
    const closedReview = await setEventReview(db.client, {
      actorId: adminId,
      eventSlug: "strict-toggle",
      enabled: false,
      expectedVersion: 2,
    });
    expect(closedReview.ok).toBe(true);

    // Admin submitting through ordinary publish path is blocked by intake_open=0
    const submitAttempt = await publishWork(db.client, {
      actorId: adminId,
      existingWorkId: null,
      payload: {
        title: "管理投稿测试",
        subtitleHook: "",
        motifTag: "",
        structureMode: "single",
        contentDocJson: null,
        contentHtml: "<p>正文</p>",
        rawCustomCss: "",
        layoutPreset: "classic_book",
        typographyConfig: workTypographyConfigSchema.parse({}),
        colorSchemePolicy: "follow_site",
        visibility: "published",
        allowRobotsIndex: false,
        authorSlugs: [],
        bylines: [{ penName: "管理笔名" }],
        submissions: [{ eventSlug: "strict-toggle", trackSlug: "main" }],
        isMilestone: false,
        changeNote: "",
      },
    });
    expect(submitAttempt).toMatchObject({ ok: false, code: "event_closed" });

    // Admin review view reports canWriteReview=false and new review creation is blocked
    const reviewView = await getReviewEventView(db.client, {
      eventSlug: "strict-toggle",
      actorId: adminId,
    });
    expect(reviewView?.viewerState?.canWriteReview).toBe(false);
    const newReview = await upsertReview(db.client, adminId, {
      eventSlug: "strict-toggle",
      trackSlug: "main",
      workSlug: null,
      judgeDisplayName: "评委甲",
      bindPublicJudgeProfile: false,
      bodyMarkdown: "测试评议",
      passVote: null,
      citations: [],
    });
    expect(newReview).toMatchObject({ ok: false, code: "event_closed" });
  });

  it("merges archived multi-round special events (like PawlkMon Go) into one volume with rounds, tracks, and advancement", async () => {
    const adminId = await seedUser(db.client, { role: "admin" });
    const authorId = await seedAuthor(db.client, {
      slug: "pgo-author",
      displayName: "参赛作者",
      claimedByUserId: adminId,
    });

    const r1 = await createEvent(db.client, adminId, {
      slug: "pawlkmon-r1",
      title: "PawlkMon Go",
      category: "special_event",
      editionNumber: null,
      roundCode: "一轮",
      status: "writing",
      acceptingSubmissions: true,
      reviewOpen: true,
      parentEventSlug: null,
      requireSubmissionAudit: false,
      enablePassTicket: true,
      capabilities: {
        visibilityMode: "public_signed",
        allowOfflineKeywordsDisplay: false,
        talkSummaryThreadId: null,
      },
      manifestoMarkdown: "",
      writingDeadlineAt: null,
      reviewDeadlineAt: null,
      emblemAssetKey: "vermilion",
      coverNumeral: "PGo",
      tracks: [{ slug: "group-a", name: "A组", trackVariant: "special" }],
    });
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;

    const r2 = await createEvent(db.client, adminId, {
      slug: "pawlkmon-r2",
      title: "PawlkMon Go",
      category: "special_event",
      editionNumber: null,
      roundCode: "二轮",
      status: "writing",
      acceptingSubmissions: true,
      reviewOpen: true,
      parentEventSlug: "pawlkmon-r1",
      requireSubmissionAudit: false,
      enablePassTicket: true,
      capabilities: {
        visibilityMode: "public_signed",
        allowOfflineKeywordsDisplay: false,
        talkSummaryThreadId: null,
      },
      manifestoMarkdown: "",
      writingDeadlineAt: null,
      reviewDeadlineAt: null,
      emblemAssetKey: "vermilion",
      coverNumeral: "Pujika",
      tracks: [{ slug: "group-b", name: "B组", trackVariant: "special" }],
    });
    expect(r2.ok).toBe(true);
    if (!r2.ok) return;

    const r1TrackId = String(
      (
        await db.client.execute({
          sql: "SELECT id FROM event_tracks WHERE event_id = ?",
          args: [r1.eventId],
        })
      ).rows[0]?.["id"],
    );
    const r2TrackId = String(
      (
        await db.client.execute({
          sql: "SELECT id FROM event_tracks WHERE event_id = ?",
          args: [r2.eventId],
        })
      ).rows[0]?.["id"],
    );

    const w1 = await seedWork(db.client, {
      slug: "pgo-work-1",
      title: "一轮作品",
      visibility: "published",
    });
    const w2 = await seedWork(db.client, {
      slug: "pgo-work-2",
      title: "二轮作品",
      visibility: "published",
    });
    await seedWorkAuthor(db.client, { workId: w1, authorId });
    await seedWorkAuthor(db.client, { workId: w2, authorId });
    const sub1 = await seedSubmission(db.client, {
      eventId: r1.eventId,
      trackId: r1TrackId,
      workId: w1,
    });
    await seedSubmission(db.client, { eventId: r2.eventId, trackId: r2TrackId, workId: w2 });

    const sealed = await seedWork(db.client, {
      slug: "pgo-legacy",
      visibility: "submitted_sealed",
    });
    await seedWorkAuthor(db.client, { workId: sealed, authorId });
    await seedSubmission(db.client, { eventId: r2.eventId, trackId: r2TrackId, workId: sealed });

    // Confirm advancement on round 1 submission
    const adv = await decideSubmission(db.client, adminId, {
      eventSlug: "pawlkmon-r1",
      submissionId: sub1,
      advancementStatus: "finalist",
      manualResultLabel: "晋级二轮",
    });
    expect(adv.ok).toBe(true);

    // Archive both rounds
    expect(
      (
        await archiveEvent(db.client, {
          actorId: adminId,
          eventSlug: "pawlkmon-r1",
          expectedVersion: 1,
        })
      ).ok,
    ).toBe(true);
    expect(
      (
        await archiveEvent(db.client, {
          actorId: adminId,
          eventSlug: "pawlkmon-r2",
          expectedVersion: 1,
        })
      ).ok,
    ).toBe(true);

    // Merged volume must contain both rounds, their tracks, and advancement metadata!
    const mergedVolume = await getEventVolumeView(db.client, { eventSlug: "pawlkmon-r1" });
    expect(mergedVolume?.sections.map((s) => s.title)).toEqual(["一轮·A组", "二轮·B组"]);
    expect(mergedVolume?.sections[1]?.entries).toHaveLength(1);
    expect(mergedVolume?.sections[1]?.entries[0]).toMatchObject({ slug: "pgo-work-2" });
    const legacy = await db.client.execute({
      sql: "SELECT slug, visibility FROM works WHERE id=?",
      args: [sealed],
    });
    expect(legacy.rows[0]).toMatchObject({ slug: "pgo-legacy", visibility: "submitted_sealed" });
    const firstEntry = mergedVolume?.sections[0]?.entries[0];
    expect(firstEntry && !("kind" in firstEntry) ? firstEntry : null).toMatchObject({
      slug: "pgo-work-1",
      isFinalist: true,
      advancementStatus: "finalist",
      manualResultLabel: "晋级二轮",
    });

    // Updating round 2 via updateEvent preserves parent linkage cleanly
    const updated = await updateEvent(db.client, adminId, {
      eventId: r2.eventId,
      expectedVersion: 2,
      slug: "pawlkmon-r2",
      title: "PawlkMon Go",
      category: "special_event",
      editionNumber: null,
      roundCode: "二轮",
      status: "archived",
      parentEventSlug: "pawlkmon-r1",
      requireSubmissionAudit: false,
      enablePassTicket: true,
      capabilities: {
        visibilityMode: "public_signed",
        allowOfflineKeywordsDisplay: false,
        talkSummaryThreadId: null,
      },
      manifestoMarkdown: "",
      writingDeadlineAt: null,
      reviewDeadlineAt: null,
      emblemAssetKey: "vermilion",
      coverNumeral: "Pujika",
    });
    expect(updated.ok).toBe(true);
  });
});

describe("Issue 7: FOLIOS multi-chapter work authoring and publishing", () => {
  it("saves multi-chapter drafts and publishes multi-chapter works atomically with chapters and word counts", async () => {
    const userId = await seedUser(db.client, { role: "member", username: "novelist" });
    const basePayload = {
      title: "长篇测试",
      subtitleHook: "卷首引言",
      motifTag: "长篇",
      structureMode: "multi_chapter" as const,
      contentDocJson: null,
      contentHtml: "",
      rawCustomCss: "",
      layoutPreset: "classic_book" as const,
      typographyConfig: workTypographyConfigSchema.parse({}),
      colorSchemePolicy: "follow_site" as const,
      allowRobotsIndex: false,
      authorSlugs: [],
      bylines: [{ penName: "长篇作者" }],
      folioListed: true,
      folioStatus: "serializing" as const,
      isMilestone: false,
      changeNote: "",
    };

    // 1. Save as draft with all draft chapters (must NOT fail with chapters_required)
    const draftRes = await publishWork(db.client, {
      actorId: userId,
      existingWorkId: null,
      payload: {
        ...basePayload,
        visibility: "draft",
        bylines: [],
        chapters: [
          {
            title: "第一章 启程",
            contentHtml: "<p>一二三四五</p>",
            contentDocJson: null,
            visibility: "draft",
          },
        ],
      },
    });
    expect(draftRes.ok).toBe(true);
    if (!draftRes.ok) return;
    expect(draftRes.result.chapters).toHaveLength(1);

    // 2. Publish with 2 chapters (1 published, 1 draft)
    const ch1Id = draftRes.result.chapters?.[0]?.id;
    const pubRes = await publishWork(db.client, {
      actorId: userId,
      existingWorkId: draftRes.workId,
      payload: {
        ...basePayload,
        expectedVersion: draftRes.result.version,
        visibility: "published",
        chapters: [
          {
            id: ch1Id,
            title: "第一章 启程",
            contentHtml: "<p>这是第一章正文内容。</p>",
            contentDocJson: null,
            visibility: "published",
          },
          {
            title: "第二章 远方",
            contentHtml: "<p>这是第二章草稿。</p>",
            contentDocJson: null,
            visibility: "draft",
          },
        ],
      },
    });
    expect(pubRes.ok).toBe(true);
    if (!pubRes.ok) return;
    expect(pubRes.result.chapters).toHaveLength(2);
    expect(pubRes.result.chapters?.[0]?.id).toBe(ch1Id);

    const stored = await db.client.execute({
      sql: "SELECT word_count, toc_json FROM works WHERE id = ?",
      args: [draftRes.workId],
    });
    expect(Number(stored.rows[0]?.["word_count"])).toBeGreaterThan(0);
    expect(String(stored.rows[0]?.["toc_json"])).toContain("第一章 启程");
    expect(String(stored.rows[0]?.["toc_json"])).not.toContain("第二章 远方");
  });
});
