import { describe, expect, it } from "vitest";

import { CHAPTER_NOTE_PARAGRAPH_INDEX } from "@powlshaw/contracts";

import {
  addMarginBubbleReply,
  BUBBLE_WRITE_LIMIT,
  createMarginBubble,
  toggleMarginBubbleReaction,
  withdrawMarginBubble,
  WITHDRAWN_BUBBLE_PLACEHOLDER,
} from "../apps/web/src/server/reading/bubbles.js";
import { enrollReadingBook } from "../apps/web/src/server/reading/enroll.js";
import { listMarginBubbles } from "../apps/web/src/server/reading/bubble-queries.js";
import {
  createP2Database,
  isoAt,
  seedAuthor,
  seedReadingBook,
  seedUser,
  seedWork,
} from "./helpers/p2-db.js";

type Db = import("../packages/db/src/client").LibsqlClient;

interface Fixture {
  db: Db;
  ownerId: string;
  readerId: string;
  outsiderId: string;
  authorId: string;
  authorSlug: string;
  bookId: string;
  bookSlug: string;
  chapterId: string;
  outsiderChapterId: string;
  workId: string;
}

const BOOK_SLUG = "co-reading-book";
const LOCKED_SLUG = "concluded-locked-book";

async function seedChapter(
  db: Db,
  bookId: string,
  chapterIndex: number,
  title = `第${chapterIndex}章`,
): Promise<string> {
  const id = `chapter-${bookId}-${chapterIndex}`;
  await db.execute({
    sql: `INSERT INTO reading_chapters (id, book_id, chapter_index, title, sanitized_html, word_count)
          VALUES (?, ?, ?, ?, ?, ?)`,
    args: [id, bookId, chapterIndex, title, "<p>正文</p>", 3],
  });
  return id;
}

async function seedEnrollment(
  db: Db,
  bookId: string,
  userId: string,
  options: { lastChapterIndex?: number; spoilerLock?: 0 | 1 } = {},
): Promise<string> {
  const id = `enrollment-${bookId}-${userId}`;
  await db.execute({
    sql: `INSERT INTO reading_enrollments
            (id, book_id, user_id, author_id, last_chapter_index, last_scroll_paragraph,
             completed_chapters_json, spoiler_lock_enabled, enrolled_at, updated_at)
          VALUES (?, ?, ?, NULL, ?, 0, '[]', ?, ?, ?)`,
    args: [
      id,
      bookId,
      userId,
      options.lastChapterIndex ?? 10,
      options.spoilerLock ?? 1,
      isoAt(),
      isoAt(),
    ],
  });
  return id;
}

async function setup(
  options: { bookStatus?: "active" | "concluded"; accessMode?: string } = {},
): Promise<Fixture> {
  const { client: db } = await createP2Database();
  const ownerId = await seedUser(db, { username: "bubble-owner", profileNickname: "bubble-owner" });
  const readerId = await seedUser(db, {
    username: "bubble-reader",
    profileNickname: "bubble-reader",
  });
  const outsiderId = await seedUser(db, {
    username: "bubble-outsider",
    profileNickname: "bubble-outsider",
  });
  const authorId = await seedAuthor(db, {
    slug: "bubble-pen",
    displayName: "笔名·林",
    claimedByUserId: ownerId,
  });
  const bookId = await seedReadingBook(db, {
    slug: BOOK_SLUG,
    title: "共读书",
    status: options.bookStatus ?? "active",
    accessMode: options.accessMode ?? "enrolled_only",
    uploadedById: ownerId,
  });
  const chapterId = await seedChapter(db, bookId, 1);
  await seedChapter(db, bookId, 2);
  await seedEnrollment(db, bookId, ownerId);
  await seedEnrollment(db, bookId, readerId);

  const lockedId = await seedReadingBook(db, {
    slug: LOCKED_SLUG,
    title: "已完结书",
    status: "concluded",
    accessMode: "enrolled_only",
    uploadedById: ownerId,
  });
  const outsiderChapterId = await seedChapter(db, lockedId, 1);

  const workId = await seedWork(db, {
    slug: "bubble-work",
    title: "作品",
    visibility: "published",
  });

  return {
    db,
    ownerId,
    readerId,
    outsiderId,
    authorId,
    authorSlug: "bubble-pen",
    bookId,
    bookSlug: BOOK_SLUG,
    chapterId,
    outsiderChapterId,
    workId,
  };
}

