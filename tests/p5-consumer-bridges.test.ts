import { randomUUID } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DatabaseHandle, LibsqlClient } from "../packages/db/src/client";
import { hashSessionToken } from "../apps/web/src/server/auth/session";
import { randomUrlSafeToken } from "../apps/web/src/server/auth/tokens";
import { getDatabase } from "../apps/web/src/server/db";
import { evaluateGate } from "../apps/web/src/server/proxy/gate";
import {
  listAdminReadingBooks,
  setReadingDeleted,
  takeDownReadingBook,
  upsertReadingBook,
  type AdminReadingBookInput,
} from "../apps/web/src/server/reading/admin";
import { listWorkMarginBubbles } from "../apps/web/src/server/reading/bubble-queries";
import {
  addMarginBubbleReply,
  createMarginBubble,
  toggleMarginBubbleReaction,
  withdrawMarginBubble,
} from "../apps/web/src/server/reading/bubbles";
import {
  loadExpandedReadingEssay,
  loadMyBookEssayWorkspace,
} from "../apps/web/src/server/reading/essays";
import { listPublicReadingBooks } from "../apps/web/src/server/reading/queries";
import { loadPrivateWorkViewerState } from "../apps/web/src/server/works/viewer-state";
import {
  GET as adminReadingRoute,
  POST as upsertReadingRoute,
} from "../apps/web/src/app/api/admin/reading/route";
import { POST as takeDownRoute } from "../apps/web/src/app/api/admin/reading/[slug]/take-down/route";
import { GET as essaysRoute } from "../apps/web/src/app/api/reading/[slug]/essays/route";
import {
  createP2Database,
  P2_NOW,
  seedAuthor,
  seedReadingBook,
  seedReadingEssay,
  seedSession,
  seedUser,
  seedWork,
  seedWorkAuthor,
} from "./helpers/p2-db";

vi.mock("../apps/web/src/server/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../apps/web/src/server/db")>()),
  getDatabase: vi.fn(),
}));

const NOW = new Date("2026-12-01T00:00:00.000Z");
const NOW_SECONDS = Math.floor(NOW.getTime() / 1000);
let handle: DatabaseHandle;
let db: LibsqlClient;
let adminId: string;
let memberId: string;
let otherId: string;
let authorId: string;
let bookId: string;
let bookSlug: string;
let workId: string;
let workSlug: string;
let chapterId: string;
let workChapterId: string;

beforeEach(async () => {
  handle = await createP2Database();
  db = handle.client;
  vi.mocked(getDatabase).mockResolvedValue(handle);
  adminId = await seedUser(db, { role: "admin" });
  memberId = await seedUser(db);
  otherId = await seedUser(db);
  authorId = await seedAuthor(db, { slug: "bridge-author", claimedByUserId: memberId });
  bookSlug = "bridge-book";
  bookId = await seedReadingBook(db, {
    slug: bookSlug,
    uploadedById: adminId,
    accessMode: "enrolled_only",
  });
  await db.execute({
    sql: "UPDATE reading_books SET total_chapters = 2, schedule_weeks_json = ? WHERE id = ?",
    args: [JSON.stringify([{ week: 1, title: "Opening" }]), bookId],
  });
  chapterId = randomUUID();
  await db.execute({
    sql: `INSERT INTO reading_chapters (id, book_id, chapter_index, title, sanitized_html, word_count)
          VALUES (?, ?, 1, 'First', '<p>First</p>', 1)`,
    args: [chapterId, bookId],
  });
  await db.execute({
    sql: `INSERT INTO reading_chapters (id, book_id, chapter_index, title, sanitized_html, word_count)
          VALUES (?, ?, 2, 'Second', '<p>Second</p>', 1)`,
    args: [randomUUID(), bookId],
  });
  workSlug = "bridge-work";
  workId = await seedWork(db, { slug: workSlug, visibility: "published" });
  workChapterId = randomUUID();
  await db.execute({
    sql: `INSERT INTO work_chapters (id, work_id, slug, title, visibility, created_at, updated_at)
          VALUES (?, ?, 'first-chapter', 'First chapter', 'published', ?, ?)`,
    args: [workChapterId, workId, P2_NOW, P2_NOW],
  });
});

