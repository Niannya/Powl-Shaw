/**
 * Regression checks for the database query optimizations across discovery,
 * search, author profiles, cron reindexing, reading chapter admin, adjacent
 * lookup, and time-machine queries.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { DatabaseHandle, LibsqlClient } from "../packages/db/src/client";
import { loadAuthorProfile } from "../apps/web/src/server/auth/author-profile";
import { reindexPendingWorks } from "../apps/web/src/server/events/cron";
import { getEventVolumeView } from "../apps/web/src/server/events/queries";
import { loadHomePageData } from "../apps/web/src/server/queries/home";
import {
  parseSearchFilter,
  searchDirectoryWorks,
} from "../apps/web/src/server/queries/search-directory";
import { loadPastHomeFeed } from "../apps/web/src/server/queries/time-machine";
import { loadWanderFragments } from "../apps/web/src/server/queries/wander";
import {
  listAdminReadingChapters,
  mutateAdminReadingChapter,
} from "../apps/web/src/server/reading/admin";
import { rebuildWorkSearchDocument } from "../apps/web/src/server/search/documents";
import { loadWorksFeed, loadAuthorFeed } from "../apps/web/src/server/seo/feed";
import { computeAdjacentNavigation, loadWorkBySlug } from "../apps/web/src/server/works/adjacent";
import { loadWorkReadingView } from "../apps/web/src/server/works/reading";
import {
  P2_NOW,
  createP2Database,
  isoAt,
  seedAuthor,
  seedEvent,
  seedSubmission,
  seedTrack,
  seedUser,
  seedWork,
  seedWorkAuthor,
} from "./helpers/p2-db";

let handle: DatabaseHandle;
let client: LibsqlClient;

function recordingClient(sink: string[]): LibsqlClient {
  return {
    execute: (stmt: string | { sql: string }) => {
      sink.push(typeof stmt === "string" ? stmt : stmt.sql);
      return client.execute(stmt as never);
    },
    transaction: async (mode: "read" | "write" | "deferred") => {
      sink.push(`BEGIN:${mode}`);
      const tx = await client.transaction(mode);
      return {
        execute: (stmt: string | { sql: string }) => {
          sink.push(typeof stmt === "string" ? stmt : stmt.sql);
          return tx.execute(stmt as never);
        },
        commit: () => tx.commit(),
        rollback: () => tx.rollback(),
      };
    },
  } as unknown as LibsqlClient;
}

beforeEach(async () => {
  handle = await createP2Database();
  client = handle.client;
});

afterEach(async () => {
  await handle.client.close();
});

describe("query optimizations", () => {
  it("eliminates SELECT w.* across home, wander, search-directory, event volume, feed and author profile", async () => {
    const userId = await seedUser(client, { username: "opt-owner", role: "admin" });
    await client.execute({
      sql: `UPDATE users SET public_profile_slug = 'opt-home', profile_nickname = '优化作者' WHERE id = ?`,
      args: [userId],
    });
    const authorId = await seedAuthor(client, {
      slug: "opt-pen",
      displayName: "优化笔名",
      claimedByUserId: userId,
    });
    const workId = await seedWork(client, {
      slug: "opt-work-1",
      title: "轻载作品",
      contentHtml: "<p>这是一段足够长的测试句子，用于空房间摘句与订阅摘要生成。</p>".repeat(5),
      initialPublishedAt: isoAt(0),
    });
    await seedWorkAuthor(client, { workId, authorId, isRevealed: 1 });
    await rebuildWorkSearchDocument(client, workId, P2_NOW);
    const eventId = await seedEvent(client, { slug: "opt-event", status: "archived" });
    const trackId = await seedTrack(client, { eventId, slug: "main" });
    await seedSubmission(client, { eventId, trackId, workId });

    const calls: Array<{ name: string; sqls: string[] }> = [];
    const run = async (name: string, fn: (c: LibsqlClient) => Promise<unknown>) => {
      const sqls: string[] = [];
      await fn(recordingClient(sqls));
      calls.push({ name, sqls });
    };

    await run("home", (c) => loadHomePageData(c));
    await run("wander", (c) => loadWanderFragments(c));
    await run("search-directory", (c) => searchDirectoryWorks(c, parseSearchFilter({ q: "轻" })));
    await run("event-volume", (c) => getEventVolumeView(c, { eventSlug: "opt-event" }));
    await run("works-feed", (c) => loadWorksFeed(c, "https://powlshaw.com"));
    await run("author-feed", (c) => loadAuthorFeed(c, "https://powlshaw.com", "opt-home"));
    await run("author-profile", (c) => loadAuthorProfile(c, "opt-home"));

    for (const { name, sqls } of calls) {
      const bad = sqls.filter((sql) => /\bSELECT\s+(?:DISTINCT\s+)?w\.\*/i.test(sql));
      expect(bad, `${name} still used SELECT w.*`).toEqual([]);
    }
  });

  it("search-directory LIKE fallback uses uncorrelated IN subquery and keeps blind isolation", async () => {
    const userId = await seedUser(client, { username: "sd-owner" });
    const authorId = await seedAuthor(client, {
      slug: "sd-pen",
      displayName: "测试笔名",
      claimedByUserId: userId,
    });
    const pubId = await seedWork(client, {
      slug: "sd-pub",
      title: "公开稿",
      contentHtml: "<p>雾夜灯塔</p>",
      initialPublishedAt: isoAt(0),
    });
    await seedWorkAuthor(client, { workId: pubId, authorId, isRevealed: 1 });
    await rebuildWorkSearchDocument(client, pubId, P2_NOW);

    const sealedId = await seedWork(client, {
      slug: "sd-sealed",
      title: "雾中保密",
      contentHtml: "<p>雾夜机密</p>",
      visibility: "submitted_sealed",
    });
    await seedWorkAuthor(client, {
      workId: sealedId,
      authorId,
      isRevealed: 0,
      stageAliasCode: "匿名甲",
    });
    await rebuildWorkSearchDocument(client, sealedId, P2_NOW);

    const sqls: string[] = [];
    const res = await searchDirectoryWorks(recordingClient(sqls), parseSearchFilter({ q: "雾" }));
    expect(res.totalCount).toBe(1);
    expect(res.groups[0]?.items[0]).toMatchObject({ slug: "sd-pub" });
    // The token scan is shared. Both count and page still use uncorrelated work IDs.
    expect(sqls.filter((s) => s.includes("search_documents_fts"))).toHaveLength(1);
    const documentQueries = sqls.filter((s) => s.includes("FROM search_documents sd"));
    expect(documentQueries).toHaveLength(2);
    for (const sql of documentQueries) {
      expect(sql).toContain("sd.rowid IN (SELECT value FROM json_each(?))");
      expect(sql).toContain("w.id IN (");
      expect(sql).not.toContain("sd.entity_id = w.id");
    }
  });

  it("loadAuthorProfile probes public_profile_slug first without json_each and handles malformed merged JSON", async () => {
    const userId = await seedUser(client, { username: "ap-owner" });
    await client.execute({
      sql: `UPDATE users
               SET public_profile_slug = 'ap-slug',
                   profile_nickname = '直达作者',
                   profile_merged_slugs_json = '{broken'
             WHERE id = ?`,
      args: [userId],
    });
    const penId = await seedAuthor(client, {
      slug: "ap-pen-old",
      displayName: "旧笔名",
      claimedByUserId: userId,
    });
    expect(penId.length).toBeGreaterThan(0);

    const directSqls: string[] = [];
    const direct = await loadAuthorProfile(recordingClient(directSqls), "ap-slug");
    expect(direct?.author.slug).toBe("ap-slug");
    expect(directSqls.some((s) => s.includes("json_each"))).toBe(false);

    const penSqls: string[] = [];
    const byPen = await loadAuthorProfile(recordingClient(penSqls), "ap-pen-old");
    expect(byPen?.author.slug).toBe("ap-slug");
    expect(byPen?.redirectTo).toBe("/authors/ap-slug");
    expect(penSqls.some((s) => s.includes("json_each"))).toBe(false);

    // Unknown slug must not 500 even when another user has malformed merged JSON.
    const miss = await loadAuthorProfile(client, "does-not-exist");
    expect(miss).toBeNull();
  });

  it("reindexPendingWorks commits pending works in chunks of at most 5", async () => {
    for (let i = 0; i < 12; i += 1) {
      const id = await seedWork(client, {
        slug: `chunk-work-${i}`,
        title: `分批作品 ${i}`,
        contentHtml: `<p>分批正文 ${i}</p>`,
      });
      await client.execute({
        sql: "UPDATE works SET needs_search_reindex = 1 WHERE id = ?",
        args: [id],
      });
    }
    const sqls: string[] = [];
    const res = await reindexPendingWorks(recordingClient(sqls), {
      now: new Date(P2_NOW),
      limit: 20,
    });
    expect(res.reindexedWorks).toBe(12);
    const txCount = sqls.filter((s) => s === "BEGIN:write").length;
    expect(txCount).toBe(3); // 5 + 5 + 2
  });

  it("reading/admin uses bounded preview head and compacts chapters cleanly", async () => {
    const adminId = await seedUser(client, { username: "rd-admin", role: "admin" });
    await client.execute({
      sql: `INSERT INTO reading_books (id, slug, title, book_author, intro_markdown, schedule_weeks_json, status, access_mode, copyright_basis, copyright_note, total_chapters, uploaded_by_id, created_at)
            VALUES ('rb-opt', 'opt-book', '校对书', '作者', '', '[]', 'active', 'enrolled_only', 'public_domain', '', 3, ?, ?)`,
      args: [adminId, P2_NOW],
    });
    for (let i = 1; i <= 3; i += 1) {
      await client.execute({
        sql: `INSERT INTO reading_chapters (id, book_id, chapter_index, title, sanitized_html, word_count)
              VALUES (?, 'rb-opt', ?, ?, ?, 10)`,
        args: [`rc-opt-${i}`, i, `第${i}章`, `<p>${"字".repeat(600)}</p>`],
      });
    }
    const listSqls: string[] = [];
    const listed = await listAdminReadingChapters(recordingClient(listSqls), "opt-book");
    expect(listed).toHaveLength(3);
    expect(listSqls.some((s) => s.includes("substr(c.sanitized_html"))).toBe(true);

    const mutated = await mutateAdminReadingChapter(client, adminId, "opt-book", {
      action: "delete",
      chapterId: "rc-opt-2",
    });
    expect(mutated.ok).toBe(true);
    if (mutated.ok) {
      expect(mutated.totalChapters).toBe(2);
      expect(mutated.chapters.map((c) => [c.id, c.chapterIndex])).toEqual([
        ["rc-opt-1", 1],
        ["rc-opt-3", 2],
      ]);
    }
  });

  it("loadWorkReadingView merges work_marks count/tag queries and adjacent uses LIMIT probes", async () => {
    const userId = await seedUser(client, { username: "wr-owner" });
    const authorId = await seedAuthor(client, {
      slug: "wr-pen",
      displayName: "读本笔名",
      claimedByUserId: userId,
    });
    const w1 = await seedWork(client, { slug: "wr-a", title: "甲", initialPublishedAt: isoAt(0) });
    const w2 = await seedWork(client, { slug: "wr-b", title: "乙", initialPublishedAt: isoAt(1) });
    const w3 = await seedWork(client, { slug: "wr-c", title: "丙", initialPublishedAt: isoAt(2) });
    for (const wid of [w1, w2, w3]) {
      await seedWorkAuthor(client, { workId: wid, authorId, isRevealed: 1 });
    }
    await client.execute({
      sql: `INSERT INTO work_marks (id, user_id, author_id, target_type, target_id, liked, read_status, tags_json, short_memo, is_public, updated_at)
            VALUES ('wm-1', ?, ?, 'work', ?, 1, 'done', '["奇幻","短篇"]', '', 1, ?)`,
      args: [userId, authorId, w2, P2_NOW],
    });

    const readingSqls: string[] = [];
    const view = await loadWorkReadingView(recordingClient(readingSqls), {
      slug: "wr-b",
      viewer: null,
    });
    expect(view?.markSummary.likesCount).toBe(1);
    expect(view?.markSummary.doneCount).toBe(1);
    expect(view?.markSummary.topTags).toEqual([
      { tag: "奇幻", count: 1 },
      { tag: "短篇", count: 1 },
    ]);
    const markSelects = readingSqls.filter((s) => s.includes("FROM work_marks"));
    // One combined counts+tags query + one recent memos query = 2 (down from 3).
    expect(markSelects.length).toBe(2);

    const adjSqls: string[] = [];
    const workRow = await loadWorkBySlug(client, "wr-b");
    const adj = await computeAdjacentNavigation(recordingClient(adjSqls), {
      work: workRow!,
      viewerMember: null,
    });
    expect(adj.prevWork?.slug).toBe("wr-a");
    expect(adj.nextWork?.slug).toBe("wr-c");
    const neighborProbes = adjSqls.filter((s) => s.includes("FROM works") && s.includes("LIMIT ?"));
    expect(neighborProbes.length).toBe(2);
  });

  it("time-machine guards first_chapter_preview with structure_mode = 'multi_chapter'", async () => {
    const sqls: string[] = [];
    await loadPastHomeFeed(recordingClient(sqls));
    const snapshotSql = sqls.find((s) => s.includes("first_chapter_preview"));
    expect(snapshotSql).toBeDefined();
    expect(snapshotSql).toContain("w.structure_mode = 'multi_chapter'");
  });
});
