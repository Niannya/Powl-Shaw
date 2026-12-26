import { describe, expect, it } from "vitest";

import type { SubmitAskboxQuestionInput } from "@powlshaw/contracts";

import { answerAskboxItem, submitAskboxQuestion } from "../apps/web/src/server/askbox/write.js";
import {
  getAskboxInbox,
  getAskboxRssItems,
  listAskboxPublicItems,
} from "../apps/web/src/server/askbox/queries.js";
import {
  createP2Database,
  seedAuthor,
  seedEvent,
  seedSubmission,
  seedTrack,
  seedUser,
  seedWork,
  seedWorkAuthor,
} from "./helpers/p2-db.js";

const NOW = new Date("2026-12-01T12:00:00.000Z");
const NOW_ISO = NOW.toISOString();

type Db = import("../packages/db/src/client").LibsqlClient;

interface Fixture {
  db: Db;
  owner: string;
  asker: string;
  authorId: string;
  authorSlug: string;
  eventId: string;
  eventSlug: string;
  workId: string;
  workSlug: string;
}

async function setup(
  options: { askboxEnabled?: 0 | 1; allowAnonymous?: 0 | 1 } = {},
): Promise<Fixture> {
  const { client: db } = await createP2Database();
  const owner = await seedUser(db, { username: "owner-p4", role: "member" });
  const asker = await seedUser(db, { username: "asker-p4", role: "member" });
  const authorId = await seedAuthor(db, {
    slug: "author-room",
    displayName: "房主作者",
    claimedByUserId: owner,
    askboxEnabled: options.askboxEnabled ?? 1,
    askboxAllowAnonymous: options.allowAnonymous ?? 1,
  });
  const eventId = await seedEvent(db, { slug: "p4-askbox", status: "review" });
  const trackId = await seedTrack(db, { eventId, slug: "literary" });
  const workId = await seedWork(db, { id: "askbox-work", slug: "w-askbox", title: "提问作品" });
  await seedWorkAuthor(db, { workId, authorId });
  await seedSubmission(db, { eventId, trackId, workId });
  return {
    db,
    owner,
    asker,
    authorId,
    authorSlug: "author-room",
    eventId,
    eventSlug: "p4-askbox",
    workId,
    workSlug: "w-askbox",
  };
}

function input(overrides: Partial<SubmitAskboxQuestionInput> = {}): SubmitAskboxQuestionInput {
  return {
    scopeType: "author_room",
    targetEventSlug: null,
    targetAuthorSlug: "author-room",
    targetWorkSlug: null,
    senderAuthorSlug: null,
    isAnonymous: false,
    questionText: "请问这一章的留白是刻意为之吗？",
    ...overrides,
  };
}

async function scalar(db: Db, sql: string, args: unknown[] = []): Promise<number> {
  const result = await db.execute({ sql, args: args as never });
  const row = result.rows[0];
  return Number(row?.n ?? row?.value ?? 0);
}

async function seedAskboxRow(
  db: Db,
  values: {
    id: string;
    authorId: string;
    senderUserId: string;
    status?: string;
    createdAt?: string;
    isAnonymous?: 0 | 1;
    targetEventId?: string | null;
    targetWorkId?: string | null;
    answerHtml?: string | null;
  },
): Promise<void> {
  await db.execute({
    sql: `INSERT INTO askbox_items
            (id, scope_type, target_event_id, target_author_id, target_work_id,
             sender_user_id, sender_display_name, is_anonymous, question_text,
             answer_markdown, answer_html, answered_by_id, version, status,
             answered_at, created_at)
          VALUES (?, 'author_room', ?, ?, ?, ?, '提问者', ?, '历史问题', ?, ?, NULL, 1, ?, ?, ?)`,
    args: [
      values.id,
      values.targetEventId ?? null,
      values.authorId,
      values.targetWorkId ?? null,
      values.senderUserId,
      values.isAnonymous ?? 0,
      values.answerHtml ? "回答" : null,
      values.answerHtml ?? null,
      values.status ?? "pending_private",
      values.answerHtml ? (values.createdAt ?? NOW_ISO) : null,
      values.createdAt ?? NOW_ISO,
    ],
  });
}