function chapterBubbleInput(
  chapterId: string,
  overrides: Record<string, unknown> = {},
): Parameters<typeof createMarginBubble>[2] {
  return {
    targetType: "book_chapter",
    targetRef: chapterId,
    authorSlug: null,
    quoteExact: "留白的段落",
    quotePrefix: "",
    quoteSuffix: "",
    paragraphIndex: 3,
    charOffsetStart: 10,
    charOffsetEnd: 15,
    noteText: "这一处停顿很好。",
    visibility: "co_reading_shared",
    ...overrides,
  } as Parameters<typeof createMarginBubble>[2];
}

function chapterNoteInput(
  chapterId: string,
  overrides: Record<string, unknown> = {},
): Parameters<typeof createMarginBubble>[2] {
  return chapterBubbleInput(chapterId, {
    quoteExact: "",
    quotePrefix: "",
    quoteSuffix: "",
    paragraphIndex: CHAPTER_NOTE_PARAGRAPH_INDEX,
    charOffsetStart: 0,
    charOffsetEnd: 0,
    noteText: "整章读完，结构像一次退潮。",
    ...overrides,
  });
}

async function countNotifications(db: Db, userId: string): Promise<number> {
  const result = await db.execute({
    sql: "SELECT COUNT(*) AS count FROM notifications WHERE recipient_user_id = ? AND type = 'bubble_replied'",
    args: [userId],
  });
  return Number(result.rows[0]?.["count"] ?? 0);
}

async function bubbleRow(db: Db, id: string): Promise<Record<string, unknown> | undefined> {
  const result = await db.execute({ sql: "SELECT * FROM margin_bubbles WHERE id = ?", args: [id] });
  return result.rows[0];
}

describe("P5.3 margin bubbles — chapter note sentinel", () => {
  it("creates a whole-chapter note with the -1 sentinel and flags it on read", async () => {
    const fx = await setup();
    const created = await createMarginBubble(
      fx.db,
      fx.ownerId,
      chapterNoteInput(fx.chapterId),
      new Date(isoAt()),
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.isChapterNote).toBe(true);

    const list = await listMarginBubbles(fx.db, fx.ownerId, {
      bookSlug: fx.bookSlug,
      chapterIndex: 1,
    });
    expect(list.ok).toBe(true);
    if (!list.ok) return;
    expect(list.bubbles).toHaveLength(1);
    const note = list.bubbles[0];
    expect(note?.isChapterNote).toBe(true);
    expect(note?.anchor.paragraphIndex).toBe(-1);
    expect(note?.anchor.exact).toBe("");
    expect(note?.reactions.cleverCount).toBe(0);
    // Ownership surfaces as `isMine` only — the raw `user_id` never leaves.
    expect(note?.isMine).toBe(true);
    expect(Object.keys(note ?? {})).not.toContain("userId");
  });

  it("rejects a mixed chapter note that still carries a quote", async () => {
    const fx = await setup();
    const mixed = await createMarginBubble(
      fx.db,
      fx.ownerId,
      chapterNoteInput(fx.chapterId, { quoteExact: "不应存在的引文" }),
      new Date(isoAt()),
    );
    expect(mixed).toMatchObject({ ok: false, code: "invalid_input", status: 400 });

    const offsetOnly = await createMarginBubble(
      fx.db,
      fx.ownerId,
      chapterNoteInput(fx.chapterId, { charOffsetEnd: 4 }),
      new Date(isoAt()),
    );
    expect(offsetOnly).toMatchObject({ ok: false, code: "invalid_input", status: 400 });

    const noNote = await createMarginBubble(
      fx.db,
      fx.ownerId,
      chapterNoteInput(fx.chapterId, { noteText: "   " }),
      new Date(isoAt()),
    );
    expect(noNote).toMatchObject({ ok: false, code: "invalid_input", status: 400 });
  });

  it("rejects a 1001-character note text", async () => {
    const fx = await setup();
    const tooLong = await createMarginBubble(
      fx.db,
      fx.ownerId,
      chapterNoteInput(fx.chapterId, { noteText: "批".repeat(1001) }),
      new Date(isoAt()),
    );
    expect(tooLong).toMatchObject({ ok: false, code: "invalid_input", status: 400 });

    const exactlyMax = await createMarginBubble(
      fx.db,
      fx.ownerId,
      chapterNoteInput(fx.chapterId, { noteText: "批".repeat(1000) }),
      new Date(isoAt()),
    );
    expect(exactlyMax.ok).toBe(true);
  });
});

