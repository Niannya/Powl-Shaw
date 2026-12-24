import { z } from "@powlshaw/contracts";
import { withDevice, invalidInput } from "../../../../../server/mobile/session";
import { readingInteractionSql } from "../../../../../server/reading/permissions";
import { privateJson } from "../../../../../server/http/private-response";

const bookInput = z
  .object({
    bookSlug: z.string().trim().min(1).max(256).optional(),
    chapterIndex: z.number().int().positive().optional(),
  })
  .strict();

export async function POST(request: Request) {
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
    return privateJson({
      ref: String(ch["chapter_index"]),
      chapterId: String(ch["chapter_id"]),
      chapterIndex: Number(ch["chapter_index"]),
      contentRevision: Number(ch["content_revision"]),
      title: String(ch["title"]),
      html: String(ch["sanitized_html"]),
      version: Number(ch["content_revision"] ?? 1),
    });
  });
}