describe("submitAskboxQuestion", () => {
  it("accepts an author-room question and hides anonymous names in the inbox", async () => {
    const f = await setup();
    const result = await submitAskboxQuestion(f.db, f.asker, input({ isAnonymous: true }), NOW);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.status).toBe("pending_private");
    expect(result.cacheTags).toContain("author:author-room");

    const inbox = await getAskboxInbox(f.db, { authorSlug: f.authorSlug, actorId: f.owner });
    expect(inbox.ok).toBe(true);
    if (inbox.ok) {
      expect(inbox.view.items).toHaveLength(1);
      expect(inbox.view.items[0]?.senderDisplayName).toBeNull();
      expect(inbox.view.items[0]?.isAnonymous).toBe(true);
    }
  });

  it("rejects anonymous questions when the author disables them", async () => {
    const f = await setup({ allowAnonymous: 0 });
    const result = await submitAskboxQuestion(f.db, f.asker, input({ isAnonymous: true }), NOW);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("anonymous_not_allowed");
  });

  it("rejects a disabled askbox", async () => {
    const f = await setup({ askboxEnabled: 0 });
    const result = await submitAskboxQuestion(f.db, f.asker, input(), NOW);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("askbox_disabled");
  });

  it("accepts event-talk questions and rejects a double target", async () => {
    const f = await setup();
    const ok = await submitAskboxQuestion(
      f.db,
      f.asker,
      input({
        scopeType: "event_talk",
        targetAuthorSlug: null,
        targetEventSlug: f.eventSlug,
        targetWorkSlug: f.workSlug,
      }),
      NOW,
    );
    expect(ok.ok).toBe(true);
    const bad = await submitAskboxQuestion(
      f.db,
      f.asker,
      input({
        scopeType: "event_talk",
        targetAuthorSlug: f.authorSlug,
        targetEventSlug: f.eventSlug,
        targetWorkSlug: f.workSlug,
      }),
      NOW,
    );
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.code).toBe("invalid_input");
  });

  it("rejects unknown targets and empty text", async () => {
    const f = await setup();
    const missing = await submitAskboxQuestion(
      f.db,
      f.asker,
      input({ targetAuthorSlug: "ghost" }),
      NOW,
    );
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.code).toBe("not_found");
    const empty = await submitAskboxQuestion(f.db, f.asker, input({ questionText: "   " }), NOW);
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.code).toBe("invalid_input");
  });

  it("accepts additional questions after ten in an hour", async () => {
    const f = await setup();
    for (let i = 0; i < 10; i += 1) {
      await seedAskboxRow(f.db, {
        id: `rate-${i}`,
        authorId: f.authorId,
        senderUserId: f.asker,
        createdAt: NOW_ISO,
      });
    }
    const result = await submitAskboxQuestion(f.db, f.asker, input(), NOW);
    expect(result.ok).toBe(true);
  });

  it("accepts additional letters to the same target", async () => {
    const f = await setup();
    const otherAsker = await seedUser(f.db, { username: "asker2-p4" });
    for (let i = 0; i < 3; i += 1) {
      await seedAskboxRow(f.db, {
        id: `target-${i}`,
        authorId: f.authorId,
        senderUserId: otherAsker,
        createdAt: NOW_ISO,
      });
    }
    const result = await submitAskboxQuestion(f.db, otherAsker, input(), NOW);
    expect(result.ok).toBe(true);
  });

  it("shadowbans silently: same success response, absent from every read path", async () => {
    const f = await setup();
    await f.db.execute({
      sql: "INSERT INTO askbox_mutes (author_id, muted_user_id, created_at) VALUES (?, ?, ?)",
      args: [f.authorId, f.asker, NOW_ISO],
    });
    const result = await submitAskboxQuestion(f.db, f.asker, input(), NOW);
    expect(result.ok).toBe(true);

    const inbox = await getAskboxInbox(f.db, { authorSlug: f.authorSlug, actorId: f.owner });
    expect(inbox.ok).toBe(true);
    if (inbox.ok) expect(inbox.view.items).toHaveLength(0);

    const publicItems = await listAskboxPublicItems(f.db, {
      authorSlug: f.authorSlug,
      audience: "member",
    });
    expect(publicItems).toHaveLength(0);
    const rss = await getAskboxRssItems(f.db, { authorSlug: f.authorSlug });
    expect(rss).toHaveLength(0);
    expect(
      await scalar(f.db, "SELECT COUNT(*) AS n FROM askbox_items WHERE sender_user_id = ?", [
        f.asker,
      ]),
    ).toBe(1);
  });

  it("limits the inbox to the owning user", async () => {
    const f = await setup();
    const stranger = await seedUser(f.db, { username: "stranger-p4" });
    const denied = await getAskboxInbox(f.db, { authorSlug: f.authorSlug, actorId: stranger });
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.code).toBe("forbidden");
    const missing = await getAskboxInbox(f.db, { authorSlug: "ghost", actorId: f.owner });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.code).toBe("not_found");
  });
});

