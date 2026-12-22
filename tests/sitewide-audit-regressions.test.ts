import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  formatVisibleDisplayName,
  isValidDisplayName,
  penNameSchema,
  submitPenNameClaimInputSchema,
} from "@powlshaw/contracts";
import { ensureFtsTable, upsertFtsRow } from "../packages/db/src/fts.js";
import { buildSegmentedColumns } from "../apps/web/src/lib/server/search-segmenter.js";
import {
  buildSearchMatchExpression,
  searchPublicGroups,
} from "../apps/web/src/server/queries/search.js";
import {
  parseSearchFilter,
  searchDirectoryWorks,
} from "../apps/web/src/server/queries/search-directory.js";
import { loadAskboxPage } from "../apps/web/src/server/askbox/page.js";
import { works as searchAskboxWorks } from "../apps/web/src/server/askbox/targets.js";
import { formatClaimProofNote, parseClaimMode } from "../apps/web/src/server/auth/claims.js";
import { editPenNames } from "../apps/web/src/server/works/pen-names.js";
import { sanitizeSovereignDump, type DatabaseDump } from "../apps/web/src/server/backup/bundle.js";
import { searchReadingBook } from "../apps/web/src/server/reading/search.js";
import {
  createP2Database,
  isoAt,
  seedAuthor,
  seedReadingBook,
  seedUser,
  seedWork,
  seedWorkAuthor,
} from "./helpers/p2-db.js";

type Db = Awaited<ReturnType<typeof createP2Database>>;

async function indexWorkDoc(
  db: Db,
  rowid: number,
  workId: string,
  title: string,
  body: string,
): Promise<void> {
  await db.client.execute({
    sql: `INSERT INTO search_documents
            (rowid, doc_type, entity_id, related_work_id, visibility_scope, is_spoiler_zone, plain_excerpt_text, updated_at)
          VALUES (?, 'work', ?, ?, 'public', 0, ?, ?)`,
    args: [rowid, workId, workId, body.slice(0, 200), isoAt()],
  });
  const t = buildSegmentedColumns(title);
  const b = buildSegmentedColumns(body);
  await upsertFtsRow(db.db, {
    rowid,
    titleSegTokens: t.segTokens,
    titleBigramTokens: t.bigramTokens,
    bodySegTokens: b.segTokens,
    bodyBigramTokens: b.bigramTokens,
  });
}