afterEach(async () => {
  await handle.client.close();
  vi.clearAllMocks();
});

async function authHeaders(userId: string): Promise<Record<string, string>> {
  const token = randomUrlSafeToken(32);
  await seedSession(db, { userId, tokenHash: hashSessionToken(token) });
  return { cookie: `ps_session=${token}` };
}

async function seedEnrollment(lastChapterIndex = 1, spoilerLock: 0 | 1 = 1): Promise<void> {
  await db.execute({
    sql: `INSERT INTO reading_enrollments
            (id, book_id, user_id, author_id, last_chapter_index, last_scroll_paragraph,
             completed_chapters_json, spoiler_lock_enabled, enrolled_at, updated_at)
          VALUES (?, ?, ?, ?, ?, 0, '[]', ?, ?, ?)`,
    args: [randomUUID(), bookId, memberId, authorId, lastChapterIndex, spoilerLock, P2_NOW, P2_NOW],
  });
}

function bubbleInput(targetType: "work" | "work_chapter", targetRef: string) {
  return {
    targetType,
    targetRef,
    authorSlug: null,
    quoteExact: "quote",
    quotePrefix: "",
    quoteSuffix: "",
    paragraphIndex: 0,
    charOffsetStart: 0,
    charOffsetEnd: 5,
    noteText: "note",
    visibility: "co_reading_shared" as const,
  };
}

function bookInput(overrides: Partial<AdminReadingBookInput> = {}): AdminReadingBookInput {
  return {
    slug: "new-book",
    title: "New book",
    bookAuthor: "Author",
    introMarkdown: "Intro",
    scheduleWeeks: [{ weekNumber: 1, label: "Opening", targetChapterIndex: 1 }],
    status: "recruiting",
    accessMode: "enrolled_only",
    copyrightBasis: "public_domain",
    copyrightNote: "",
    ...overrides,
  };
}

describe("reading proxy consumer bridge", () => {
  it("allows guest overview/essays per V6 00-master §4.3 while chapters and writing stay gated", async () => {
    expect(
      await evaluateGate({
        client: db,
        pathname: "/reading",
        sessionToken: null,
        nowSeconds: NOW_SECONDS,
      }),
    ).toMatchObject({ kind: "pass", reason: "reading_index" });
    for (const pathname of [`/reading/${bookSlug}`, `/reading/${bookSlug}/essays`]) {
      const guest = await evaluateGate({
        client: db,
        pathname,
        sessionToken: null,
        nowSeconds: NOW_SECONDS,
      });
      expect(guest).toMatchObject({ kind: "pass", reason: "reading_overview" });
    }
    const guestChapter = await evaluateGate({
      client: db,
      pathname: `/reading/${bookSlug}/1`,
      sessionToken: null,
      nowSeconds: NOW_SECONDS,
    });
    expect(guestChapter).toMatchObject({ kind: "rewrite", status: 403 });
    const guestNewEssay = await evaluateGate({
      client: db,
      pathname: `/reading/${bookSlug}/essays/new`,
      sessionToken: null,
      nowSeconds: NOW_SECONDS,
    });
    expect(guestNewEssay).toMatchObject({
      kind: "redirect",
      location: expect.stringContaining("/login"),
    });
    const token = randomUrlSafeToken(32);
    await seedSession(db, { userId: memberId, tokenHash: hashSessionToken(token) });
    for (const pathname of [
      `/reading/${bookSlug}`,
      `/reading/${bookSlug}/essays`,
      `/reading/${bookSlug}/essays/id`,
    ]) {
      const decision = await evaluateGate({
        client: db,
        pathname,
        sessionToken: token,
        nowSeconds: NOW_SECONDS,
      });
      expect(decision).toMatchObject({ kind: "pass", reason: "reading_overview" });
    }
    const locked = await evaluateGate({
      client: db,
      pathname: `/reading/${bookSlug}/1`,
      sessionToken: token,
      nowSeconds: NOW_SECONDS,
    });
    expect(locked).toMatchObject({ kind: "rewrite", status: 403, reason: "reading_not_enrolled" });
    await seedEnrollment(1, 1);
    expect(
      await evaluateGate({
        client: db,
        pathname: `/reading/${bookSlug}/1`,
        sessionToken: token,
        nowSeconds: NOW_SECONDS,
      }),
    ).toMatchObject({ kind: "pass" });
    expect(
      await evaluateGate({
        client: db,
        pathname: `/reading/${bookSlug}/2`,
        sessionToken: token,
        nowSeconds: NOW_SECONDS,
      }),
    ).toMatchObject({ kind: "pass", reason: "reading_enrolled" });
    await db.execute({
      sql: "UPDATE reading_books SET status = 'taken_down' WHERE id = ?",
      args: [bookId],
    });
    for (const pathname of [
      `/reading/${bookSlug}`,
      `/reading/${bookSlug}/essays`,
      `/reading/${bookSlug}/1`,
    ]) {
      expect(
        await evaluateGate({ client: db, pathname, sessionToken: token, nowSeconds: NOW_SECONDS }),
      ).toMatchObject({ kind: "rewrite", status: 403, reason: "reading_book_taken_down" });
    }
  });
});

