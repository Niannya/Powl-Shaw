import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CHAPTER_NOTE_PARAGRAPH_INDEX, type UpsertReadingEssayInput } from "@powlshaw/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { splitEpub } from "../../apps/web/src/lib/server/epub-splitter";
import { hashSessionToken, type SessionActor } from "../../apps/web/src/server/auth/session";
import { resolveBookMedia } from "../../apps/web/src/server/media/access";
import { hashInboxRssToken, renderInboxRss } from "../../apps/web/src/server/notifications/rss";
import { evaluateGate } from "../../apps/web/src/server/proxy/gate";
import { searchPublicGroups } from "../../apps/web/src/server/queries/search";
import { listMarginBubbles } from "../../apps/web/src/server/reading/bubble-queries";
import {
  addMarginBubbleReply,
  toggleMarginBubbleReaction,
} from "../../apps/web/src/server/reading/bubbles";
import { syncReadingProgress } from "../../apps/web/src/server/reading/enroll";
import {
  listPublicReadingEssays,
  upsertReadingEssay,
} from "../../apps/web/src/server/reading/essays";
import { loadReadingWorkbench } from "../../apps/web/src/server/reading/workbench";
import { LocalStorageProvider } from "../../apps/web/src/server/storage/local-storage";
import { createUploadJob } from "../../apps/web/src/server/uploads/jobs";
import { processUploadJob } from "../../apps/web/src/server/uploads/pipeline";
import type { DatabaseHandle, LibsqlClient } from "../../packages/db/src/client";
import fixture from "../fixtures/sol-redteam-p5.json";
import {
  createP2Database,
  isoAt,
  P2_NOW,
  seedAuthor,
  seedReadingBook,
  seedReadingEssay,
  seedSession,
  seedUser,
  seedWork,
} from "../helpers/p2-db";

const { epub, bookSlug, lockedIndex, searchWord, searchCharacter } = fixture;
const frontier = lockedIndex - 1;
const requestTime = new Date(isoAt(60_000));
const webRequire = createRequire(new URL("../../apps/web/package.json", import.meta.url));
const { zipSync } = webRequire("fflate") as {
  zipSync(entries: Record<string, Uint8Array>, options: { level: 0 }): Uint8Array;
};

function sampleEpub(options: { drm?: boolean; encoded?: boolean; images?: string } = {}) {
  const encode = options.encoded ? encodeURIComponent : (value: string) => value;
  const raw = {
    mimetype: "application/epub+zip",
    "META-INF/container.xml": epub.container,
    "OPS/content.opf": epub.package,
    "OPS/contents.xhtml": epub.body.replace("{{images}}", options.images ?? ""),
    "OPS/nav.xhtml": `<nav epub:type="toc"><a href="contents.xhtml#${encode("首章")}">第一章</a><a href="contents.xhtml#${encode("次章")}">第二章</a></nav>`,
    ...(options.drm ? { "META-INF/encryption.xml": "<encryption/>" } : {}),
  };
  return zipSync(
    {
      ...Object.fromEntries(Object.entries(raw).map(([path, value]) => [path, Buffer.from(value)])),
      "OPS/images/white page.png": Buffer.from(epub.pngBase64, "base64"),
    },
    { level: 0 },
  );
}

let db: DatabaseHandle;
beforeEach(async () => {
  db = await createP2Database();
});
afterEach(() => db?.client.close());