describe("P5.3 margin bubbles — replies", () => {
  it("keeps replies_count accurate under 20 concurrent replies", async () => {
    const fx = await setup();
    const created = await createMarginBubble(
      fx.db,
      fx.ownerId,
      chapterBubbleInput(fx.chapterId),
      new Date(isoAt()),
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const results = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        addMarginBubbleReply(
          fx.db,
          fx.readerId,
          created.bubbleRef,
          `第 ${index + 1} 条回帖`,
          new Date(isoAt(index)),
        ),
      ),
    );
    expect(results.some((result) => result.ok)).toBe(true);

    // The in-memory libSQL client is a single connection, so a simultaneous
    // burst may surface write contention; what must never happen is a lost or
    // duplicated count: the stored counter has to equal the stored reply rows.
    const rows = await fx.db.execute({
      sql: "SELECT COUNT(*) AS count FROM margin_bubble_replies WHERE bubble_id = ?",
      args: [created.bubbleRef],
    });
    const storedReplies = Number(rows.rows[0]?.["count"]);
    const row = await bubbleRow(fx.db, created.bubbleRef);
    expect(storedReplies).toBeGreaterThan(0);
    expect(Number(row?.["replies_count"])).toBe(storedReplies);

    const list = await listMarginBubbles(fx.db, fx.readerId, {
      bookSlug: fx.bookSlug,
      chapterIndex: 1,
    });
    if (!list.ok) throw new Error("list failed");
    expect(list.bubbles[0]?.replies).toHaveLength(storedReplies);
  });

  it("skips self notification but notifies the owner of another member's reply", async () => {
    const fx = await setup();
    const created = await createMarginBubble(
      fx.db,
      fx.ownerId,
      chapterBubbleInput(fx.chapterId, { authorSlug: fx.authorSlug }),
      new Date(isoAt()),
    );
    if (!created.ok) throw new Error("create failed");

    const selfReply = await addMarginBubbleReply(
      fx.db,
      fx.ownerId,
      created.bubbleRef,
      "补一句自己的话",
      new Date(isoAt(1000)),
    );
    expect(selfReply.ok).toBe(true);
    expect(await countNotifications(fx.db, fx.ownerId)).toBe(0);

    const otherReply = await addMarginBubbleReply(
      fx.db,
      fx.readerId,
      created.bubbleRef,
      "我也有同感，尤其是收束那一段。",
      new Date(isoAt(2000)),
    );
    expect(otherReply.ok).toBe(true);
    expect(await countNotifications(fx.db, fx.ownerId)).toBe(1);

    const notice = await fx.db.execute({
      sql: "SELECT * FROM notifications WHERE recipient_user_id = ? AND type = 'bubble_replied'",
      args: [fx.ownerId],
    });
    const row = notice.rows[0];
    expect(row?.["recipient_author_id"]).toBe(fx.authorId);
    expect(row?.["target_type"]).toBe("bubble");
    expect(row?.["target_id"]).toBe(created.bubbleRef);
    expect(row?.["target_url"]).toBe(`/reading/${fx.bookSlug}/1`);
    expect(row?.["actor_display"]).toBe("bubble-reader");
    expect(row?.["excerpt"]).toBe("我也有同感，尤其是收束那一段。");
  });

  it("rejects an empty or over-long reply body", async () => {
    const fx = await setup();
    const created = await createMarginBubble(
      fx.db,
      fx.ownerId,
      chapterBubbleInput(fx.chapterId),
      new Date(isoAt()),
    );
    if (!created.ok) throw new Error("create failed");
    expect(
      await addMarginBubbleReply(fx.db, fx.readerId, created.bubbleRef, "   ", new Date(isoAt())),
    ).toMatchObject({ ok: false, code: "invalid_input" });
    expect(
      await addMarginBubbleReply(
        fx.db,
        fx.readerId,
        created.bubbleRef,
        "回".repeat(1001),
        new Date(isoAt()),
      ),
    ).toMatchObject({ ok: false, code: "invalid_input" });
  });
});