describe("work margin bubble consumer bridge", () => {
  it.each(["work", "work_chapter"] as const)(
    "round-trips %s by public ref with notification URL",
    async (targetType) => {
      const targetRef = targetType === "work" ? workSlug : `${workSlug}:first-chapter`;
      const created = await createMarginBubble(
        db,
        memberId,
        bubbleInput(targetType, targetRef),
        NOW,
      );
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      const targetId = targetType === "work" ? workId : workChapterId;
      const list = await listWorkMarginBubbles(db, otherId, targetType, targetId);
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({
        bubbleRef: created.bubbleRef,
        isMine: false,
        noteText: "note",
      });
      expect(JSON.stringify(list)).not.toContain("user_id");
      expect(
        await toggleMarginBubbleReaction(
          db,
          otherId,
          {
            bubbleRef: created.bubbleRef,
            kind: "clever",
            action: "add",
          },
          NOW,
        ),
      ).toMatchObject({ ok: true, cleverCount: 1 });
      expect(
        await addMarginBubbleReply(db, otherId, created.bubbleRef, "reply", NOW),
      ).toMatchObject({
        ok: true,
      });
      const notification = await db.execute({
        sql: "SELECT target_url FROM notifications WHERE type = 'bubble_replied' AND target_id = ?",
        args: [created.bubbleRef],
      });
      expect(notification.rows[0]?.["target_url"]).toBe(
        targetType === "work" ? `/works/${workSlug}` : `/works/${workSlug}/first-chapter`,
      );
      expect(await withdrawMarginBubble(db, memberId, created.bubbleRef)).toMatchObject({
        ok: true,
      });
      expect(
        (await listWorkMarginBubbles(db, otherId, targetType, targetId))[0]?.isWithdrawnPlaceholder,
      ).toBe(true);
    },
  );

  it("returns zero bubbles for draft, pending and sealed work, and for an unpublished chapter", async () => {
    for (const visibility of ["draft", "pending_review", "submitted_sealed"] as const) {
      const id = await seedWork(db, { visibility });
      const ownerAuthor = await seedAuthor(db, { claimedByUserId: memberId });
      await seedWorkAuthor(db, { workId: id, authorId: ownerAuthor });
      const work = await db.execute({ sql: "SELECT slug FROM works WHERE id = ?", args: [id] });
      const state = await loadPrivateWorkViewerState(db, {
        slug: String(work.rows[0]?.["slug"]),
        viewer: { id: memberId, status: "active" },
      });
      expect(state?.bubbles).toEqual([]);
    }
    const state = await loadPrivateWorkViewerState(db, {
      slug: workSlug,
      chapterSlug: "missing",
      viewer: { id: memberId, status: "active" },
    });
    expect(state?.bubbles).toEqual([]);
    await db.execute({ sql: "UPDATE works SET visibility = 'draft' WHERE id = ?", args: [workId] });
    expect(await listWorkMarginBubbles(db, otherId, "work", workId)).toEqual([]);
    expect((await createMarginBubble(db, memberId, bubbleInput("work", workSlug), NOW)).ok).toBe(
      false,
    );
  });
});

