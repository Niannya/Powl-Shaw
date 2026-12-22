import { describe, expect, it } from "vitest";
import { createP2Database, seedAuthor, seedUser, seedWork, seedWorkAuthor } from "./helpers/p2-db";
import {
  listAskboxPens,
  listAskboxPeople,
  listAskboxWorkCatalog,
  listAskboxWorksByScope,
} from "../apps/web/src/server/askbox/targets";

describe("askbox separated nickname/pen directory and hierarchical work/event catalog", () => {
  it("lists claimed public pens regardless of legacy credit flags and respects account privacy", async () => {
    const { client } = await createP2Database();
    try {
      const userId = await seedUser(client, { username: "alice-login" });
      await client.execute({
        sql: "UPDATE users SET public_profile_slug = 'alice-home', profile_nickname = '爱丽丝', askbox_enabled = 1 WHERE id = ?",
        args: [userId],
      });

      const publicPen = await seedAuthor(client, {
        slug: "pen-public",
        displayName: "沧浪客",
        claimedByUserId: userId,
        linkVisibility: "public_grouped",
      });
      const isolatedPen = await seedAuthor(client, {
        slug: "pen-isolated",
        displayName: "绝密马甲",
        claimedByUserId: userId,
        linkVisibility: "strictly_isolated",
      });
      const blindOnlyPen = await seedAuthor(client, {
        slug: "pen-blind",
        displayName: "盲审笔名",
        claimedByUserId: userId,
        linkVisibility: "public_grouped",
      });

      const revealedWork = await seedWork(client, {
        slug: "w-open",
        title: "公开稿",
        visibility: "published",
      });
      const blindWork = await seedWork(client, {
        slug: "w-blind",
        title: "盲审稿",
        visibility: "published",
      });
      await seedWorkAuthor(client, { workId: revealedWork, authorId: publicPen, isRevealed: 1 });
      await seedWorkAuthor(client, { workId: revealedWork, authorId: isolatedPen, isRevealed: 1 });
      await seedWorkAuthor(client, { workId: blindWork, authorId: blindOnlyPen, isRevealed: 0 });

      const people = await listAskboxPeople(client, null);
      expect(people.map((p) => p.nickname)).toContain("爱丽丝");

      const pens = await listAskboxPens(client, null);
      const penNames = pens.map((p) => p.penName);
      expect(penNames).toContain("沧浪客");
      expect(penNames).not.toContain("绝密马甲");
      expect(penNames).toContain("盲审笔名");
      expect(pens.find((p) => p.penName === "沧浪客")?.profileSlug).toBe("alice-home");
    } finally {
      client.close();
    }
  });

  it("groups events by 正赛/活动 and restricts members-only works to members", async () => {
    const { client } = await createP2Database();
    try {
      const userId = await seedUser(client, { username: "bob" });
      await client.execute({
        sql: "UPDATE users SET public_profile_slug = 'bob-home', profile_nickname = '鲍勃', askbox_enabled = 1 WHERE id = ?",
        args: [userId],
      });
      const penId = await seedAuthor(client, {
        slug: "pen-bob",
        displayName: "白石",
        claimedByUserId: userId,
      });

      // Seed one main event, one special event, and tracks
      await client.execute({
        sql: `INSERT INTO events (id, slug, title, category, edition_number, status, created_at)
              VALUES ('ev-main', 'powlshaw-10', '第十届破晓正赛', 'powlshaw_main', 10, 'archived', '2026-10-01T00:00:00.000Z'),
                     ('ev-spec', 'spring-tea', '春日茶话会', 'special_event', NULL, 'talk', '2026-11-01T00:00:00.000Z')`,
      });
      await client.execute({
        sql: `INSERT INTO event_tracks (id, event_id, slug, name, track_variant, sort_order)
              VALUES ('tr-main', 'ev-main', 'main', '正赛组', 'main', 1),
                     ('tr-spec', 'ev-spec', 'spec', '活动组', 'special', 1)`,
      });

      const wMain = await seedWork(client, {
        slug: "w-main",
        title: "正赛佳作",
        visibility: "published",
      });
      const wBlind = await seedWork(client, {
        slug: "w-main-blind",
        title: "匿名参赛稿",
        visibility: "published",
      });
      const wStandalonePub = await seedWork(client, {
        slug: "w-solo-pub",
        title: "独立公开篇",
        visibility: "published",
      });
      const wStandaloneMem = await seedWork(client, {
        slug: "w-solo-mem",
        title: "独立成员篇",
        visibility: "members_only",
      });

      await seedWorkAuthor(client, { workId: wMain, authorId: penId, isRevealed: 1 });
      await seedWorkAuthor(client, { workId: wBlind, authorId: penId, isRevealed: 0 });
      await seedWorkAuthor(client, { workId: wStandalonePub, authorId: penId, isRevealed: 1 });
      await seedWorkAuthor(client, { workId: wStandaloneMem, authorId: penId, isRevealed: 1 });

      await client.execute({
        sql: `INSERT INTO event_submissions (id, event_id, track_id, work_id, initial_submitted_at, advancement_status)
              VALUES ('sub-1', 'ev-main', 'tr-main', ?, '2026-10-02T00:00:00.000Z', 'none'),
                     ('sub-2', 'ev-main', 'tr-main', ?, '2026-10-03T00:00:00.000Z', 'none')`,
        args: [wMain, wBlind],
      });

      const guestCatalog = await listAskboxWorkCatalog(client, null);
      expect(guestCatalog.events.map((e) => [e.slug, e.category, e.workCount])).toEqual([
        ["powlshaw-10", "powlshaw_main", 2],
        ["spring-tea", "special_event", 0],
      ]);
      expect(guestCatalog.standaloneCount).toBe(1);

      const memberCatalog = await listAskboxWorkCatalog(client, userId);
      expect(memberCatalog.standaloneCount).toBe(2);

      const mainWorks = await listAskboxWorksByScope(client, null, {
        kind: "event",
        eventSlug: "powlshaw-10",
      });
      const openItem = mainWorks.find((w) => w.slug === "w-main");
      const blindItem = mainWorks.find((w) => w.slug === "w-main-blind");
      expect(openItem?.bylines).toEqual(["白石"]);
      expect(openItem?.unavailable).toBeNull();
      expect(blindItem?.bylines).toEqual(["白石"]);
      expect(blindItem?.unavailable).toBeNull();
      await client.execute("UPDATE authors SET claimed_by_user_id=NULL");
      const unclaimed = await listAskboxWorksByScope(client, null, {
        kind: "event",
        eventSlug: "powlshaw-10",
      });
      expect(unclaimed.map((item) => item.bylines)).toEqual([[], []]);
      expect(unclaimed.map((item) => item.unavailable)).toEqual(["unclaimed", "unclaimed"]);

      const guestStandalone = await listAskboxWorksByScope(client, null, { kind: "standalone" });
      expect(guestStandalone.map((w) => w.slug)).toEqual(["w-solo-pub"]);

      const memberStandalone = await listAskboxWorksByScope(client, userId, { kind: "standalone" });
      expect(memberStandalone.map((w) => w.slug).sort()).toEqual(["w-solo-mem", "w-solo-pub"]);
    } finally {
      client.close();
    }
  });
});
