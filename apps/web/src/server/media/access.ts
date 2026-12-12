import type { LibsqlClient } from "../../../../../packages/db/src/client";
import { canPlanEvents } from "../auth/management.ts";
import { isAdminEngagedWithWork } from "../events/conflicts.ts";
import type { SessionActor } from "../auth/session";
import { readingGateSql } from "../reading/permissions.ts";

export { isAdminEngagedWithEvent, isAdminEngagedWithWork } from "../events/conflicts.ts";

export type MediaDenialStatus = 403 | 404;
export type MediaDecision =
  | { allow: true; storageKey: string; fileName: string }
  | { allow: false; status: MediaDenialStatus; reason: string };

const DENY_NOT_FOUND: MediaDecision = { allow: false, status: 404, reason: "not_found" };
const DENY_FORBIDDEN: MediaDecision = { allow: false, status: 403, reason: "forbidden" };

interface AssetRow {
  storage_key: unknown;
  file_name: unknown;
  mime_type: unknown;
  scope: unknown;
  chapter_index: unknown;
  status: unknown;
}

async function findAsset(
  client: LibsqlClient,
  ownerType: string,
  ownerId: string,
  fileName: string,
): Promise<AssetRow | null> {
  const result = await client.execute({
    sql: `SELECT storage_key, file_name, mime_type, scope, chapter_index, status
            FROM media_assets
           WHERE owner_type = ? AND owner_id = ? AND file_name = ? AND status = 'active'
           LIMIT 1`,
    args: [ownerType, ownerId, fileName],
  });
  return (result.rows[0] as AssetRow | undefined) ?? null;
}

function allow(asset: AssetRow): MediaDecision {
  return { allow: true, storageKey: String(asset.storage_key), fileName: String(asset.file_name) };
}

export async function isWorkAuthor(
  client: LibsqlClient,
  workId: string,
  userId: string,
): Promise<boolean> {
  const result = await client.execute({
    sql: `SELECT 1 AS ok FROM work_authors wa
            JOIN authors a ON a.id = wa.author_id
           WHERE wa.work_id = ? AND a.claimed_by_user_id = ? UNION ALL SELECT 1 FROM works WHERE id=? AND visibility='draft' AND draft_owner_user_id=? LIMIT 1`,
    args: [workId, userId, workId, userId],
  });
  return result.rows.length > 0;
}

/**
 * 01 §4 R4 + 04 — workRef is the immutable slug, never the work id.
 * draft_only: author or staff. submitted_sealed: author or unconflicted event staff.
 */
export async function resolveWorkMedia(
  client: LibsqlClient,
  input: { workRef: string; fileName: string; actor: SessionActor | null },
): Promise<MediaDecision> {
  const works = await client.execute({
    sql: "SELECT id, visibility FROM works WHERE slug = ? LIMIT 1",
    args: [input.workRef],
  });
  const work = works.rows[0];
  if (!work) return DENY_NOT_FOUND;
  const workId = String(work["id"]);
  const visibility = String(work["visibility"]);
  const actor = input.actor;

  const isAuthor = actor ? await isWorkAuthor(client, workId, actor.id) : false;
  const isAdmin = actor?.role === "admin";

  if (visibility === "draft" || visibility === "pending_review") {
    if (!isAuthor && !isAdmin) return DENY_NOT_FOUND;
  }
  if (visibility === "submitted_sealed" && !isAuthor) {
    if (
      !actor ||
      !(await canPlanEvents(client, actor.id)) ||
      (await isAdminEngagedWithWork(client, workId, actor.id))
    )
      return DENY_FORBIDDEN;
  }
  if (visibility === "members_only" && actor === null) return DENY_FORBIDDEN;

  const asset = await findAsset(client, "work", workId, input.fileName);
  if (!asset) return DENY_NOT_FOUND;
  if (asset.scope === "draft_only" && visibility !== "submitted_sealed" && !isAuthor && !isAdmin)
    return DENY_FORBIDDEN;
  return allow(asset);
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