describe("P5.3 margin bubbles — reactions", () => {
  it("adds a reaction idempotently and removes it cleanly", async () => {
    const fx = await setup();
    const created = await createMarginBubble(
      fx.db,
      fx.ownerId,
      chapterBubbleInput(fx.chapterId),
      new Date(isoAt()),
    );
    if (!created.ok) throw new Error("create failed");
    const input = { bubbleRef: created.bubbleRef, kind: "clever" as const, action: "add" as const };

    const first = await toggleMarginBubbleReaction(fx.db, fx.readerId, input, new Date(isoAt(1)));
    const second = await toggleMarginBubbleReaction(fx.db, fx.readerId, input, new Date(isoAt(2)));
    expect(first.ok && first.cleverCount).toBe(1);
    expect(second.ok && second.cleverCount).toBe(1);
    if (!second.ok) return;
    expect(second.added).toBe(false);

    const removed = await toggleMarginBubbleReaction(
      fx.db,
      fx.readerId,
      { ...input, action: "remove" },
      new Date(isoAt(3)),
    );
    expect(removed.ok && removed.cleverCount).toBe(0);

    const reactivated = await toggleMarginBubbleReaction(
      fx.db,
      fx.readerId,
      input,
      new Date(isoAt(4)),
    );
    expect(reactivated.ok && reactivated.added).toBe(true);
    expect(reactivated.ok && reactivated.cleverCount).toBe(1);

    const other = await toggleMarginBubbleReaction(
      fx.db,
      fx.ownerId,
      { ...input, kind: "agree" },
      new Date(isoAt(5)),
    );
    expect(other.ok && other.agreeCount).toBe(1);

    const list = await listMarginBubbles(fx.db, fx.readerId, {
      bookSlug: fx.bookSlug,
      chapterIndex: 1,
    });
    if (!list.ok) throw new Error("list failed");
    const reactions = list.bubbles[0]?.reactions;
    expect(reactions?.cleverNames).toEqual(["bubble-reader"]);
    expect(reactions?.agreeNames).toEqual(["bubble-owner"]);
    expect(reactions?.myClever).toBe(true);
    expect(reactions?.myAgree).toBe(false);
  });

  it("rejects a reaction on a withdrawn placeholder", async () => {
    const fx = await setup();
    const created = await createMarginBubble(
      fx.db,
      fx.ownerId,
      chapterBubbleInput(fx.chapterId),
      new Date(isoAt()),
    );
    if (!created.ok) throw new Error("create failed");
    await addMarginBubbleReply(fx.db, fx.readerId, created.bubbleRef, "回帖", new Date(isoAt(1)));
    await withdrawMarginBubble(fx.db, fx.ownerId, created.bubbleRef, new Date(isoAt(2)));
    const outcome = await toggleMarginBubbleReaction(
      fx.db,
      fx.readerId,
      { bubbleRef: created.bubbleRef, kind: "agree", action: "add" },
      new Date(isoAt(3)),
    );
    expect(outcome).toMatchObject({ ok: false, code: "forbidden", status: 403 });
  });
});

