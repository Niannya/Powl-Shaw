import { manuscriptAccess } from "../works/manuscript-access.ts";
import { isAdminEngagedWithWork } from "../events/conflicts.ts";
import { hasGrant } from "../auth/management.ts";
import type { LibsqlClient } from "../../../../../packages/db/src/client";
import type { SessionActor } from "../auth/session";
import { isWorkAuthor } from "../media/access";
import type { UploadPurpose } from "./jobs";

export type UploadTargetDenial = "target_required" | "target_not_found" | "forbidden";
export type UploadTargetAuthorization = { ok: true } | { ok: false; reason: UploadTargetDenial };

async function workVisibility(client: LibsqlClient, workId: string): Promise<string | null> {
  const result = await client.execute({
    sql: "SELECT visibility FROM works WHERE id = ? LIMIT 1",
    args: [workId],
  });
  const row = result.rows[0];
  return row ? String(row["visibility"]) : null;
}

/**
 * 01 §4 R4 / P0-08 — a presigned upload may only target a row the actor is
 * allowed to write. Admins bypass ownership but never existence checks.
 */
/** 04 §4 R4 — the exact role matrix, re-checked at presign and at commit. */
export async function authorizeUploadTarget(
  client: LibsqlClient,
  actor: SessionActor,
  purpose: UploadPurpose,
  targetEntityId: string | null,
): Promise<UploadTargetAuthorization> {
  if (!targetEntityId) return { ok: false, reason: "target_required" };
  const admin = actor.role === "admin";

  switch (purpose) {
    case "work_docx":
    case "work_pdf":
    case "work_media": {
      const visibility = await workVisibility(client, targetEntityId);
      if (visibility === null) return { ok: false, reason: "target_not_found" };
      const author = await isWorkAuthor(client, targetEntityId, actor.id);
      if (
        !author &&
        visibility === "submitted_sealed" &&
        (await isAdminEngagedWithWork(client, targetEntityId, actor.id))
      )
        return { ok: false, reason: "forbidden" };
      if (
        admin ||
        (!author && (await manuscriptAccess(client, targetEntityId, actor.id)) === "editor")
      ) {
        return { ok: true };
      }
      return author ? { ok: true } : { ok: false, reason: "forbidden" };
    }
    case "reading_book": {
      const result = await client.execute({
        sql: "SELECT uploaded_by_id, status FROM reading_books WHERE id = ? LIMIT 1",
        args: [targetEntityId],
      });
      const row = result.rows[0];
      // D75 — a taken-down book is indistinguishable from a missing target:
      // presign, process and resolve must all block at second zero.
      if (!row || String(row["status"]) === "taken_down") {
        return { ok: false, reason: "target_not_found" };
      }
      // 07 §4 R2 — only an admin may upload a reading book, regardless of who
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
