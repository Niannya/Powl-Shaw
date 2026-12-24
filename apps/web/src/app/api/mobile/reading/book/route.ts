import { z } from "@powlshaw/contracts";
import { withDevice, invalidInput } from "../../../../../server/mobile/session";
import { readingInteractionSql } from "../../../../../server/reading/permissions";
import { privateJson } from "../../../../../server/http/private-response";

const bookInput = z
  .object({
    bookSlug: z.string().trim().min(1).max(256),
    chapterIndex: z.number().int().positive().optional(),
  })
  .strict();

export async function POST(request: Request) {
  return withDevice(request, async (client, userId) => {
    const parsed = bookInput.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return invalidInput();
    const { bookSlug, chapterIndex } = parsed.data;

    const statusCheck = await client.execute({
      sql: "SELECT id, status, title, content_revision FROM reading_books WHERE slug=?",
      args: [bookSlug],
    });
    const rawBook = statusCheck.rows[0];
    if (!rawBook) return privateJson({ error: "not_found" }, 404);
    if (rawBook["status"] === "taken_down") return privateJson({ error: "taken_down" }, 410);

    const authCheck = await client.execute({
      sql: `SELECT b.id, b.title, b.content_revision
              FROM reading_books b
              JOIN users viewer ON viewer.id = ?
              JOIN reading_enrollments enr ON enr.book_id = b.id AND enr.user_id = viewer.id
             WHERE b.slug = ? AND ${readingInteractionSql()}`,
      args: [userId, bookSlug],
    });
    const book = authCheck.rows[0];
    if (!book) return privateJson({ error: "not_found" }, 404);

    const bookId = String(book["id"]);
    const revision = Number(book["content_revision"] ?? 1);

    if (chapterIndex === undefined) {
      const chapters = await client.execute({
        sql: "SELECT chapter_index, title FROM reading_chapters WHERE book_id=? ORDER BY chapter_index ASC",
        args: [bookId],
      });
      return privateJson({
        title: String(book["title"]),
        contentRevision: revision,
        chapters: chapters.rows.map((row) => ({
          ref: String(row["chapter_index"]),
          title: String(row["title"]),
          version: revision,
        })),
      });
    }

    const chapterRes = await client.execute({
      sql: "SELECT chapter_index, title, sanitized_html FROM reading_chapters WHERE book_id=? AND chapter_index=?",
      args: [bookId, chapterIndex],
    });
    const ch = chapterRes.rows[0];
    if (!ch) return privateJson({ error: "not_found" }, 404);
    return privateJson({
      ref: String(ch["chapter_index"]),
      title: String(ch["title"]),
      html: String(ch["sanitized_html"]),
      version: revision,
    });
  });
}
