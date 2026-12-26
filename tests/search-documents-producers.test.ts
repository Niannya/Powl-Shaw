/**
 * 01 §5.5 / §4 R7 — every indexable entity owns its document through one canonical producer.
 *
 * These tests exercise the real writers against the migrated schema, so the
 * document row and its FTS5 row are asserted together (rowid alignment), and the
 * body/excerpt are recomputed from the canonical extractor.
 */
import { beforeEach, describe, expect, it } from "vitest";

import type { DatabaseHandle, LibsqlClient } from "../packages/db/src/client";
import { buildSegmentedColumns } from "../apps/web/src/lib/server/search-segmenter";
import { buildSearchExcerpt, searchBodyText } from "../apps/web/src/lib/server/search-text";
import {
  rebuildBookChapterSearchDocument,
  rebuildEssaySearchDocument,
  rebuildSalonPostSearchDocument,
  rebuildWorkSearchDocument,
} from "../apps/web/src/server/search/documents";
import {
  P2_NOW,
  createP2Database,
  seedAuthor,
  seedReadingBook,
  seedReadingEssay,
  seedSalonPost,
  seedUser,
  seedWork,
} from "./helpers/p2-db";

let handle: DatabaseHandle;
let client: LibsqlClient;

beforeEach(async () => {
  handle = await createP2Database();
  client = handle.client;
});

async function readDocument(docType: string, entityId: string) {
  const result = await client.execute({
    sql: `SELECT sd.rowid, sd.visibility_scope, sd.is_spoiler_zone, sd.plain_excerpt_text,
                 f.title_seg_tokens, f.body_seg_tokens
            FROM search_documents sd
            LEFT JOIN search_documents_fts f ON f.rowid = sd.rowid
           WHERE sd.doc_type = ? AND sd.entity_id = ?`,
    args: [docType, entityId],
  });
  return result.rows[0];
}

async function countDocuments(docType: string, entityId: string): Promise<number> {
  const result = await client.execute({
    sql: "SELECT COUNT(*) AS count FROM search_documents WHERE doc_type = ? AND entity_id = ?",
    args: [docType, entityId],
  });
  return Number(result.rows[0]?.["count"] ?? 0);
}

describe("canonical work document", () => {
  it("writes a 200-code-point excerpt and the same body tokens the segmenter produces", async () => {
    const body = `<p>${"风吹过海面。".repeat(60)}</p>`;
    const workId = await seedWork(client, {
      title: "海边",
      contentHtml: body,
      visibility: "published",
    });

    await rebuildWorkSearchDocument(client, workId, P2_NOW);

    const document = await readDocument("work", workId);
    const plain = searchBodyText(body);
    const expected = buildSegmentedColumns(plain);
    expect(document).toMatchObject({
      visibility_scope: "public",
      is_spoiler_zone: 0,
      plain_excerpt_text: buildSearchExcerpt(plain),
      body_seg_tokens: expected.segTokens,
    });
    expect(Array.from(String(document?.["plain_excerpt_text"])).length).toBe(200);
  });

  it("converges idempotently: one document row, one FTS row, same rowid", async () => {
    const workId = await seedWork(client, { contentHtml: "<p>甲 乙 丙</p>" });
    await rebuildWorkSearchDocument(client, workId, P2_NOW);
    await rebuildWorkSearchDocument(client, workId, P2_NOW);

    expect(await countDocuments("work", workId)).toBe(1);
    const document = await readDocument("work", workId);
    expect(document?.["body_seg_tokens"]).toBeTruthy();
    const fts = await client.execute({
      sql: "SELECT COUNT(*) AS count FROM search_documents_fts WHERE rowid = ?",
      args: [Number(document?.["rowid"])],
    });
    expect(Number(fts.rows[0]?.["count"])).toBe(1);
  });

  it("maps members_only docs and deletes the document once the work is withdrawn to draft", async () => {
    const workId = await seedWork(client, { visibility: "members_only" });
    await rebuildWorkSearchDocument(client, workId, P2_NOW);
    expect((await readDocument("work", workId))?.["visibility_scope"]).toBe("members_only");

    await client.execute({
      sql: "UPDATE works SET visibility = 'draft', needs_search_reindex = 1 WHERE id = ?",
      args: [workId],
    });
    await rebuildWorkSearchDocument(client, workId, P2_NOW);
    expect(await countDocuments("work", workId)).toBe(0);
  });
});

describe("reading-room producers", () => {
  it("essay: spoiler zone flag, members scope and taken-down book removal", async () => {
    const userId = await seedUser(client);
    const authorId = await seedAuthor(client, { displayName: "评论者" });
    const bookId = await seedReadingBook(client, { uploadedById: userId, title: "共读之书" });
    const essayId = await seedReadingEssay(client, {
      bookId,
      authorId,
      contentHtml: "<p>读后感正文</p>",
      visibility: "members_only",
    });
    await client.execute({
      sql: "UPDATE reading_essays SET has_spoiler_warning = 1 WHERE id = ?",
      args: [essayId],
    });

    await rebuildEssaySearchDocument(client, essayId, P2_NOW);
    expect(await readDocument("essay", essayId)).toMatchObject({
      visibility_scope: "members_only",
      is_spoiler_zone: 1,
    });

    await client.execute({
      sql: "UPDATE reading_books SET status = 'taken_down' WHERE id = ?",
      args: [bookId],
    });
    await rebuildEssaySearchDocument(client, essayId, P2_NOW);
    expect(await countDocuments("essay", essayId)).toBe(0);
  });

  it("book_chapter: always members_only and removed when its book is taken down", async () => {
    const userId = await seedUser(client);
    const bookId = await seedReadingBook(client, { uploadedById: userId, title: "连载" });
    const chapterId = "chapter-search-doc";
    await client.execute({
      sql: `INSERT INTO reading_chapters
              (id, book_id, chapter_index, title, sanitized_html, word_count)
            VALUES (?, ?, 1, '第一章', '<p>章节正文</p>', 4)`,
      args: [chapterId, bookId],
    });

    await rebuildBookChapterSearchDocument(client, chapterId, P2_NOW);
    expect(await readDocument("book_chapter", chapterId)).toMatchObject({
      visibility_scope: "members_only",
    });

    await client.execute({
      sql: "UPDATE reading_books SET taken_down_at = ? WHERE id = ?",
      args: [P2_NOW, bookId],
    });
    await rebuildBookChapterSearchDocument(client, chapterId, P2_NOW);
    expect(await countDocuments("book_chapter", chapterId)).toBe(0);
  });
});

describe("salon producer", () => {
  it("indexes public notes and deletes soft-deleted posts", async () => {
    const userId = await seedUser(client);
    const postId = await seedSalonPost(client, {
      userId,
      title: "一则回声",
      bodyMarkdown: "沙龙正文",
      visibility: "public",
    });

    await rebuildSalonPostSearchDocument(client, postId, P2_NOW);
    const document = await readDocument("salon", postId);
    expect(document?.["visibility_scope"]).toBe("public");
    expect(document?.["body_seg_tokens"]).toBeTruthy();

    await client.execute({
      sql: "UPDATE salon_posts SET deleted_at = ? WHERE id = ?",
      args: [P2_NOW, postId],
    });
    await rebuildSalonPostSearchDocument(client, postId, P2_NOW);
    expect(await countDocuments("salon", postId)).toBe(0);
  });
});