describe("answerAskboxItem", () => {
  it("answers an author-room item publicly with optimistic versioning", async () => {
    const f = await setup();
    const submitted = await submitAskboxQuestion(f.db, f.asker, input(), NOW);
    expect(submitted.ok).toBe(true);
    if (!submitted.ok) return;

    const answered = await answerAskboxItem(
      f.db,
      f.owner,
      { itemRef: submitted.itemRef, expectedVersion: 1, answerMarkdown: "是的，刻意留白。" },
      NOW,
    );
    expect(answered.ok).toBe(true);
    if (answered.ok) expect(answered.status).toBe("answered_public");

    const stale = await answerAskboxItem(
      f.db,
      f.owner,
      { itemRef: submitted.itemRef, expectedVersion: 1, answerMarkdown: "再答一次。" },
      NOW,
    );
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.code).toBe("version_conflict");
  });

  it("publishes authorized event-talk answers immediately and rejects non-owners", async () => {
    const f = await setup();
    const submitted = await submitAskboxQuestion(
      f.db,
      f.asker,
      input({
        scopeType: "event_talk",
        targetAuthorSlug: null,
        targetEventSlug: f.eventSlug,
        targetWorkSlug: f.workSlug,
      }),
      NOW,
    );
    expect(submitted.ok).toBe(true);
    if (!submitted.ok) return;

    const denied = await answerAskboxItem(
      f.db,
      f.asker,
      { itemRef: submitted.itemRef, expectedVersion: 1, answerMarkdown: "自问自答。" },
      NOW,
    );
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.code).toBe("forbidden");

    const first = await answerAskboxItem(
      f.db,
      f.owner,
      { itemRef: submitted.itemRef, expectedVersion: 1, answerMarkdown: "创作谈回答。" },
      NOW,
    );
    expect(first).toMatchObject({ ok: true, status: "answered_public" });
    expect(
      (await listAskboxPublicItems(f.db, { authorSlug: f.authorSlug, audience: "guest" })).map(
        (item) => item.itemRef,
      ),
    ).toEqual([submitted.itemRef]);

    await f.db.execute({
      sql: "UPDATE events SET status = 'talk' WHERE id = ?",
      args: [f.eventId],
    });
    const second = await submitAskboxQuestion(
      f.db,
      f.asker,
      input({
        scopeType: "event_talk",
        targetAuthorSlug: null,
        targetEventSlug: f.eventSlug,
        targetWorkSlug: f.workSlug,
        questionText: "第二个问题。",
      }),
      NOW,
    );
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    const next = await answerAskboxItem(
      f.db,
      f.owner,
      { itemRef: second.itemRef, expectedVersion: 1, answerMarkdown: "第二次回答。" },
      NOW,
    );
    expect(next).toMatchObject({ ok: true, status: "answered_public" });
  });

  it.each(["reported", "archived_hidden", "withdrawn", "answered_held"])(
    "does not publish a %s question",
    async (status) => {
      const f = await setup();
      await seedAskboxRow(f.db, {
        id: "restricted",
        authorId: f.authorId,
        senderUserId: f.asker,
        status,
      });
      expect(
        await answerAskboxItem(
          f.db,
          f.owner,
          { itemRef: "restricted", expectedVersion: 1, answerMarkdown: "答复" },
          NOW,
        ),
      ).toMatchObject({ ok: false, code: "not_found" });
      expect(
        (await f.db.execute("SELECT status FROM askbox_items WHERE id='restricted'")).rows[0]?.[
          "status"
        ],
      ).toBe(status);
    },
  );
  it.each(["withdrawn", "taken_down", "submitted_sealed"])(
    "rechecks a %s event or work before answering",
    async (state) => {
      const f = await setup();
      const question = input({
        scopeType: "event_talk",
        targetAuthorSlug: null,
        targetEventSlug: f.eventSlug,
        targetWorkSlug: f.workSlug,
      });
      const sent = await submitAskboxQuestion(f.db, f.asker, question, NOW);
      if (!sent.ok) throw new Error(sent.code);
      if (state === "withdrawn")
        await f.db.execute("UPDATE event_submissions SET advancement_status='withdrawn'");
      else if (state === "taken_down")
        await f.db.execute({ sql: "UPDATE events SET taken_down_at=?", args: [NOW_ISO] });
      else await f.db.execute("UPDATE works SET visibility='submitted_sealed'");
      expect(
        await answerAskboxItem(
          f.db,
          f.owner,
          { itemRef: sent.itemRef, expectedVersion: 1, answerMarkdown: "答复" },
          NOW,
        ),
      ).toMatchObject({ ok: false, code: "not_found" });
      expect(await submitAskboxQuestion(f.db, f.asker, question, NOW)).toMatchObject({
        ok: false,
        code: "not_found",
      });
    },
  );

  it("will not answer a muted sender", async () => {
    const f = await setup();
    const submitted = await submitAskboxQuestion(f.db, f.asker, input(), NOW);
    expect(submitted.ok).toBe(true);
    if (!submitted.ok) return;
    await f.db.execute({
      sql: "INSERT INTO askbox_mutes (author_id, muted_user_id, created_at) VALUES (?, ?, ?)",
      args: [f.authorId, f.asker, NOW_ISO],
    });
    const result = await answerAskboxItem(
      f.db,
      f.owner,
      { itemRef: submitted.itemRef, expectedVersion: 1, answerMarkdown: "回答。" },
      NOW,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("not_found");
  });
});