describe("reading book admin bridge", () => {
  it("validates admin CRUD, legacy schedules and restoration by delegated editors", async () => {
    const input = bookInput();
    expect(await upsertReadingBook(db, memberId, input)).toMatchObject({ ok: false, status: 403 });
    expect(await takeDownReadingBook(db, memberId, bookSlug)).toMatchObject({
      ok: false,
      status: 403,
    });
    expect(await upsertReadingBook(db, adminId, bookInput({ slug: "INVALID" }))).toMatchObject({
      ok: false,
      status: 400,
    });
    expect(await upsertReadingBook(db, adminId, input)).toMatchObject({ ok: true });
    expect(
      await upsertReadingBook(db, adminId, {
        ...input,
        status: "taken_down",
      } as unknown as AdminReadingBookInput),
    ).toMatchObject({ ok: false, status: 400 });
    expect(
      (await listAdminReadingBooks(db)).find((book) => book.slug === input.slug),
    ).toBeDefined();
    expect(
      (await listPublicReadingBooks(db)).find((book) => book.slug === bookSlug)?.scheduleWeeks[0],
    ).toMatchObject({ weekNumber: 1, label: "Opening", targetChapterIndex: 1 });
    await takeDownReadingBook(db, adminId, input.slug, NOW);
    expect((await listPublicReadingBooks(db)).some((book) => book.slug === input.slug)).toBe(false);
    expect((await listAdminReadingBooks(db)).find((book) => book.slug === input.slug)?.status).toBe(
      "taken_down",
    );
    expect(await upsertReadingBook(db, adminId, { ...input, status: "taken_down" })).toMatchObject({
      ok: true,
    });
    expect(await upsertReadingBook(db, adminId, { ...input, createOnly: true })).toMatchObject({
      ok: false,
      code: "slug_taken",
    });
    expect(await setReadingDeleted(db, memberId, input.slug, true)).toMatchObject({
      ok: false,
      status: 403,
    });
    await db.execute({
      sql: "INSERT INTO user_grants(user_id,grant_key,granted_by_id,created_at) VALUES(?,'reading',?,?)",
      args: [memberId, adminId, P2_NOW],
    });
    expect(await setReadingDeleted(db, memberId, input.slug, true)).toMatchObject({ ok: true });
    expect(await upsertReadingBook(db, memberId, input)).toMatchObject({
      ok: false,
      code: "book_deleted",
    });
    expect(await setReadingDeleted(db, memberId, input.slug, false)).toMatchObject({ ok: true });
    expect((await listAdminReadingBooks(db)).find((b) => b.slug === input.slug)?.status).toBe(
      "taken_down",
    );
    expect(await upsertReadingBook(db, memberId, input)).toMatchObject({ ok: true });
    expect((await listPublicReadingBooks(db)).some((b) => b.slug === input.slug)).toBe(true);
    await db.execute("DELETE FROM user_grants WHERE grant_key='reading'");
    expect(await upsertReadingBook(db, memberId, input)).toMatchObject({ ok: false, status: 403 });
  });

  it("atomically removes chapter and essay FTS and blocks essays/bubbles after takedown", async () => {
    await seedEnrollment();
    const essayId = await seedReadingEssay(db, { bookId, authorId, visibility: "public" });
    const bubble = await createMarginBubble(
      db,
      memberId,
      {
        ...bubbleInput("work", workSlug),
        targetType: "book_chapter",
        targetRef: chapterId,
        paragraphIndex: -1,
        quoteExact: "",
        charOffsetStart: 0,
        charOffsetEnd: 0,
      },
      NOW,
    );
    expect(bubble.ok).toBe(true);
    for (const [docType, entityId] of [
      ["book_chapter", chapterId],
      ["essay", essayId],
    ] as const) {
      const inserted = await db.execute({
        sql: `INSERT INTO search_documents (doc_type, entity_id, visibility_scope, updated_at)
              VALUES (?, ?, 'public', ?)`,
        args: [docType, entityId, P2_NOW],
      });
      await db.execute({
        sql: "INSERT INTO search_documents_fts (rowid, body_seg_tokens) VALUES (?, 'bridge')",
        args: [Number(inserted.lastInsertRowid)],
      });
    }
    expect(await takeDownReadingBook(db, adminId, bookSlug, NOW)).toMatchObject({ ok: true });
    expect(
      (await db.execute("SELECT COUNT(*) AS total FROM search_documents_fts")).rows[0]?.["total"],
    ).toBe(0);
    expect(
      (await db.execute("SELECT COUNT(*) AS total FROM search_documents")).rows[0]?.["total"],
    ).toBe(0);
    expect(await loadExpandedReadingEssay(db, memberId, bookSlug, essayId)).toBeNull();
    expect(await loadMyBookEssayWorkspace(db, memberId, bookSlug)).toMatchObject({
      ok: false,
      status: 404,
    });
    expect(
      await addMarginBubbleReply(db, otherId, bubble.ok ? bubble.bubbleRef : "", "reply", NOW),
    ).toMatchObject({ ok: false });
    expect(
      await upsertReadingBook(db, adminId, bookInput({ slug: bookSlug, status: "active" })),
    ).toMatchObject({ ok: true });
    expect(
      (await db.execute("SELECT COUNT(*) AS total FROM search_documents_fts")).rows[0]?.["total"],
    ).toBe(3);
    expect(await setReadingDeleted(db, adminId, bookSlug, true)).toMatchObject({ ok: true });
    expect(await loadExpandedReadingEssay(db, memberId, bookSlug, essayId)).toMatchObject({
      essayRef: essayId,
    });
    expect(await loadExpandedReadingEssay(db, otherId, bookSlug, essayId)).toBeNull();
    expect(await loadExpandedReadingEssay(db, null, bookSlug, essayId)).toBeNull();
    expect(await setReadingDeleted(db, adminId, bookSlug, false)).toMatchObject({ ok: true });
    expect(
      (await db.execute("SELECT COUNT(*) AS total FROM search_documents_fts")).rows[0]?.["total"],
    ).toBe(3);
  });

  it("enforces admin authorization and private no-store on both HTTP routes", async () => {
    const memberHeaders = await authHeaders(memberId);
    expect(
      (
        await adminReadingRoute(
          new Request("http://localhost/api/admin/reading", { headers: memberHeaders }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await upsertReadingRoute(
          new Request("http://localhost/api/admin/reading", {
            method: "POST",
            headers: memberHeaders,
            body: JSON.stringify(bookInput()),
          }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await takeDownRoute(
          new Request("http://localhost/api/admin/reading/x/take-down", {
            method: "POST",
            headers: memberHeaders,
          }),
          { params: Promise.resolve({ slug: "x" }) },
        )
      ).status,
    ).toBe(403);
    const adminHeaders = await authHeaders(adminId);
    const listed = await adminReadingRoute(
      new Request("http://localhost/api/admin/reading", { headers: adminHeaders }),
    );
    expect(listed.status).toBe(200);
    expect(listed.headers.get("cache-control")).toContain("no-store");
    const created = await upsertReadingRoute(
      new Request("http://localhost/api/admin/reading", {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify(bookInput()),
      }),
    );
    expect(created.status).toBe(200);
  });
});

describe("book-scoped essay workspace bridge", () => {
  it("lists only own essays and own highlights across chapters; expands public, members-only and own essays", async () => {
    await seedEnrollment(1, 1);
    const essayId = await seedReadingEssay(db, {
      bookId,
      authorId,
      contentHtml: '<p onclick="evil()">safe</p><script>evil()</script>',
    });
    const privateEssayId = await seedReadingEssay(db, {
      bookId,
      authorId,
      visibility: "members_only",
    });
    const otherAuthor = await seedAuthor(db, { claimedByUserId: otherId });
    await seedReadingEssay(db, { bookId, authorId: otherAuthor, visibility: "public" });
    const mine = await createMarginBubble(
      db,
      memberId,
      {
        ...bubbleInput("work", workSlug),
        targetType: "book_chapter",
        targetRef: chapterId,
      },
      NOW,
    );
    const futureChapter = await db.execute({
      sql: "SELECT id FROM reading_chapters WHERE book_id = ? AND chapter_index = 2",
      args: [bookId],
    });
    const future = await createMarginBubble(
      db,
      memberId,
      {
        ...bubbleInput("work", workSlug),
        targetType: "book_chapter",
        targetRef: String(futureChapter.rows[0]?.["id"]),
      },
      NOW,
    );
    const workspace = await loadMyBookEssayWorkspace(db, memberId, bookSlug);
    expect(workspace.ok).toBe(true);
    if (!workspace.ok) return;
    expect(workspace.myEssays.map((essay) => essay.essayRef).sort()).toEqual(
      [essayId, privateEssayId].sort(),
    );
    expect(workspace.myEssays.find((essay) => essay.essayRef === essayId)?.contentHtml).toBe(
      "<p>safe</p>",
    );
    expect(future.ok).toBe(true);
    expect(workspace.myHighlights).toHaveLength(2);
    expect(workspace.myHighlights).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ bubbleRef: mine.ok ? mine.bubbleRef : "", chapterIndex: 1 }),
        expect.objectContaining({ bubbleRef: future.ok ? future.bubbleRef : "", chapterIndex: 2 }),
      ]),
    );
    expect(JSON.stringify(workspace)).not.toContain("user_id");
    expect(await loadExpandedReadingEssay(db, otherId, bookSlug, essayId)).toMatchObject({
      essayRef: essayId,
    });
    // 07 §4 R4 audit fix: `members_only` means any signed-in member, not the
    // author alone (the route already required a session above).
    expect(await loadExpandedReadingEssay(db, otherId, bookSlug, privateEssayId)).toMatchObject({
      essayRef: privateEssayId,
    });
    expect(await loadExpandedReadingEssay(db, memberId, bookSlug, privateEssayId)).toMatchObject({
      essayRef: privateEssayId,
    });
  });

  it("requires authentication and expands only the requested essay ref", async () => {
    const path = `http://localhost/api/reading/${bookSlug}/essays`;
    expect(
      (await essaysRoute(new Request(path), { params: Promise.resolve({ slug: bookSlug }) }))
        .status,
    ).toBe(401);
    const headers = await authHeaders(memberId);
    const workspace = await essaysRoute(new Request(path, { headers }), {
      params: Promise.resolve({ slug: bookSlug }),
    });
    expect(workspace.status).toBe(200);
    expect(workspace.headers.get("cache-control")).toContain("no-store");
    const essayId = await seedReadingEssay(db, { bookId, authorId, visibility: "public" });
    const expanded = await essaysRoute(new Request(`${path}?essayRef=${essayId}`, { headers }), {
      params: Promise.resolve({ slug: bookSlug }),
    });
    expect(await expanded.json()).toMatchObject({ essayRef: essayId });
    expect(
      (
        await essaysRoute(new Request(`${path}?essayRef=${randomUUID()}`, { headers }), {
          params: Promise.resolve({ slug: bookSlug }),
        })
      ).status,
    ).toBe(404);
  });
});
