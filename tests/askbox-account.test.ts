import { dumpDatabase, sanitizeSovereignDump } from "../apps/web/src/server/backup/bundle";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BoxAction, BoxQuery } from "@powlshaw/contracts";
import { loadAskboxPage } from "../apps/web/src/server/askbox/page";
import { runAskboxAction } from "../apps/web/src/server/askbox/actions";
import {
  listEventAskboxPublicItems,
  getAskboxRssItems,
} from "../apps/web/src/server/askbox/queries";
import { loadInboxSummary } from "../apps/web/src/server/notifications/inbox";
import {
  createP2Database,
  seedAuthor,
  seedUser,
  seedWork,
  seedWorkAuthor,
  seedEvent,
  seedTrack,
  seedSubmission,
  seedJudge,
} from "./helpers/p2-db";

let db: Awaited<ReturnType<typeof createP2Database>>["client"];
const reader = "reader",
  owner = "owner",
  second = "second",
  staff = "staff",
  judge = "judge",
  sentinel = "sentinel";
const users = [reader, owner, second, staff, judge, sentinel];
const work = "winter",
  event = "autumn";
const page = (id: string | null, input: BoxQuery = {}) => loadAskboxPage(db, id, input);
const act = (id: string, input: unknown) => runAskboxAction(db, id, input);
const mail = (overrides: Partial<Extract<BoxAction, { op: "send" }>> = {}) => ({
  op: "send",
  key: randomUUID(),
  identity: "anonymous",
  question: "为什么用第三人称？",
  allowPublic: true,
  pen: null,
  work: null,
  event: null,
  recipients: [owner],
  all: false,
  ...overrides,
});
const received = async (id: string) => (await page(id, { tab: "received", filter: "all" })).groups;
const current = async (id = owner) => {
  const d = (await received(id))[0]!.deliveries[0]!;
  return { ref: d.ref, version: d.version };
};
const reply = async (id = owner, publish = false, markdown = "答复") =>
  act(id, { ...(await current(id)), op: "reply", markdown, publish, pen: null });
beforeEach(async () => {
  db = (await createP2Database()).client;
  for (const id of users) {
    await seedUser(db, { id, username: id, role: id === staff ? "admin" : "member" });
    await db.execute({
      sql: "UPDATE users SET public_profile_slug=?,profile_nickname=? WHERE id=?",
      args: [id, id, id],
    });
  }
  await seedWork(db, { id: work, slug: work, title: "冬天", visibility: "published" });
  for (const [i, id] of [owner, owner, second].entries()) {
    const authorId = await seedAuthor(db, {
      claimedByUserId: id,
      displayName: "笔名" + i,
      slug: "pen" + i,
    });
    await seedWorkAuthor(db, {
      workId: work,
      authorId,
      role: i ? "coauthor" : "owner",
      sortOrder: i,
    });
  }
  const eventId = await seedEvent(db, { id: event, slug: event, status: "archived" });
  const trackId = await seedTrack(db, { eventId });
  await seedSubmission(db, { eventId, trackId, workId: work });
  await seedJudge(db, { eventId, userId: judge });
  await seedJudge(db, { eventId, userId: sentinel, alias: "" });
});
afterEach(() => db.close());

