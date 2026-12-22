import { manuscriptAccess } from "../works/manuscript-access.ts";
import { hasGrant } from "../auth/management.ts";
import type { LibsqlClient } from "../../../../../packages/db/src/client";
import type { SessionActor } from "../auth/session";
import { WORK_AUTHOR_SQL } from "../media/access";
import type { UploadPurpose } from "./jobs";

export type UploadTargetDenial = "target_required" | "target_not_found" | "forbidden";
export type UploadTargetAuthorization = { ok: true } | { ok: false; reason: UploadTargetDenial };

/** Recheck the target and the actor's permissions at presign and commit. */
export async function authorizeUploadTarget(
  client: LibsqlClient,
  actor: SessionActor,
  purpose: UploadPurpose,
  targetEntityId: string | null,
): Promise<UploadTargetAuthorization> {
  if (!targetEntityId) return { ok: false, reason: "target_required" };
  if (actor.status !== "active") return { ok: false, reason: "forbidden" };
  const admin = actor.role === "admin";

  switch (purpose) {
    case "work_docx":
    case "work_pdf":
    case "work_media": {
      const result = await client.execute({
        sql: `SELECT w.visibility, CASE WHEN ? AND w.visibility IN ('published', 'members_only') THEN 1
                    ELSE ${WORK_AUTHOR_SQL} END AS can_upload
                FROM works w WHERE w.id=?`,
        args: [Number(admin), actor.id, actor.id, targetEntityId],
      });
      const work = result.rows[0];
      if (!work) return { ok: false, reason: "target_not_found" };
      if (work["can_upload"]) return { ok: true };
      const visibility = work["visibility"];
      if (visibility !== "published" && visibility !== "members_only")
        return { ok: false, reason: "forbidden" };
      return (await manuscriptAccess(client, targetEntityId, actor.id)) === "editor"
        ? { ok: true }
        : { ok: false, reason: "forbidden" };
    }
    case "reading_book": {
      const result = await client.execute({
        sql: "SELECT uploaded_by_id, status, deleted_at FROM reading_books WHERE id = ? LIMIT 1",
        args: [targetEntityId],
      });
      const row = result.rows[0];
      // D75 — a taken-down or soft-deleted book is indistinguishable from a missing target:
      // presign, process and resolve must all block at second zero.
      if (!row || String(row["status"]) === "taken_down" || row["deleted_at"] !== null) {
        return { ok: false, reason: "target_not_found" };
      }
      // 07 §4 R2 — only an admin/reading manager may upload a reading book, regardless of who
      // registered the book row.
      return (await hasGrant(client, actor.id, "reading"))
        ? { ok: true }
        : { ok: false, reason: "forbidden" };
    }
    case "reviews_xlsx": {
      const event = await client.execute({
        sql: "SELECT id FROM events WHERE id = ? AND taken_down_at IS NULL LIMIT 1",
        args: [targetEntityId],
      });
      if (event.rows.length === 0) return { ok: false, reason: "target_not_found" };
      // 06 §4 R2 — only the editorial workbench (curator/admin) imports workbooks.
      if (await hasGrant(client, actor.id, "events")) {
        return { ok: true };
      }
      return { ok: false, reason: "forbidden" };
    }
  }
}

export type ReadingBookUploadGuardResult =
  | { ok: true; bookSlug: string; totalChapters: number }
  | {
      ok: false;
      code: "target_not_found" | "target_mismatch" | "book_already_has_chapters";
      status: 404 | 409;
    };

/**
 * Prevents accidental cross-book overwrites by verifying that the target book's
 * live slug matches what the client explicitly confirmed and blocking silent
 * replacement when `allowOverwrite === false` on a book that already has chapters.
 */
export async function verifyReadingBookUploadGuard(
  client: Pick<LibsqlClient, "execute">,
  input: {
    bookId: string;
    expectedBookSlug?: string | null;
    allowOverwrite?: boolean | undefined;
  },
): Promise<ReadingBookUploadGuardResult> {
  const result = await client.execute({
    sql: `SELECT b.slug, b.status, b.deleted_at, b.total_chapters,
                 EXISTS (SELECT 1 FROM reading_chapters c WHERE c.book_id = b.id) AS has_chapters
            FROM reading_books b
           WHERE b.id = ?
           LIMIT 1`,
    args: [input.bookId],
  });
  const row = result.rows[0];
  if (!row || String(row["status"]) === "taken_down" || row["deleted_at"] !== null) {
    return { ok: false, code: "target_not_found", status: 404 };
  }
  const bookSlug = String(row["slug"]);
  if (
    typeof input.expectedBookSlug === "string" &&
    input.expectedBookSlug.length > 0 &&
    bookSlug !== input.expectedBookSlug
  ) {
    return { ok: false, code: "target_mismatch", status: 409 };
  }
  const totalChapters = Number(row["total_chapters"] ?? 0);
  const hasChapters = totalChapters > 0 || Number(row["has_chapters"] ?? 0) === 1;
  if (input.allowOverwrite === false && hasChapters) {
    return { ok: false, code: "book_already_has_chapters", status: 409 };
  }
  return { ok: true, bookSlug, totalChapters };
}