describe("P5.3 margin bubbles — visibility and gates", () => {
  it("hides a private bubble from other members but shows it to its owner", async () => {
    const fx = await setup();
    const created = await createMarginBubble(
      fx.db,
      fx.ownerId,
      chapterBubbleInput(fx.chapterId, { visibility: "private_self" }),
      new Date(isoAt()),
    );
    expect(created.ok).toBe(true);

    const ownerList = await listMarginBubbles(fx.db, fx.ownerId, {
      bookSlug: fx.bookSlug,
      chapterIndex: 1,
    });
    const readerList = await listMarginBubbles(fx.db, fx.readerId, {
      bookSlug: fx.bookSlug,
      chapterIndex: 1,
    });
    if (!ownerList.ok || !readerList.ok) throw new Error("list failed");
    expect(ownerList.bubbles).toHaveLength(1);
    expect(readerList.bubbles).toHaveLength(0);

    if (!created.ok) return;
    const replyAttempt = await addMarginBubbleReply(
      fx.db,
      fx.readerId,
      created.bubbleRef,
      "看不见也能回吗",
      new Date(isoAt(1)),
    );
    expect(replyAttempt).toMatchObject({ ok: false, code: "not_found", status: 404 });
  });

  it("allows unread chapters and returns 404 immediately after takedown", async () => {
    const fx = await setup();
    const slowReader = await seedUser(fx.db, { username: "slow-reader" });
    await seedEnrollment(fx.db, fx.bookId, slowReader, { lastChapterIndex: 1 });

    const unread = await listMarginBubbles(fx.db, slowReader, {
      bookSlug: fx.bookSlug,
      chapterIndex: 2,
    });
    expect(unread).toEqual({ ok: true, bubbles: [] });

    await fx.db.execute({
      sql: "UPDATE reading_books SET status = 'taken_down', taken_down_at = ? WHERE id = ?",
      args: [isoAt(), fx.bookId],
    });
    const gone = await listMarginBubbles(fx.db, fx.ownerId, {
      bookSlug: fx.bookSlug,
      chapterIndex: 1,
    });
    expect(gone).toMatchObject({ ok: false, code: "taken_down", status: 404 });
  });

  it("keeps concluded annotations private until late enrollment", async () => {
    const accessMode = "concluded_members_readonly";
    const { client: db } = await createP2Database();
    const ownerId = await seedUser(db, { username: "lenient-owner" });
    const outsiderId = await seedUser(db, { username: "lenient-outsider" });
    const bookId = await seedReadingBook(db, {
      slug: "open-book",
      status: "concluded",
      accessMode,
      uploadedById: ownerId,
    });
    const chapterId = await seedChapter(db, bookId, 1);
    await seedEnrollment(db, bookId, ownerId);
    const created = await createMarginBubble(
      db,
      ownerId,
      chapterBubbleInput(chapterId, { targetRef: chapterId }),
      new Date(isoAt()),
    );
    expect(created.ok).toBe(true);

    const list = await listMarginBubbles(db, outsiderId, {
      bookSlug: "open-book",
      chapterIndex: 1,
    });
    expect(list.ok).toBe(true);
    if (!list.ok) return;
    expect(list.bubbles).toEqual([]);

    const write = await createMarginBubble(
      db,
      outsiderId,
      chapterBubbleInput(chapterId, { targetRef: chapterId }),
      new Date(isoAt(1000)),
    );
    expect(write).toMatchObject({ ok: false, code: "not_enrolled", status: 403 });
    const enrolled = await enrollReadingBook(db, outsiderId, {
      bookSlug: "open-book",
      authorSlug: null,
      spoilerLockEnabled: true,
    });
    expect(enrolled.ok).toBe(true);
    expect(
      await listMarginBubbles(db, outsiderId, { bookSlug: "open-book", chapterIndex: 1 }),
    ).toMatchObject({ ok: true, bubbles: [{ bubbleRef: created.ok ? created.bubbleRef : "" }] });
    expect(
      await createMarginBubble(
        db,
        outsiderId,
        chapterBubbleInput(chapterId),
        new Date(isoAt(2000)),
      ),
    ).toMatchObject({ ok: true });
  });
});

describe("P5.3 margin bubbles — withdraw", () => {
  it("keeps a placeholder body and anchors when replies exist", async () => {
    const fx = await setup();
    const created = await createMarginBubble(
      fx.db,
      fx.ownerId,
      chapterBubbleInput(fx.chapterId),
      new Date(isoAt()),
    );
    if (!created.ok) throw new Error("create failed");
    await addMarginBubbleReply(fx.db, fx.readerId, created.bubbleRef, "回帖", new Date(isoAt(1)));

    const withdrawn = await withdrawMarginBubble(
      fx.db,
      fx.ownerId,
      created.bubbleRef,
      new Date(isoAt(2)),
    );
    expect(withdrawn).toEqual({ ok: true, bubbleRef: created.bubbleRef, placeholder: true });

    const row = await bubbleRow(fx.db, created.bubbleRef);
    expect(row?.["note_text"]).toBe(WITHDRAWN_BUBBLE_PLACEHOLDER);
    expect(row?.["quote_exact"]).toBe("留白的段落");
    expect(Number(row?.["replies_count"])).toBe(1);

    const list = await listMarginBubbles(fx.db, fx.readerId, {
      bookSlug: fx.bookSlug,
      chapterIndex: 1,
    });
    if (!list.ok) throw new Error("list failed");
    expect(list.bubbles[0]?.isWithdrawnPlaceholder).toBe(true);
    expect(list.bubbles[0]?.noteText).toBe(WITHDRAWN_BUBBLE_PLACEHOLDER);
  });

  it("deletes the row when no reply was ever written", async () => {
    const fx = await setup();
    const created = await createMarginBubble(
      fx.db,
      fx.ownerId,
      chapterBubbleInput(fx.chapterId),
      new Date(isoAt()),
    );
    if (!created.ok) throw new Error("create failed");
    await toggleMarginBubbleReaction(
      fx.db,
      fx.readerId,
      { bubbleRef: created.bubbleRef, kind: "clever", action: "add" },
      new Date(isoAt(1)),
    );

    const withdrawn = await withdrawMarginBubble(
      fx.db,
      fx.ownerId,
      created.bubbleRef,
      new Date(isoAt(2)),
    );
    expect(withdrawn).toEqual({ ok: true, bubbleRef: created.bubbleRef, placeholder: false });
    expect(await bubbleRow(fx.db, created.bubbleRef)).toBeUndefined();
    const reactions = await fx.db.execute({
      sql: "SELECT COUNT(*) AS count FROM margin_bubble_reactions WHERE bubble_id = ?",
      args: [created.bubbleRef],
    });
    expect(Number(reactions.rows[0]?.["count"])).toBe(0);
  });

  it("refuses withdrawal by a non-owner", async () => {
    const fx = await setup();
    const created = await createMarginBubble(
      fx.db,
      fx.ownerId,
      chapterBubbleInput(fx.chapterId),
      new Date(isoAt()),
    );
    if (!created.ok) throw new Error("create failed");
    expect(
      await withdrawMarginBubble(fx.db, fx.readerId, created.bubbleRef, new Date(isoAt(1))),
    ).toMatchObject({ ok: false, code: "forbidden", status: 403 });
  });
});