describe("account-addressed letters", () => {
  it("searches by title, URL, disclosed pen or a member without works, rechecking credit and audience at send", async () => {
    for (const q of ["冬", "笔名1", "https://powlshaw.vercel.app/works/winter?read=1"]) {
      const matches = (await page(null, { q })).search!.works;
      expect(matches[0]?.recipients).toHaveLength(2);
      expect(matches[0]?.recipients[0]?.bylines).toEqual(["笔名0", "笔名1"]);
    }
    expect(
      (await page(null, { q: "笔名1", mode: "person" })).search!.people.map((p) => p.slug),
    ).toEqual([owner]);
    expect((await page(null, { q: reader, mode: "person" })).search!.people[0]?.slug).toBe(reader);
    await db.execute("UPDATE works SET visibility='members_only'");
    expect((await page(null, { work })).missing).toBe(true);
    expect((await page(reader, { work })).work?.membersOnly).toBe(true);
    await db.execute("UPDATE work_authors SET is_revealed=0 WHERE sort_order=2");
    expect((await page(reader, { work })).work).toMatchObject({
      unavailable: null,
      bylines: ["笔名0", "笔名1", "笔名2"],
    });
    expect((await page(reader, { q: "笔名2" })).search!.works).toHaveLength(1);
    expect((await act(reader, mail({ work }))).ok).toBe(true);
    await db.execute("UPDATE authors SET claimed_by_user_id=NULL");
    await db.execute("UPDATE event_submissions SET intake_operator_user_id='owner'");
    expect((await page(reader, { work })).work).toMatchObject({
      unavailable: "unclaimed",
      bylines: [],
      recipients: [],
    });
    expect((await page(reader, { q: "笔名0" })).search!.works).toEqual([]);
    expect((await act(reader, mail({ work, event }))).ok).toBe(false);
  });
  it("does not match or attach ineligible coauthors to a visible work", async () => {
    await db.execute("UPDATE authors SET link_visibility='strictly_isolated' WHERE slug='pen0'");
    await db.execute(
      "UPDATE users SET profile_hidden_author_ids_json=json_array((SELECT id FROM authors WHERE slug='pen1')) WHERE id='owner'",
    );
    expect((await page(null, { work })).work?.bylines).toEqual(["笔名2"]);
    for (const q of ["笔名0", "笔名1"]) {
      expect((await page(null, { q })).search!.works).toEqual([]);
      expect((await page(null, { q, mode: "person" })).search!.people).toEqual([]);
    }
    await db.execute(
      "UPDATE users SET profile_hidden_work_ids_json=json_array('winter') WHERE id='second'",
    );
    expect((await page(null, { q: "笔名2" })).search!.works).toEqual([]);
    await db.execute(
      "UPDATE users SET profile_hidden_work_ids_json='[]',is_active=0 WHERE id='second'",
    );
    expect((await page(null, { work })).work).toMatchObject({ bylines: [], recipients: [] });
    expect((await page(null, { q: "笔名2" })).search!.works).toEqual([]);
  });
  it("sends once per confirmed active account, never auto-signs, and permits asking another coauthor", async () => {
    const letter = mail({ work, all: true, recipients: [owner, second] });
    expect((await act(owner, mail({ work }))).ok).toBe(false);
    expect((await act(owner, mail({ work, recipients: [second] }))).ok).toBe(true);
    expect(
      await act(second, {
        op: "settings",
        version: 0,
        enabled: true,
        allowAnonymous: false,
        intro: "来信",
      }),
    ).toEqual({ ok: true });
    expect((await act(reader, letter)).ok).toBe(false);
    expect(await received(owner)).toEqual([]);
    const signed = { ...letter, identity: "account" };
    expect((await act(reader, signed)).ok).toBe(true);
    expect((await act(reader, signed)).ok).toBe(true);
    expect(await received(owner)).toHaveLength(1);
    expect(await received(second)).toHaveLength(2);
    expect((await page(reader, { tab: "sent" })).groups[0]!.deliveries).toHaveLength(2);
    expect((await act(reader, mail({ identity: "pen", pen: "pen0" }))).ok).toBe(false);
    expect((await act(reader, mail({ identity: "account", work, recipients: [staff] }))).ok).toBe(
      false,
    );
    expect((await runAskboxAction(db, reader, mail(), owner)).ok).toBe(false);
  });
  it("keeps author mail separate from team mail and binds private access through a claim change", async () => {
    expect((await act(reader, mail({ work, event }))).ok).toBe(true);
    expect(await received(staff)).toEqual([]);
    expect(await received(judge)).toEqual([]);
    expect(await received(second)).toEqual([]);
    await db.execute(
      "UPDATE authors SET claimed_by_user_id='second' WHERE claimed_by_user_id='owner'",
    );
    expect(await received(second)).toEqual([]);
    expect(await received(owner)).toHaveLength(1);
    expect((await act(reader, mail({ event, recipients: [] }))).ok).toBe(true);
    expect(await received(sentinel)).toEqual([]);
    expect(await received(staff)).toHaveLength(1);
    expect((await reply(judge, false)).ok).toBe(true);
    expect((await reply(staff, false)).ok).toBe(false);
    expect((await page(null, { event })).groups).toEqual([]);
    await db.execute("UPDATE events SET taken_down_at='2027-01-01'");
    expect(await received(staff)).toEqual([]);
    expect(await received(owner)).toEqual([]);
  });
  it("binds publication to a specific draft and requires renewed consent after takedown", async () => {
    expect((await act(reader, mail({ work, event, allowPublic: false }))).ok).toBe(true);
    expect((await reply(owner, true)).ok).toBe(false);
    expect((await reply()).ok).toBe(true);
    expect((await act(owner, { op: "request", ...(await current()) })).ok).toBe(true);
    const old = await current();
    expect((await reply(owner, false, "<script>答复</script>")).ok).toBe(true);
    expect(await act(reader, { op: "approve", ...old })).toMatchObject({
      ok: false,
      code: "conflict",
    });
    expect((await act(reader, { op: "approve", ...(await current()) })).ok).toBe(false);
    expect((await page(null)).groups).toEqual([]);
    expect((await act(owner, { op: "request", ...(await current()) })).ok).toBe(true);
    expect((await act(reader, { op: "approve", ...(await current()) })).ok).toBe(true);
    const published = (await page(null)).groups[0]!;
    expect(published.sender).toEqual({ name: "匿名读者" });
    expect(published.deliveries[0]!.answer?.html).toContain("&lt;script&gt;");
    expect(published.deliveries[0]!.answer?.author.name).toBe("笔名0");
    expect(JSON.stringify(published)).not.toContain(reader);
    expect(await listEventAskboxPublicItems(db, event, "guest")).toHaveLength(1);
    expect((await act(reader, { op: "unpublish", ...(await current()) })).ok).toBe(true);
    expect((await page(null, { ref: published.ref })).missing).toBe(true);
    expect((await reply(owner, true)).ok).toBe(false);
    expect((await act(owner, { op: "request", ...(await current()) })).ok).toBe(true);
    expect((await act(reader, { op: "reject", ...(await current()) })).ok).toBe(true);
    expect(await listEventAskboxPublicItems(db, event, "guest")).toHaveLength(0);
  });
  it("paginates grouped public letters without a second recipient's private reply, hides member works from RSS", async () => {
    await act(reader, mail({ work, all: true, recipients: [owner, second] }));
    await reply(owner, true);
    await reply(second, false, "保密");
    expect(JSON.stringify((await page(null)).groups)).not.toContain("保密");
    expect((await page(reader, { tab: "sent" })).groups[0]?.deliveries).toHaveLength(2);
    await act(second, { op: "request", ...(await current(second)) });
    await act(reader, { op: "approve", ...(await current(second)) });
    const front = await page(null);
    expect(front.groups).toHaveLength(1);
    expect(front.groups[0]?.deliveries).toHaveLength(2);
    await act(owner, { op: "unpublish", ...(await current()) });
    expect((await page(null)).groups[0]?.deliveries).toHaveLength(1);
    await db.execute("UPDATE works SET visibility='members_only'");
    expect((await page(null)).groups).toHaveLength(0);
    expect((await page(staff)).groups).toHaveLength(1);
    expect(await getAskboxRssItems(db, { authorSlug: "pen2" })).toEqual([]);
  });
  it("archives atomically, restores, withdraws, and silently mutes without changing sent state", async () => {
    for (let i = 0; i < 12; i++) expect((await act(reader, mail())).ok).toBe(true);
    const list = await page(owner, { tab: "received" });
    expect(list.viewer?.pending).toBe(12);
    expect(list.more).toBe(true);
    expect((await page(owner, { tab: "received", page: 2 })).groups).toHaveLength(2);
    const items = list.groups.slice(0, 2).map((g) => ({ ref: g.deliveries[0]!.ref, version: 1 }));
    expect(
      (await act(owner, { op: "archive", items: [items[0], { ...items[1], version: 999 }] })).ok,
    ).toBe(false);
    expect((await page(owner)).viewer?.pending).toBe(12);
    expect((await act(owner, { op: "archive", items })).ok).toBe(true);
    expect((await page(owner)).viewer?.pending).toBe(10);
    expect((await act(owner, { op: "restore", ...items[0] })).ok).toBe(true);
    expect((await act(reader, { op: "withdraw", ...items[0] })).ok).toBe(true);
    expect((await loadInboxSummary(db, owner)).unreadCount).toBe(11);
    const before = await page(reader, { tab: "sent" });
    expect((await act(owner, { op: "mute", ...items[1] })).ok).toBe(true);
    expect(await page(reader, { tab: "sent" })).toEqual(before);
    expect((await act(reader, mail())).ok).toBe(true);
    expect(await received(owner)).toHaveLength(0);
    expect((await loadInboxSummary(db, owner)).unreadCount).toBe(0);
  });
  it("keeps old answers out of sent and global lists until the original respondent opts in", async () => {
    await db.execute(
      "INSERT INTO askbox_items(id,scope_type,recipient_user_id,sender_user_id,question_text,answer_html,answered_by_id,status,created_at) VALUES('old','author_room','owner','reader','旧','<p>答</p>','owner','answered_public','2020-01-01')",
    );
    expect((await page(null)).groups).toHaveLength(0);
    expect((await page(reader, { tab: "sent" })).groups).toHaveLength(0);
    expect((await page(null, { profile: owner })).groups).toHaveLength(1);
    expect((await act(second, { op: "list", ...(await current()) })).ok).toBe(false);
    expect((await act(owner, { op: "list", ...(await current()) })).ok).toBe(true);
    expect((await page(null)).groups).toHaveLength(1);
  });
});

