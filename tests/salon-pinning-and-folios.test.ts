import { describe, expect, it } from "vitest";
import { createP2Database, seedAuthor, seedUser, seedWork, seedWorkAuthor } from "./helpers/p2-db";
import {
  collectionDraft,
  folioCollections,
  isCollection,
  isCuratedList,
} from "../apps/web/src/server/salon/collections";
import {
  createSalonPost,
  toggleFolioWorkPin,
  toggleSalonPostPin,
} from "../apps/web/src/server/salon/write";
import {
  loadSalonNotesView,
  loadSalonPortalView,
  loadSalonThreadDetailView,
  loadSalonThreadsView,
} from "../apps/web/src/server/queries/salon";
import {
  loadSalonFoliosPreview,
  loadSalonFoliosView,
  parseSalonFoliosQuery,
  SALON_FOLIOS_EXCERPT_MAX,
  SALON_FOLIOS_LEAD_EXCERPT_MAX,
  SALON_FOLIOS_SECONDARY_EXCERPT_MAX,
} from "../apps/web/src/server/salon/folios";

describe("salon collections separation, curated notes, folios tiers, and admin pinning", () => {
  it("isolates 个人合集 from THREADS, unifies 清单 with legacy 书单/文章单, and stores per-work notes without placeholder intros", async () => {
    const { client } = await createP2Database();
    try {
      const userId = await seedUser(client, { username: "curator-user" });
      const actor = {
        id: userId,
        username: "curator-user",
        role: "member" as const,
        status: "active" as const,
      };
      const authorId = await seedAuthor(client, { claimedByUserId: userId, displayName: "墨客" });
      const w1 = await seedWork(client, {
        slug: "work-alpha",
        title: "甲篇",
        visibility: "published",
      });
      const w2 = await seedWork(client, {
        slug: "work-beta",
        title: "乙篇",
        visibility: "published",
      });
      await seedWorkAuthor(client, { workId: w1, authorId, isRevealed: 1 });
      await seedWorkAuthor(client, { workId: w2, authorId, isRevealed: 1 });

      expect(isCollection("清单")).toBe(true);
      expect(isCuratedList("清单")).toBe(true);
      expect(isCuratedList("书单")).toBe(true);
      expect(isCuratedList("文章单")).toBe(true);

      // Personal collection with empty intro + per-work note
      const personalRes = await createSalonPost(client, {
        actor,
        rawInput: {
          channel: "threads",
          title: "我的私人辑录",
          bodyMarkdown: "",
          authorSlug: null,
          visibility: "public",
        },
        selection: {
          kind: "个人合集",
          slugs: ["work-alpha", "work-beta"],
          notes: { "work-alpha": "开篇之作，定下基调。" },
        },
      });
      expect(personalRes.ok).toBe(true);
      if (!personalRes.ok) return;

      // Curated list (`清单`) with empty intro + per-work note
      const listRes = await createSalonPost(client, {
        actor,
        rawInput: {
          channel: "threads",
          title: "冬夜荐读清单",
          bodyMarkdown: "",
          authorSlug: null,
          visibility: "public",
        },
        selection: {
          kind: "清单",
          slugs: ["work-beta", "work-alpha"],
          notes: { "work-beta": "适合雨夜慢读。" },
        },
      });
      expect(listRes.ok).toBe(true);
      if (!listRes.ok) return;

      // Ordinary discussion thread
      const threadRes = await createSalonPost(client, {
        actor,
        rawInput: {
          channel: "threads",
          title: "关于叙事节奏的讨论",
          bodyMarkdown: "大家怎么看长句与短句交替？",
          authorSlug: null,
          visibility: "public",
        },
      });
      expect(threadRes.ok).toBe(true);

      // Personal collection appears in FOLIOS collections with previewTitles and empty excerpt (no placeholder)
      const colItems = await folioCollections(client, false);
      expect(colItems).toHaveLength(1);
      expect(colItems[0]?.title).toBe("我的私人辑录");
      expect(colItems[0]?.excerpt).toBe("");
      expect(colItems[0]?.previewTitles).toEqual(["甲篇", "乙篇"]);

      // Personal collection does NOT pollute THREADS list or portal THREADS cabin
      const allThreads = await loadSalonThreadsView(client, null, {
        smartFilter: "all",
        sort: "activity",
      });
      expect(allThreads.items.map((i) => i.post.title)).not.toContain("我的私人辑录");
      expect(allThreads.items.map((i) => i.post.title)).toContain("冬夜荐读清单");
      expect(allThreads.items.map((i) => i.post.title)).toContain("关于叙事节奏的讨论");

      const portal = await loadSalonPortalView(client, null);
      expect(portal.latestThreads.map((i) => i.post.title)).not.toContain("我的私人辑录");

      // `lists` smart filter returns only 清单/书单/文章单
      const onlyLists = await loadSalonThreadsView(client, null, {
        smartFilter: "lists",
        sort: "activity",
      });
      expect(onlyLists.items.map((i) => i.post.title)).toEqual(["冬夜荐读清单"]);

      // Detail view projects slug-keyed collectionNotes and hides empty placeholder body
      const detail = await loadSalonThreadDetailView(client, null, listRes.postId);
      expect(detail?.item.post.bodyHtml).toBeNull();
      expect(detail?.item.post.collectionNotes).toEqual({ "work-beta": "适合雨夜慢读。" });

      // Draft preserves notes keyed by slug
      const draft = await collectionDraft(client, personalRes.postId, userId, true);
      expect(draft?.intro).toBe("");
      expect(draft?.notes).toEqual({ "work-alpha": "开篇之作，定下基调。" });
    } finally {
      client.close();
    }
  });

  it("enforces admin/moderation pin permissions, records audit logs, and pins across FOLIOS, NOTES, THREADS, and collections", async () => {
    const { client } = await createP2Database();
    try {
      const memberId = await seedUser(client, { username: "regular-member", role: "member" });
      const modId = await seedUser(client, { username: "mod-member", role: "member" });
      const adminId = await seedUser(client, { username: "super-admin", role: "admin" });
      await client.execute({
        sql: "INSERT INTO user_grants (user_id, grant_key, granted_by_id, created_at) VALUES (?, 'moderation', ?, ?)",
        args: [modId, adminId, "2026-12-20T00:00:00.000Z"],
      });

      const memberActor = {
        id: memberId,
        username: "regular-member",
        role: "member" as const,
        status: "active" as const,
      };
      const modActor = {
        id: modId,
        username: "mod-member",
        role: "member" as const,
        status: "active" as const,
      };
      const adminActor = {
        id: adminId,
        username: "super-admin",
        role: "admin" as const,
        status: "active" as const,
      };

      // Seed 2 folio works (older + newer)
      const authorId = await seedAuthor(client, { claimedByUserId: memberId, displayName: "白鹭" });
      const olderWorkId = await seedWork(client, {
        slug: "older-folio",
        title: "旧作",
        visibility: "published",
        initialPublishedAt: "2026-10-01T00:00:00.000Z",
      });
      const newerWorkId = await seedWork(client, {
        slug: "newer-folio",
        title: "新作",
        visibility: "published",
        initialPublishedAt: "2026-12-01T00:00:00.000Z",
      });
      await client.execute("UPDATE works SET folio_listed = 1 WHERE id IN (?, ?)", [
        olderWorkId,
        newerWorkId,
      ]);
      await seedWorkAuthor(client, { workId: olderWorkId, authorId, isRevealed: 1 });
      await seedWorkAuthor(client, { workId: newerWorkId, authorId, isRevealed: 1 });

      // Regular member cannot pin folio work
      const deniedFolio = await toggleFolioWorkPin(client, {
        actor: memberActor,
        workSlug: "older-folio",
        pinned: true,
      });
      expect(deniedFolio).toMatchObject({ ok: false, status: 403, code: "forbidden" });

      // Moderation grant holder CAN pin older folio work -> rises to slot #1 in preview and board
      const pinnedFolio = await toggleFolioWorkPin(client, {
        actor: modActor,
        workSlug: "older-folio",
        pinned: true,
      });
      expect(pinnedFolio).toMatchObject({ ok: true, workSlug: "older-folio", isPinned: true });

      const preview = await loadSalonFoliosPreview(client, null);
      expect(preview.entries[0]?.slug).toBe("older-folio");
      expect(preview.entries[0]?.isPinned).toBe(true);

      const board = await loadSalonFoliosView(client, null, parseSalonFoliosQuery({}));
      expect(board.entries[0]?.slug).toBe("older-folio");

      // Seed older & newer NOTES across two months
      const oldNote = await createSalonPost(client, {
        actor: memberActor,
        now: new Date("2026-10-10T00:00:00.000Z"),
        rawInput: {
          channel: "notes",
          title: null,
          bodyMarkdown: "十月旧随笔",
          authorSlug: null,
          visibility: "public",
        },
      });
      const newNote = await createSalonPost(client, {
        actor: memberActor,
        now: new Date("2026-12-10T00:00:00.000Z"),
        rawInput: {
          channel: "notes",
          title: null,
          bodyMarkdown: "十二月新随笔",
          authorSlug: null,
          visibility: "public",
        },
      });
      if (!oldNote.ok || !newNote.ok) throw new Error("seed notes failed");

      // Regular member denied pinning note
      const deniedPost = await toggleSalonPostPin(client, {
        actor: memberActor,
        postId: oldNote.postId,
        pinned: true,
      });
      expect(deniedPost).toMatchObject({ ok: false, status: 403, code: "forbidden" });

      // Admin pins October note -> rises to #1 in default /salon/notes view
      const pinnedNote = await toggleSalonPostPin(client, {
        actor: adminActor,
        postId: oldNote.postId,
        pinned: true,
      });
      expect(pinnedNote).toMatchObject({ ok: true, isPinned: true });

      const notesView = await loadSalonNotesView(client, adminActor, {});
      expect(notesView.items[0]?.postRef).toBe(oldNote.postId);
      expect(notesView.items[0]?.post.isPinned).toBe(true);
      expect(notesView.items[0]?.canPin).toBe(true);

      // Verify audit logs written
      const audits = await client.execute(
        "SELECT action, target_type FROM admin_audit_logs ORDER BY created_at ASC",
      );
      expect(audits.rows.map((r) => `${r["action"]}:${r["target_type"]}`)).toEqual(
        expect.arrayContaining(["folio_work_pin:work", "salon_post_pin:salon_post"]),
      );

      // Verify three-tier excerpt hierarchy caps
      expect(SALON_FOLIOS_SECONDARY_EXCERPT_MAX).toBeLessThan(SALON_FOLIOS_LEAD_EXCERPT_MAX);
      expect(SALON_FOLIOS_LEAD_EXCERPT_MAX).toBeLessThanOrEqual(SALON_FOLIOS_EXCERPT_MAX);
      expect(SALON_FOLIOS_EXCERPT_MAX).toBeLessThanOrEqual(100);
    } finally {
      client.close();
    }
  });
});