describe("P5.3 margin bubbles — rate limit and work targets", () => {
  it("blocks the bubble past the write window quota", async () => {
    const fx = await setup();
    const now = new Date(isoAt());
    const results = [];
    for (let index = 0; index < BUBBLE_WRITE_LIMIT + 1; index += 1) {
      results.push(
        await createMarginBubble(
          fx.db,
          fx.ownerId,
          chapterNoteInput(fx.chapterId, { noteText: `整章批注 ${index}` }),
          now,
        ),
      );
    }
    expect(results.slice(0, BUBBLE_WRITE_LIMIT).every((result) => result.ok)).toBe(true);
    const blocked = results[BUBBLE_WRITE_LIMIT];
    expect(blocked).toMatchObject({ ok: false, code: "rate_limited", status: 429 });
    if (blocked && !blocked.ok) expect(blocked.retryAfterSeconds).toBeGreaterThan(0);

    const later = new Date(now.getTime() + 11 * 60 * 1000);
    const allowed = await createMarginBubble(
      fx.db,
      fx.ownerId,
      chapterNoteInput(fx.chapterId, { noteText: "新窗口" }),
      later,
    );
    expect(allowed.ok).toBe(true);
  });

  it("creates a work-target bubble and rejects an unclaimed pen name", async () => {
    const fx = await setup();
    const created = await createMarginBubble(
      fx.db,
      fx.ownerId,
      {
        targetType: "work",
        targetRef: fx.workId,
        authorSlug: fx.authorSlug,
        quoteExact: "",
        quotePrefix: "",
        quoteSuffix: "",
        paragraphIndex: CHAPTER_NOTE_PARAGRAPH_INDEX,
        charOffsetStart: 0,
        charOffsetEnd: 0,
        noteText: "作品层面的批注。",
        visibility: "co_reading_shared",
      },
      new Date(isoAt()),
    );
    if (!created.ok) {
      const works = await fx.db.execute({ sql: "SELECT id, visibility FROM works", args: [] });
      throw new Error(
        `work bubble rejected: ${created.code} works=${JSON.stringify(works.rows)} ref=${fx.workId}`,
      );
    }
    // A work-level note reuses the zero-migration sentinel but is not a chapter note.
    expect(created.cacheTags).toEqual([]);
    const row = await bubbleRow(fx.db, created.bubbleRef);
    expect(row?.["target_type"]).toBe("work");
    expect(row?.["author_id"]).toBe(fx.authorId);
    expect(row?.["display_name"]).toBe("笔名·林");

    const stolen = await createMarginBubble(
      fx.db,
      fx.readerId,
      {
        targetType: "work",
        targetRef: fx.workId,
        authorSlug: fx.authorSlug,
        quoteExact: "",
        quotePrefix: "",
        quoteSuffix: "",
        paragraphIndex: CHAPTER_NOTE_PARAGRAPH_INDEX,
        charOffsetStart: 0,
        charOffsetEnd: 0,
        noteText: "冒名。",
        visibility: "co_reading_shared",
      },
      new Date(isoAt(1000)),
    );
    expect(stolen).toMatchObject({ ok: false, code: "author_invalid", status: 403 });
  });
});