it("archives only currently public answers, without private identifiers or anonymous links", async () => {
  await act(reader, mail({ work, all: true, recipients: [owner, second] }));
  await reply(owner, true);
  await reply(second, false, "保密");
  const archive = async () =>
    sanitizeSovereignDump(await dumpDatabase(db), "20261214").tables.find(
      (t) => t.name === "askbox_items",
    )!.rows;
  const rows = await archive();
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ sender_display_name: null, answer_html: "<p>答复</p>" });
  for (const column of [
    "sender_user_id",
    "recipient_user_id",
    "sender_author_id",
    "send_key",
    "answer_markdown",
  ])
    expect(rows[0]).not.toHaveProperty(column);
  await db.execute("UPDATE works SET visibility='members_only'");
  expect(await archive()).toHaveLength(0);
});
it("enforces active personal settings, text limits, own bylines and independent mute scope", async () => {
  expect((await act(owner, mail())).ok).toBe(false);
  expect((await act(reader, mail({ question: "字".repeat(1001) }))).ok).toBe(false);
  expect((await act(reader, mail({ question: "字".repeat(1000) }))).ok).toBe(true);
  expect((await reply(owner, false, "字".repeat(20001))).ok).toBe(false);
  expect((await reply(owner, false, "字".repeat(20000))).ok).toBe(true);
  expect(
    (
      await act(owner, {
        op: "settings",
        enabled: false,
        allowAnonymous: false,
        intro: "闲时来信",
        version: 0,
      })
    ).ok,
  ).toBe(true);
  expect((await act(reader, mail())).ok).toBe(false);
  expect((await act(reader, mail({ work }))).ok).toBe(false);
  expect((await act(second, mail({ recipients: [reader], identity: "pen", pen: "pen2" }))).ok).toBe(
    true,
  );
  expect((await received(reader))[0]?.sender.name).toBe("笔名2");
  await db.execute("UPDATE users SET is_active=0 WHERE id='second'");
  expect((await act(second, mail({ recipients: [reader] }))).ok).toBe(false);
  expect((await act(reader, mail({ recipients: [second] }))).ok).toBe(false);
});