describe("sitewide audit regressions", () => {
  let db: Db;

  beforeEach(async () => {
    db = await createP2Database();
    await ensureFtsTable(db.db);
  });

  afterEach(async () => {
    await db.client.close();
  });

  it("ranks exact single-char title 《栎》 first above newer body matches in both full-text and directory search", async () => {
    const exactTitleId = await seedWork(db.client, {
      slug: "fixture-exact",
      title: "栎",
      visibility: "published",
      initialPublishedAt: "2025-01-01T00:00:00.000Z",
    });
    await indexWorkDoc(db, 1, exactTitleId, "栎", "合成样本甲。");

    const relatedTitleId = await seedWork(db.client, {
      slug: "fixture-related",
      title: "栎树",
      visibility: "published",
      initialPublishedAt: "2026-01-01T00:00:00.000Z",
    });
    await indexWorkDoc(db, 2, relatedTitleId, "栎树", "合成样本乙。");

    for (let i = 0; i < 12; i += 1) {
      const newerId = await seedWork(db.client, {
        slug: `newer-body-match-${i}`,
        title: `较新作品 ${i}`,
        visibility: "published",
        initialPublishedAt: `2026-06-${String(i + 1).padStart(2, "0")}T00:00:00.000Z`,
      });
      await indexWorkDoc(db, 10 + i, newerId, `较新作品 ${i}`, `样本正文提及栎树 ${i}。`);
    }

    const groups = await searchPublicGroups(db.client, null, "栎", 8);
    expect(groups.works.length).toBe(8);
    expect(groups.works[0]?.title).toBe("栎");
    expect(groups.works[1]?.title).toBe("栎树");

    const dir = await searchDirectoryWorks(db.client, parseSearchFilter({ q: "栎" }));
    expect(dir.totalCount).toBe(14);
    expect(dir.groups[0]?.items[0]?.title).toBe("栎");
    expect(dir.groups[0]?.items[1]?.title).toBe("栎树");

    const askboxHits = await searchAskboxWorks(db.client, null, { q: "栎" });
    expect(askboxHits[0]?.work.title).toBe("栎");
  });

  it("finds active user homepages by nickname, homepage slug, or pen name even with 0 published works, without exposing login username", async () => {
    const noWorkUser = await seedUser(db.client, { username: "login-fixture-a" });
    await db.client.execute({
      sql: "UPDATE users SET public_profile_slug = 'fixture-profile-a', profile_nickname = '示例读者甲' WHERE id = ?",
      args: [noWorkUser],
    });

    const renamedUser = await seedUser(db.client, { username: "login-fixture-b" });
    await db.client.execute({
      sql: "UPDATE users SET public_profile_slug = 'fixture-profile-b', profile_nickname = '示例乙🌦️' WHERE id = ?",
      args: [renamedUser],
    });
    const penId = await seedAuthor(db.client, {
      slug: "fixture-pen-b",
      displayName: "测试署名乙",
      claimedByUserId: renamedUser,
    });
    const workId = await seedWork(db.client, {
      slug: "fixture-work-b",
      title: "合成样章",
      visibility: "published",
    });
    await seedWorkAuthor(db.client, { workId, authorId: penId });

    const byNick = await searchPublicGroups(db.client, null, "示例读者甲");
    expect(byNick.authors).toHaveLength(1);
    expect(byNick.authors[0]?.href).toBe("/authors/fixture-profile-a");

    const bySlug = await searchPublicGroups(db.client, null, "fixture-profile-a");
    expect(bySlug.authors[0]?.href).toBe("/authors/fixture-profile-a");

    const byEmojiNick = await searchPublicGroups(db.client, null, "示例乙");
    expect(byEmojiNick.authors.some((a) => a.href === "/authors/fixture-profile-b")).toBe(true);

    const byPen = await searchPublicGroups(db.client, null, "测试署名乙");
    expect(
      byPen.authors.some(
        (a) => a.href === "/authors/fixture-profile-b" && a.title === "测试署名乙",
      ),
    ).toBe(true);

    const byPrivateLogin = await searchPublicGroups(db.client, null, "login-fixture-a");
    expect(byPrivateLogin.authors).toEqual([]);

    // Full-width CJK punctuation must match raw & NFKC queries,
    // malformed JSON profile columns must not break search, and pens used only on sealed works must stay private.
    const adminLike = await seedUser(db.client, { username: "login-fixture-c" });
    await db.client.execute({
      sql: `UPDATE users
               SET public_profile_slug = 'fixture-profile-c',
                   profile_nickname = '样例（丙）',
                   profile_hidden_author_ids_json = '{bad-json',
                   profile_merged_slugs_json = '{bad-json'
             WHERE id = ?`,
      args: [adminLike],
    });
    const blindPen = await seedAuthor(db.client, {
      slug: "blind-secret-pen",
      displayName: "盲审秘密马甲",
      claimedByUserId: adminLike,
      linkVisibility: "public_grouped",
    });
    const blindWork = await seedWork(db.client, {
      slug: "blind-work-sealed",
      title: "盲审稿",
      visibility: "submitted_sealed",
    });
    await seedWorkAuthor(db.client, { workId: blindWork, authorId: blindPen });
    expect(await searchAskboxWorks(db.client, null, { q: "盲审稿" })).toEqual([]);

    const byFullWidth = await searchPublicGroups(db.client, null, "样例（丙）");
    expect(byFullWidth.authors).toHaveLength(1);
    expect(byFullWidth.authors[0]?.href).toBe("/authors/fixture-profile-c");
    expect(byFullWidth.authors[0]?.subtitleMeta ?? "").not.toContain("盲审秘密马甲");
    const byBlindPen = await searchPublicGroups(db.client, null, "盲审秘密马甲");
    expect(byBlindPen.authors).toEqual([]);
  });

  it("never emits standalone _s_ sentinel tokens into FTS5 MATCH expressions", () => {
    const expr = buildSearchMatchExpression("a b");
    expect(expr).not.toContain('"_s_"');
    const cjkPunct = buildSearchMatchExpression("我，你");
    expect(cjkPunct).not.toContain('"_s_"');
    const twoSentence = buildSearchMatchExpression("夜航。星图");
    expect(twoSentence).toContain("_s_");
    expect(twoSentence).not.toContain('"_s_"');
  });

  it("rejects whitespace, Hangul filler (U+3164), Braille blank, ZWSP, and bidi override in pen names & claims", () => {
    const invalidSamples = [
      "   ",
      "\u3000\u3000",
      "\u3164\u3164\u3164\u3164",
      "\u2800\u2800",
      "\u200B",
      "Alice\u200B",
      "Alice\u202Eecila",
      "\u200D\u200D",
    ];
    for (const sample of invalidSamples) {
      expect(isValidDisplayName(sample, 24)).toBe(false);
      expect(penNameSchema.safeParse(sample).success).toBe(false);
      expect(
        submitPenNameClaimInputSchema.safeParse({
          targetWorkSlugs: ["some-work"],
          preferredPenName: sample,
        }).success,
      ).toBe(false);
    }

    for (const valid of ["样例署名", "示例乙🌦️", "🌱", "Sample Name", "样例（丙）"]) {
      expect(isValidDisplayName(valid, 24)).toBe(true);
      expect(penNameSchema.safeParse(valid).success).toBe(true);
    }

    expect(formatVisibleDisplayName("\u3164\u3164\u3164\u3164")).toBe("空白");
  });

  it("downgrades approved [PS_CLAIM_V1:legacy:...] claims to work_first when merging pens", async () => {
    const userId = await seedUser(db.client, { username: "merger" });
    const penFrom = await seedAuthor(db.client, {
      slug: "pen-from",
      displayName: "旧笔名",
      claimedByUserId: userId,
    });
    const penTo = await seedAuthor(db.client, {
      slug: "pen-to",
      displayName: "主笔名",
      claimedByUserId: userId,
    });
    const wFrom = await seedWork(db.client, { slug: "w-from", title: "旧作" });
    await seedWorkAuthor(db.client, { workId: wFrom, authorId: penFrom });

    const note = formatClaimProofNote("旧笔名", "历史认领", "legacy");
    await db.client.execute({
      sql: `INSERT INTO pen_name_claims
              (id, user_id, author_id, target_work_ids_json, requested_link_visibility, proof_note, status, created_at)
            VALUES ('claim-legacy-1', ?, ?, '[]', 'public_grouped', ?, 'approved', ?)`,
      args: [userId, penFrom, note, isoAt()],
    });

    const outcome = await editPenNames(db.client, userId, {
      action: "merge",
      version: 0,
      pen: "pen-from",
      target: "pen-to",
    });
    expect(outcome.ok).toBe(true);

    const row = (
      await db.client.execute({
        sql: "SELECT author_id, target_work_ids_json, proof_note FROM pen_name_claims WHERE id = 'claim-legacy-1'",
      })
    ).rows[0];
    expect(row?.["author_id"]).toBe(penTo);
    expect(parseClaimMode(String(row?.["proof_note"] ?? ""))).toBe("work_first");
    expect(JSON.parse(String(row?.["target_work_ids_json"] ?? "[]"))).toEqual([wFrom]);
  });

  it("loads selectable author dropdown directory on /askbox?mode=person respecting visibility", async () => {
    const uOpen = await seedUser(db.client, { username: "ask-u1" });
    await db.client.execute({
      sql: "UPDATE users SET public_profile_slug = 'open-author', profile_nickname = '开放作者', askbox_enabled = 1 WHERE id = ?",
      args: [uOpen],
    });
    const uPaused = await seedUser(db.client, { username: "ask-u2" });
    await db.client.execute({
      sql: "UPDATE users SET public_profile_slug = 'paused-author', profile_nickname = '暂停作者', askbox_enabled = 0 WHERE id = ?",
      args: [uPaused],
    });

    const page = await loadAskboxPage(db.client, null, { mode: "person" });
    expect(page.peopleDirectory).toBeDefined();
    expect(page.peopleDirectory?.map((p) => p.slug)).toEqual(["open-author", "paused-author"]);
    expect(page.peopleDirectory?.[0]?.enabled).toBe(true);
    expect(page.peopleDirectory?.[1]?.enabled).toBe(false);
  });

  it("strips private drafts, rate limits, RSS/reset tokens, and private_self bubbles from sovereign archive", () => {
    const dump: DatabaseDump = {
      formatVersion: 1,
      capturedAt: isoAt(),
      tables: [
        {
          name: "users",
          rows: [
            {
              id: "u1",
              username: "one",
              password_hash: "p",
              reset_token_hash: "r",
              reset_expires_at: "t",
              inbox_rss_token_hash: "rss",
            },
          ],
        },
        {
          name: "authors",
          rows: [
            {
              id: "a1",
              display_name: "甲",
              claimed_by_user_id: "u1",
              inbox_rss_token_hash: "arss",
            },
          ],
        },
        { name: "work_drafts", rows: [{ id: "d1", draft_title: "秘密草稿" }] },
        { name: "notifications", rows: [{ id: "n1", target_type: "work" }] },
        {
          name: "margin_bubbles",
          rows: [
            { id: "b1", visibility: "co_reading_shared", note_text: "公开批注" },
            { id: "b2", visibility: "private_self", note_text: "私密笔记" },
          ],
        },
      ],
    };
    const archive = sanitizeSovereignDump(dump, "20261220");
    const byName = new Map(archive.tables.map((t) => [t.name, t.rows]));
    expect(byName.has("work_drafts")).toBe(false);
    expect(byName.has("notifications")).toBe(false);
    expect(byName.get("users")).toEqual([{ id: "u1" }]);
    expect(byName.get("authors")).toEqual([{ id: "a1", display_name: "甲" }]);
    expect(byName.get("margin_bubbles")).toEqual([
      { id: "b1", visibility: "co_reading_shared", note_text: "公开批注" },
    ]);
  });

  it("matches renamed user live profile_nickname and returns paragraphIndex in co-reading bubble search", async () => {
    const userId = await seedUser(db.client, { username: "reader-rename" });
    await db.client.execute({
      sql: "UPDATE users SET public_profile_slug = 'reader-rename', profile_nickname = '新昵称读者' WHERE id = ?",
      args: [userId],
    });
    const bookId = await seedReadingBook(db.client, {
      slug: "book-search-test",
      title: "共读测试书",
      status: "active",
      uploadedById: userId,
    });
    await db.client.execute({
      sql: "UPDATE reading_books SET total_chapters = 1 WHERE id = ?",
      args: [bookId],
    });
    await db.client.execute({
      sql: "INSERT INTO reading_chapters (id, book_id, chapter_index, title, sanitized_html, word_count) VALUES ('ch-1', ?, 1, '第一章', '<p>星海测试</p>', 4)",
      args: [bookId],
    });
    await db.client.execute({
      sql: "INSERT INTO reading_enrollments (id, book_id, user_id, last_chapter_index, spoiler_lock_enabled, enrolled_at, updated_at) VALUES ('enr-1', ?, ?, 1, 1, ?, ?)",
      args: [bookId, userId, isoAt(), isoAt()],
    });
    await db.client.execute({
      sql: `INSERT INTO margin_bubbles
              (id, target_type, target_id, user_id, display_name, quote_exact, note_text, visibility, paragraph_index, created_at, updated_at)
            VALUES ('mb-1', 'book_chapter', 'ch-1', ?, '旧名字', '星海', '批注内容', 'co_reading_shared', 3, ?, ?)`,
      args: [userId, isoAt(), isoAt()],
    });

    const res = await searchReadingBook(db.client, userId, "book-search-test", {
      scope: "bubbles",
      q: "新昵称读者",
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.bubbleHits).toHaveLength(1);
      expect(res.bubbleHits[0]?.displayName).toBe("新昵称读者");
      expect(res.bubbleHits[0]?.paragraphIndex).toBe(3);
    }
  });
});
