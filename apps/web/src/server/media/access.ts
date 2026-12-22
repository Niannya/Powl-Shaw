import type { LibsqlClient } from "../../../../../packages/db/src/client";
import type { SessionActor } from "../auth/session";
import { readingGateSql } from "../reading/permissions.ts";

export type MediaDenialStatus = 403 | 404;
export type MediaDecision =
  | { allow: true; storageKey: string; fileName: string }
  | { allow: false; status: MediaDenialStatus; reason: string };

const DENY_NOT_FOUND: MediaDecision = { allow: false, status: 404, reason: "not_found" };
const DENY_FORBIDDEN: MediaDecision = { allow: false, status: 403, reason: "forbidden" };

async function findAsset(
  client: LibsqlClient,
  ownerType: string,
  ownerId: string,
  fileName: string,
) {
  const result = await client.execute({
    sql: `SELECT storage_key, file_name
            FROM media_assets
           WHERE owner_type = ? AND owner_id = ? AND file_name = ? AND status = 'active'
           LIMIT 1`,
    args: [ownerType, ownerId, fileName],
  });
  return result.rows[0] ?? null;
}

function allow(asset: Record<string, unknown>): MediaDecision {
  return {
    allow: true,
    storageKey: String(asset["storage_key"]),
    fileName: String(asset["file_name"]),
  };
}

/** Alias the work as w and bind the actor ID twice. */
export const WORK_AUTHOR_SQL = `((w.visibility='draft' AND w.draft_owner_user_id=?)
  OR EXISTS (SELECT 1 FROM work_authors wa JOIN authors pen ON pen.id=wa.author_id
              WHERE wa.work_id=w.id AND pen.claimed_by_user_id=?))`;

export async function isWorkAuthor(
  client: LibsqlClient,
  workId: string,
  userId: string,
): Promise<boolean> {
  const result = await client.execute({
    sql: `SELECT 1 FROM works w WHERE w.id=? AND ${WORK_AUTHOR_SQL}`,
    args: [workId, userId, userId],
  });
  return result.rows.length > 0;
}

/** Resolve the immutable work slug and file together, checking ownership only for restricted media. */
export async function resolveWorkMedia(
  client: LibsqlClient,
  input: { workRef: string; fileName: string; actor: SessionActor | null },
): Promise<MediaDecision> {
  const actor = input.actor?.status === "active" ? input.actor : null;
  const result = await client.execute({
    sql: `SELECT w.visibility, a.storage_key, a.file_name, a.scope,
                 CASE WHEN w.visibility NOT IN ('published','members_only') OR a.scope='draft_only'
                      THEN ${WORK_AUTHOR_SQL} END AS is_author
            FROM works w LEFT JOIN media_assets a
              ON a.owner_type = 'work' AND a.owner_id = w.id AND a.file_name = ? AND a.status = 'active'
           WHERE w.slug = ? LIMIT 1`,
    args: [actor?.id ?? null, actor?.id ?? null, input.fileName, input.workRef],
  });
  const row = result.rows[0];
  if (!row) return DENY_NOT_FOUND;
  const visibility = row["visibility"];
  if (visibility === "members_only" && !actor) return DENY_FORBIDDEN;
  const restricted = visibility !== "published" && visibility !== "members_only";
  if (restricted || row["scope"] === "draft_only") {
    const admin = actor?.role === "admin" && visibility !== "draft";
    if (!admin && (!actor || !row["is_author"])) {
      return visibility === "draft" || visibility === "pending_review"
        ? DENY_NOT_FOUND
        : DENY_FORBIDDEN;
    }
  }
  return row["file_name"] ? allow(row) : DENY_NOT_FOUND;
}

/**
 * 07 §4 — double-branch anti-spoiler SQL (I-08): taken_down hides everything;
 * concluded members may read without enrollment; enrolled readers are capped
 * by last_chapter_index while spoiler_lock_enabled = 1.
 */
export async function resolveBookMedia(
  client: LibsqlClient,
  input: { bookId: string; fileName: string; actor: SessionActor | null },
): Promise<MediaDecision> {
  const result = await client.execute({
    sql: `SELECT a.storage_key, a.file_name, a.mime_type, a.chapter_index,
                 ${readingGateSql("COALESCE(a.chapter_index, enr.last_chapter_index)")} AS can_read
            FROM reading_books b
            LEFT JOIN reading_enrollments enr ON enr.book_id = b.id AND enr.user_id = ?
            LEFT JOIN media_assets a ON a.owner_type = 'reading_book' AND a.owner_id = b.id
                  AND a.file_name = ? AND a.status = 'active'
           WHERE b.id = ? AND b.status <> 'taken_down'
           LIMIT 1`,
    args: [input.actor?.id ?? null, input.fileName, input.bookId],
  });
  const row = result.rows[0];
  if (!row) return DENY_NOT_FOUND;
  if (!input.actor || Number(row["can_read"]) !== 1) return DENY_FORBIDDEN;
  // Only resolved, chapter-scoped illustrations can be signed (never a whole book).
  const chapterIndex = Number(row["chapter_index"]);
  if (
    !Number.isSafeInteger(chapterIndex) ||
    chapterIndex < 1 ||
    !String(row["mime_type"]).startsWith("image/")
  ) {
    return DENY_NOT_FOUND;
  }
  return {
    allow: true,
    storageKey: String(row["storage_key"]),
    fileName: String(row["file_name"]),
  };
}

/** 01 §4 — the private drawer is visible to its owner only. */
export async function resolveDrawerMedia(
  client: LibsqlClient,
  input: { userId: string; fileName: string; actor: SessionActor | null },
): Promise<MediaDecision> {
  if (!input.actor) return DENY_FORBIDDEN;
  if (input.actor.id !== input.userId) return DENY_FORBIDDEN;
  const asset = await findAsset(client, "private_drawer", input.userId, input.fileName);
  return asset ? allow(asset) : DENY_NOT_FOUND;
}