async function withBookUpload<T>(
  verify: (
    bookId: string,
    admin: string,
    upload: (bytes: Uint8Array) => Promise<void>,
  ) => Promise<T>,
): Promise<T> {
  const admin = await seedUser(db.client, { role: "admin" });
  const bookId = await seedReadingBook(db.client, { slug: bookSlug, uploadedById: admin });
  const root = await mkdtemp(join(tmpdir(), "powlshaw-sol-p5-media-"));
  const storage = new LocalStorageProvider(root, randomUUID());
  try {
    return await verify(bookId, admin, async (bytes) => {
      const job = await createUploadJob(db.client, {
        uploaderUserId: admin,
        purpose: "reading_book",
        targetEntityId: bookId,
        expectedMime: "application/epub+zip",
        declaredBytes: bytes.byteLength,
      });
      await storage.putObject("staging", job.stagingKey, bytes, {
        contentType: "application/epub+zip",
      });
      expect(await processUploadJob(job.jobId, { client: db.client, storage })).toMatchObject({
        status: "committed",
      });
      expect(await storage.getObject("staging", job.stagingKey)).toBeNull();
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function seedBubble(
  client: LibsqlClient,
  userId: string,
  chapterId: string,
  chapterNote = true,
) {
  const id = randomUUID();
  await client.execute({
    sql: `INSERT INTO margin_bubbles
            (id, target_type, target_id, user_id, display_name, quote_exact, paragraph_index,
             char_offset_end, note_text, created_at, updated_at)
          VALUES (?, 'book_chapter', ?, ?, 'Reader', ?, ?, ?, ?, ?, ?)`,
    args: [
      id,
      chapterId,
      userId,
      chapterNote ? "" : "夜读正文",
      chapterNote ? CHAPTER_NOTE_PARAGRAPH_INDEX : 0,
      chapterNote ? 0 : 4,
      chapterNote ? "整章总批" : "段内随笔",
      P2_NOW,
      P2_NOW,
    ],
  });
  return id;
}

async function seedMember(username: string): Promise<SessionActor> {
  const id = await seedUser(db.client, { username, role: "member" });
  return { id, username, role: "member", status: "active" };
}

async function enroll(bookId: string, userId: string, chapterIndex: number) {
  await db.client.execute({
    sql: `INSERT INTO reading_enrollments
            (id, book_id, user_id, last_chapter_index, enrolled_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?)`,
    args: [randomUUID(), bookId, userId, chapterIndex, P2_NOW, P2_NOW],
  });
}

async function sessionFor(actor: SessionActor) {
  const token = `${randomUUID()}${randomUUID()}`;
  await seedSession(db.client, {
    userId: actor.id,
    tokenHash: hashSessionToken(token),
    createdAt: P2_NOW,
    expiresAt: isoAt(3_600_000),
  });
  return token;
}

async function seedReading() {
  const { client } = db;
  const admin = await seedUser(client, { role: "admin" });
  const slow = await seedMember("slow-reader");
  const visitor = await seedMember("unenrolled-reader");
  const bookId = await seedReadingBook(client, {
    slug: bookSlug,
    title: "本地测试书目",
    status: "concluded",
    accessMode: "concluded_members_readonly",
    uploadedById: admin,
  });
  await enroll(bookId, slow.id, frontier);
  await client.execute({
    sql: "UPDATE reading_books SET total_chapters = ? WHERE id = ?",
    args: [lockedIndex, bookId],
  });
  const chapterId = (index: number) => `${bookId}:${index}`;
  for (let index = 1; index <= lockedIndex; index += 1) {
    await client.execute({
      sql: `INSERT INTO reading_chapters (id, book_id, chapter_index, title, sanitized_html, word_count)
            VALUES (?, ?, ?, ?, ?, 12)`,
      args: [chapterId(index), bookId, index, `第${index}章`, `<p>正文第${index}章</p>`],
    });
  }
  const fileName = `${randomUUID()}.webp`;
  await client.execute({
    sql: `INSERT INTO media_assets (id, owner_type, owner_id, file_name, storage_key, mime_type,
             byte_size, sha256, scope, chapter_index, status, uploaded_by_user_id, created_at, updated_at)
          VALUES (?, 'reading_book', ?, ?, ?, 'image/webp', 12, 'fixture', 'published', ?, 'active', ?, ?, ?)`,
    args: [
      randomUUID(),
      bookId,
      fileName,
      `fixture/${fileName}`,
      lockedIndex,
      admin,
      P2_NOW,
      P2_NOW,
    ],
  });
  const excerpt = `${searchCharacter} ${searchWord}`;
  const index = await client.execute({
    sql: `INSERT INTO search_documents (doc_type, entity_id, visibility_scope, plain_excerpt_text, updated_at)
          VALUES ('book_chapter', ?, 'members_only', ?, ?) RETURNING rowid`,
    args: [chapterId(lockedIndex), excerpt, P2_NOW],
  });
  await client.execute({
    sql: "INSERT INTO search_documents_fts (rowid, body_seg_tokens) VALUES (?, ?)",
    args: [Number(index.rows[0]?.rowid), searchWord],
  });
  const chapterNote = await seedBubble(client, admin, chapterId(lockedIndex));
  const quoteNote = await seedBubble(client, admin, chapterId(lockedIndex), false);
  const readyNote = await seedBubble(client, admin, chapterId(frontier));
  return { admin, bookId, slow, visitor, fileName, chapterNote, quoteNote, readyNote };
}

async function firstByte(actor: SessionActor) {
  return evaluateGate({
    client: db.client,
    pathname: `/reading/${bookSlug}/${lockedIndex}`,
    sessionToken: await sessionFor(actor),
    nowSeconds: Math.floor(requestTime.getTime() / 1_000),
  });
}

const chapterQuery = { bookSlug, chapterIndex: lockedIndex };

async function replyState(bubbleId: string) {
  const state = await db.client.execute({
    sql: `SELECT replies_count AS counter,
                 (SELECT COUNT(*) FROM margin_bubble_replies WHERE bubble_id = b.id) AS replies,
                 (SELECT COUNT(*) FROM notifications WHERE target_type = 'bubble' AND target_id = b.id) AS notices
            FROM margin_bubbles b WHERE b.id = ?`,
    args: [bubbleId],
  });
  return state.rows[0];
}

describe("P5 EPUB import contract", () => {
  it("rejects an EPUB with DRM metadata instead of emitting chapter content", async () => {
    await expect(splitEpub(sampleEpub({ drm: true }))).rejects.toThrow(/DRM.*encryption\.xml/);
  });

  it("splits percent-encoded TOC fragments without mixing chapters and resolves the local image", async () => {
    const chapters = await splitEpub(sampleEpub({ encoded: true, images: epub.images }));
    expect(chapters.map(({ index, title }) => [index, title])).toEqual([
      [1, "第一章"],
      [2, "第二章"],
    ]);
    expect(chapters[0]?.html).toContain("朝读正文");
    expect(chapters[0]?.html).not.toContain("夜读正文");
    expect(chapters[0]?.images).toEqual([]);
    expect(chapters[1]?.html).toContain("夜读正文");
    expect(chapters[1]?.images.map(({ href }) => href)).toContain("OPS/images/white page.png");
  });

  it("stores only chapter-owned illustrations with true intrinsic dimensions on every retained img", async () => {
    await withBookUpload(async (bookId, _admin, upload) => {
      await upload(sampleEpub({ images: epub.images }));
      const assets = await db.client.execute({
        sql: "SELECT file_name, chapter_index, is_bright FROM media_assets WHERE owner_type = 'reading_book' AND owner_id = ?",
        args: [bookId],
      });
      expect(assets.rows).toHaveLength(1);
      expect(assets.rows[0]).toMatchObject({ chapter_index: 2, is_bright: 1 });
      const chapters = await db.client.execute({
        sql: "SELECT sanitized_html FROM reading_chapters WHERE book_id = ? AND chapter_index = 2",
        args: [bookId],
      });
      const imageTags = String(chapters.rows[0]?.sanitized_html).match(/<img\b[^>]*>/gu) ?? [];
      expect(imageTags).toHaveLength(2);
      for (const tag of imageTags) {
        expect(tag).toContain(
          `src="/api/private/media/books/${bookId}/${assets.rows[0]?.file_name}"`,
        );
        expect(tag.match(/\bwidth="\d+"/gu)).toEqual(['width="3"']);
        expect(tag.match(/\bheight="\d+"/gu)).toEqual(['height="2"']);
      }
    });
  });

  it("preserves an existing chapter id and both note kinds on re-import", async () => {
    await withBookUpload(async (bookId, admin, upload) => {
      const chapterIds = async () => {
        const rows = await db.client.execute({
          sql: "SELECT id FROM reading_chapters WHERE book_id = ? ORDER BY chapter_index",
          args: [bookId],
        });
        return rows.rows.map((row) => String(row.id));
      };
      await upload(sampleEpub());
      const original = await chapterIds();
      expect(original).toHaveLength(2);
      const second = original[1]!;
      await seedBubble(db.client, admin, second);
      await seedBubble(db.client, admin, second, false);
      await upload(sampleEpub({ images: epub.images }));
      expect(await chapterIds()).toEqual(original);
      const notes = await db.client.execute({
        sql: "SELECT target_id, paragraph_index FROM margin_bubbles ORDER BY paragraph_index",
      });
      expect(notes.rows).toMatchObject([
        { target_id: second, paragraph_index: CHAPTER_NOTE_PARAGRAPH_INDEX },
        { target_id: second, paragraph_index: 0 },
      ]);
    });
  });
});

describe("P5 D93/D94 chapter visibility", () => {
  it("keeps the first-byte chapter gate and workbench on the enrolled branch", async () => {
    const { slow, visitor } = await seedReading();
    expect(await firstByte(slow)).toMatchObject({
      kind: "pass",
      reason: "reading_enrolled",
      privateNoStore: true,
    });
    expect(await firstByte(visitor)).toMatchObject({ kind: "pass", privateNoStore: true });
    expect(await loadReadingWorkbench(db.client, slow.id, bookSlug, lockedIndex)).toMatchObject({
      ok: true,
      workbench: {
        viewerEnrollment: { canWriteBubbles: true, spoilerLockEnabled: false },
        currentChapter: { chapterIndex: lockedIndex },
      },
    });
    expect(await loadReadingWorkbench(db.client, visitor.id, bookSlug, lockedIndex)).toMatchObject({
      ok: true,
      workbench: {
        viewerEnrollment: { canWriteBubbles: false },
        currentChapter: { chapterIndex: lockedIndex },
      },
    });
  });

  it("allows illustrations for enrolled and concluded read-only viewers, but not guests", async () => {
    const { slow, visitor, bookId, fileName } = await seedReading();
    expect(await resolveBookMedia(db.client, { bookId, fileName, actor: slow })).toMatchObject({
      allow: true,
      fileName,
    });
    expect(await resolveBookMedia(db.client, { bookId, fileName, actor: null })).toEqual({
      allow: false,
      status: 403,
      reason: "forbidden",
    });
    expect(await resolveBookMedia(db.client, { bookId, fileName, actor: visitor })).toMatchObject({
      allow: true,
      fileName,
    });
  });

  it("gates both ordinary bubbles and the whole-chapter sentinel before projecting any notes", async () => {
    const { slow, visitor, chapterNote, quoteNote } = await seedReading();
    expect(await listMarginBubbles(db.client, visitor.id, chapterQuery)).toEqual({
      ok: true,
      bubbles: [],
    });
    expect(await listMarginBubbles(db.client, slow.id, chapterQuery)).toMatchObject({
      ok: true,
      bubbles: [
        { bubbleRef: chapterNote, isChapterNote: true, anchor: { paragraphIndex: -1, exact: "" } },
        { bubbleRef: quoteNote, isChapterNote: false },
      ],
    });
  });

  it("keeps both the FTS and literal search branches on the same visibility rule", async () => {
    const { slow, visitor } = await seedReading();
    for (const query of [searchWord, searchCharacter]) {
      expect((await searchPublicGroups(db.client, slow, query)).book_chapters).toMatchObject([
        { href: `/reading/${bookSlug}#chapter-${lockedIndex}` },
      ]);
      expect((await searchPublicGroups(db.client, null, query)).book_chapters).toEqual([]);
      expect((await searchPublicGroups(db.client, visitor, query)).book_chapters).toMatchObject([
        { href: `/reading/${bookSlug}#chapter-${lockedIndex}` },
      ]);
    }
  });

  it("withdraws chapter, media, both bubble types, search and essays in the first read after takedown", async () => {
    const { visitor, bookId, fileName, admin } = await seedReading();
    const authorId = await seedAuthor(db.client, { claimedByUserId: admin });
    await seedReadingEssay(db.client, { bookId, authorId });
    expect(await listPublicReadingEssays(db.client, bookSlug)).toHaveLength(1);
    const token = await sessionFor(visitor);
    await db.client.execute({
      sql: "UPDATE reading_books SET status = 'taken_down', taken_down_at = ? WHERE id = ?",
      args: [requestTime.toISOString(), bookId],
    });
    const [page, workbench, media, bubbles, search, essays] = await Promise.all([
      evaluateGate({
        client: db.client,
        pathname: `/reading/${bookSlug}/${lockedIndex}`,
        sessionToken: token,
        nowSeconds: Math.floor(requestTime.getTime() / 1_000),
      }),
      loadReadingWorkbench(db.client, visitor.id, bookSlug, lockedIndex),
      resolveBookMedia(db.client, { bookId, fileName, actor: visitor }),
      listMarginBubbles(db.client, visitor.id, chapterQuery),
      searchPublicGroups(db.client, visitor, searchWord),
      listPublicReadingEssays(db.client, bookSlug),
    ]);
    expect(page).toMatchObject({ kind: "rewrite", status: 403, privateNoStore: true });
    expect(workbench).toEqual({ ok: false, reason: "not_found" });
    expect(media).toEqual({ allow: false, status: 404, reason: "not_found" });
    expect(bubbles).toMatchObject({ ok: false, status: 404, code: "taken_down" });
    expect(search.book_chapters).toEqual([]);
    expect(essays).toEqual([]);
  });
});

describe("P5 merge and contribution integrity", () => {
  it("unions disjoint offline writes and never rewinds the frontier on late beacons", async () => {
    const { slow } = await seedReading();
    const progress = (index: number, scroll: number, completed: number[], recordedAt: string) =>
      syncReadingProgress(
        db.client,
        slow.id,
        {
          bookSlug,
          lastChapterIndex: index,
          lastScrollParagraph: scroll,
          completedChapterIndices: completed,
          clientRecordedAt: recordedAt,
        },
        requestTime,
      );
    expect(await progress(4, 36, [4], isoAt(3_000))).toMatchObject({
      ok: true,
      lastChapterIndex: 4,
    });
    const merged = await Promise.all([
      progress(1, 1, [1], isoAt(1_000)),
      progress(3, 5, [3], isoAt(2_000)),
      progress(2, 10, [2], isoAt(2_500)),
    ]);
    expect(merged).toEqual(
      Array(3).fill(
        expect.objectContaining({ ok: true, lastChapterIndex: 4, lastScrollParagraph: 36 }),
      ),
    );
    expect(await progress(4, 2, [], isoAt(2_000))).toMatchObject({
      ok: true,
      lastChapterIndex: 4,
      lastScrollParagraph: 36,
      completedChapterIndices: [1, 2, 3, 4],
    });
  });

  it("allows exactly 1000 quoted characters and rejects 1001, including nested quotations", async () => {
    const { slow } = await seedReading();
    await seedAuthor(db.client, { slug: "essay-pen", claimedByUserId: slow.id });
    const input: UpsertReadingEssayInput = {
      bookSlug,
      authorSlug: "essay-pen",
      title: "原版读评",
      contentDocJson: "{}",
      contentHtml: `<blockquote><p>${"读".repeat(500)}</p><blockquote><p>${"书".repeat(499)}</p></blockquote><p>末</p></blockquote>`,
      quotedOriginalWordsCount: 0,
      hasSpoilerWarning: false,
      maxSpoilerChapterIndex: null,
      visibility: "public",
    };
    expect(await upsertReadingEssay(db.client, slow.id, input)).toMatchObject({ ok: true });
    expect(
      await upsertReadingEssay(db.client, slow.id, {
        ...input,
        title: "超额读评",
        contentHtml: input.contentHtml.replace("<p>末", "<p>篇末"),
      }),
    ).toEqual({ ok: false, code: "quote_limit_exceeded", status: 400 });
    expect(await listPublicReadingEssays(db.client, bookSlug)).toMatchObject([
      { title: input.title },
    ]);
  });

  it("commits all 20 concurrent replies including their counters and recipient notices", async () => {
    const { slow, readyNote } = await seedReading();
    const replies = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        addMarginBubbleReply(db.client, slow.id, readyNote, `第${index + 1}条回应`, requestTime),
      ),
    );
    expect(replies.every(({ ok }) => ok)).toBe(true);
    expect(new Set(replies.flatMap((reply) => (reply.ok ? [reply.replyRef] : []))).size).toBe(20);
    expect(
      replies.flatMap((reply) => (reply.ok ? [reply.repliesCount] : [])).sort((a, b) => a - b),
    ).toEqual(Array.from({ length: 20 }, (_, index) => index + 1));
    expect(await replyState(readyNote)).toMatchObject({ counter: 20, replies: 20, notices: 20 });
  });

  it("rolls back the reply and counter if the notification write fails", async () => {
    const { slow, readyNote } = await seedReading();
    await db.client.execute(`CREATE TRIGGER fixture_notification_write_fault
      BEFORE INSERT ON notifications BEGIN SELECT RAISE(ABORT, 'fixture notification unavailable'); END`);
    await expect(
      addMarginBubbleReply(db.client, slow.id, readyNote, "回应必须完整提交", requestTime),
    ).rejects.toThrow(/fixture notification unavailable/);
    expect(await replyState(readyNote)).toMatchObject({ counter: 0, replies: 0, notices: 0 });
  });

  it("preserves 20 distinct reactions and returns each write's own count snapshot", async () => {
    const { bookId, readyNote } = await seedReading();
    const members = await Promise.all(
      Array.from({ length: 20 }, (_, index) => seedMember(`reactor-${index}`)),
    );
    await Promise.all(members.map((member) => enroll(bookId, member.id, frontier)));
    const input = { bubbleRef: readyNote, kind: "agree", action: "add" } as const;
    const results = await Promise.all(
      members.map((member) => toggleMarginBubbleReaction(db.client, member.id, input, requestTime)),
    );
    expect(results.every((result) => result.ok && result.added)).toBe(true);
    expect(
      results.flatMap((result) => (result.ok ? [result.agreeCount] : [])).sort((a, b) => a - b),
    ).toEqual(Array.from({ length: 20 }, (_, index) => index + 1));
    expect(
      await toggleMarginBubbleReaction(db.client, members[0]!.id, input, requestTime),
    ).toMatchObject({ ok: true, added: false, agreeCount: 20 });
    const stored = await db.client.execute({
      sql: "SELECT COUNT(*) AS n FROM margin_bubble_reactions WHERE bubble_id = ? AND kind = 'agree'",
      args: [readyNote],
    });
    expect(stored.rows[0]?.n).toBe(20);
  });
});

it("limits an isolated pen name RSS feed to its eligible notifications", async () => {
  const token = `${randomUUID()}${randomUUID()}`;
  const primary = await seedMember("main-private-account");
  const authorId = await seedAuthor(db.client, {
    claimedByUserId: primary.id,
    slug: "isolated-pen",
    displayName: "独立署名",
    linkVisibility: "strictly_isolated",
    inboxRssTokenHash: hashInboxRssToken(token),
  });
  const publicWork = await seedWork(db.client, { visibility: "published" });
  const privateWork = await seedWork(db.client, { visibility: "members_only" });
  for (const [target, recipient, excerpt] of [
    [publicWork, authorId, "pen-public-notice"],
    [publicWork, null, "main-account-notice"],
    [privateWork, authorId, "members-only-notice"],
  ] as const) {
    await db.client.execute({
      sql: `INSERT INTO notifications (id, recipient_user_id, recipient_author_id, type, actor_display,
                target_type, target_id, target_url, excerpt, created_at)
            VALUES (?, ?, ?, 'work_commented', '读者', 'work', ?, '/inbox', ?, ?)`,
      args: [randomUUID(), primary.id, recipient, target, excerpt, P2_NOW],
    });
  }
  const rss = await renderInboxRss(db.client, token);
  expect(rss).toContain("独立署名");
  expect(rss).toContain("pen-public-notice");
  expect(rss).not.toContain("main-account-notice");
  expect(rss).not.toContain("main-private-account");
  expect(rss).not.toContain(primary.id);
  expect(rss).not.toContain("members-only-notice");
});
