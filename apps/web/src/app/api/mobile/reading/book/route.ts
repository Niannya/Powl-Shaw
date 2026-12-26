import { z } from "@powlshaw/contracts";
import { withDevice, invalidInput } from "../../../../../server/mobile/session";
import { WITHDRAWN_BUBBLE_PLACEHOLDER } from "../../../../../server/reading/bubbles";
import { readingInteractionSql } from "../../../../../server/reading/permissions";
import { compatibleV3 } from "../../../../../server/mobile/v3-auth-reading";
import { privateJson } from "../../../../../server/http/private-response";

const bookInput = z
  .object({
    bookSlug: z.string().trim().min(1).max(256).optional(),
    chapterIndex: z.number().int().positive().optional(),
  })
  .strict();

export const POST = compatibleV3("POST reading/book", legacy);
async function legacy(request: Request) {
  return withDevice(request, async (client, userId) => {
    const parsed = bookInput.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return invalidInput();
    const { bookSlug, chapterIndex } = parsed.data;

    // Mode 0: list authenticated member's live enrolled co-reading books (fresh-account discovery)
    if (!bookSlug) {
      if (chapterIndex !== undefined) return invalidInput();
      const res = await client.execute({
        sql: `SELECT b.id, b.slug, b.title, b.book_author, b.content_revision
                FROM reading_books b
                JOIN users viewer ON viewer.id = ?
                JOIN reading_enrollments enr ON enr.book_id = b.id AND enr.user_id = viewer.id
               WHERE ${readingInteractionSql()}
               ORDER BY enr.enrolled_at DESC, b.id DESC`,
        args: [userId],
      });
      return privateJson({
        books: res.rows.map((row) => ({
          id: String(row["id"]),
          slug: String(row["slug"]),
          title: String(row["title"]),
          bookAuthor: String(row["book_author"]),
          contentRevision: Number(row["content_revision"] ?? 1),
        })),
      });
    }

    // Mode 1: single atomic query joining authorization (`readingInteractionSql`) + manifest chapters
    if (chapterIndex === undefined) {
      const res = await client.execute({
        sql: `SELECT b.title AS book_title, b.content_revision,
                     c.id AS chapter_id, c.chapter_index, c.title AS chapter_title
                FROM reading_books b
                JOIN users viewer ON viewer.id = ?
                JOIN reading_enrollments enr ON enr.book_id = b.id AND enr.user_id = viewer.id
                LEFT JOIN reading_chapters c ON c.book_id = b.id
               WHERE b.slug = ? AND ${readingInteractionSql()}
               ORDER BY c.chapter_index ASC`,
        args: [userId, bookSlug],
      });
      if (res.rows.length === 0) {
        const statusRes = await client.execute({
          sql: "SELECT status FROM reading_books WHERE slug = ?",
          args: [bookSlug],
        });
        if (statusRes.rows[0]?.["status"] === "taken_down") {
          return privateJson({ error: "taken_down" }, 410);
        }
        return privateJson({ error: "not_found" }, 404);
      }
      const first = res.rows[0]!;
      const revision = Number(first["content_revision"] ?? 1);
      return privateJson({
        title: String(first["book_title"]),
        contentRevision: revision,
        chapters: res.rows
          .filter((row) => row["chapter_index"] !== null)
          .map((row) => ({
            ref: String(row["chapter_index"]),
            chapterId: String(row["chapter_id"]),
            chapterIndex: Number(row["chapter_index"]),
            contentRevision: revision,
            title: String(row["chapter_title"]),
            version: revision,
          })),
      });
    }

    // Mode 2: single atomic query joining authorization (`readingInteractionSql`) + chapter HTML
    // Guarantees zero TOCTOU race if a book is taken down concurrently!
    const chRes = await client.execute({
      sql: `SELECT b.content_revision, c.id AS chapter_id, c.chapter_index, c.title, c.sanitized_html
              FROM reading_books b
              JOIN users viewer ON viewer.id = ?
              JOIN reading_enrollments enr ON enr.book_id = b.id AND enr.user_id = viewer.id
              JOIN reading_chapters c ON c.book_id = b.id AND c.chapter_index = ?
             WHERE b.slug = ? AND ${readingInteractionSql()}`,
      args: [userId, chapterIndex, bookSlug],
    });
    const ch = chRes.rows[0];
    if (!ch) {
      const statusRes = await client.execute({
        sql: "SELECT status FROM reading_books WHERE slug = ?",
        args: [bookSlug],
      });
      if (statusRes.rows[0]?.["status"] === "taken_down") {
        return privateJson({ error: "taken_down" }, 410);
      }
      return privateJson({ error: "not_found" }, 404);
    }
    const chapterId = String(ch["chapter_id"]);
    const bubblesRes = await client.execute({
      sql: `SELECT id, display_name, quote_exact, note_text, paragraph_index, created_at
              FROM margin_bubbles
             WHERE target_type = 'book_chapter'
               AND target_id = ?
               AND visibility = 'co_reading_shared'
               AND note_text <> ?
             ORDER BY created_at DESC, id DESC
             LIMIT 100`,
      args: [chapterId, WITHDRAWN_BUBBLE_PLACEHOLDER],
    });
    return privateJson({
      ref: String(ch["chapter_index"]),
      chapterId,
      chapterIndex: Number(ch["chapter_index"]),
      contentRevision: Number(ch["content_revision"]),
      title: String(ch["title"]),
      html: String(ch["sanitized_html"]),
      version: Number(ch["content_revision"] ?? 1),
      sharedBubbles: bubblesRes.rows.map((row) => ({
        id: String(row["id"]),
        author: String(row["display_name"] ?? "共读成员"),
        quote: String(row["quote_exact"] ?? ""),
        body: String(row["note_text"] ?? ""),
        paragraphIndex: Number(row["paragraph_index"] ?? 0),
        createdAt: String(row["created_at"] ?? ""),
      })),
    });
  });
}