describe("public askbox read models", () => {
  it("lists only answered_public items and enforces work visibility", async () => {
    const f = await setup();
    await seedAskboxRow(f.db, {
      id: "public-1",
      authorId: f.authorId,
      senderUserId: f.asker,
      status: "answered_public",
      answerHtml: "<p>公开回答</p>",
    });
    await seedAskboxRow(f.db, {
      id: "held-1",
      authorId: f.authorId,
      senderUserId: f.asker,
      status: "answered_held",
      answerHtml: "<p>未揭面</p>",
    });
    await seedAskboxRow(f.db, {
      id: "work-1",
      authorId: f.authorId,
      senderUserId: f.asker,
      status: "answered_public",
      answerHtml: "<p>作品问答</p>",
      targetWorkId: f.workId,
    });

    const member = await listAskboxPublicItems(f.db, {
      authorSlug: f.authorSlug,
      audience: "member",
    });
    expect(member.map((item) => item.itemRef)).toEqual(["work-1", "public-1"]);

    await f.db.execute({
      sql: "UPDATE works SET visibility = 'members_only' WHERE id = ?",
      args: [f.workId],
    });
    const guest = await listAskboxPublicItems(f.db, {
      authorSlug: f.authorSlug,
      audience: "guest",
    });
    expect(guest.map((item) => item.itemRef)).toEqual(["public-1"]);
  });

  it("shows public work questions regardless of credit flags", async () => {
    const f = await setup();
    await f.db.execute({
      sql: "UPDATE work_authors SET is_revealed = 0 WHERE work_id = ?",
      args: [f.workId],
    });
    await seedAskboxRow(f.db, {
      id: "sealed-1",
      authorId: f.authorId,
      senderUserId: f.asker,
      status: "answered_public",
      answerHtml: "<p>盲审问答</p>",
      targetWorkId: f.workId,
    });
    const items = await listAskboxPublicItems(f.db, {
      authorSlug: f.authorSlug,
      audience: "member",
    });
    expect(items.map((item) => item.itemRef)).toEqual(["sealed-1"]);
  });
});
