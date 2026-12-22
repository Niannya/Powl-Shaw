import { randomUUID } from "node:crypto";

import type { CommentRow, PublicCommentDto, WorkRow } from "@powlshaw/contracts";
import { cacheTag, createWorkCommentInputSchema, toPublicCommentDto } from "@powlshaw/contracts";

import { withWriteTransaction } from "../auth/identity.ts";
import { loadPublicBadgesForRows } from "../auth/public-badges.ts";
import { enforceNamedAction } from "../auth/rate-limit";
import type { SessionActor } from "../auth/session";
import { mergePendingTagsInTransaction, PendingTagsCapacityError } from "../cache/pending-tags.ts";
import type { LibsqlClient } from "../db";
import { sanitizeCommentHtml } from "./comment-html";
import { loadAuthorBySlug, loadWorkCredits } from "./credits";
import type { WorkCredit } from "./credits";
import { sha256Hex } from "./adjacent";
import { isPublicWorkSlug } from "./ids";

/**
 * P2 — comments on works: one physical reply layer, three server-derived
 * identities, spoilers derived from the body.
 *
 * Identity precedence:
 * 1. `asAnonymousWorkAuthor` — an author who has an unrevealed credit on this
 *    work may speak through the stage alias. The alias is copied from the credit
 *    server-side; the client never supplies a display name.
 * 2. `authorSlug` — a pen name claimed by the actor and credited on this work.
 *    The `(作者)` badge still depends on every credit being revealed.
 * 3. Ordinary member — the account username.
 */

const COMMENTABLE_WORK_VISIBILITIES = new Set(["published", "members_only"]);

export type CreatedCommentDto = Extract<PublicCommentDto, { kind: "comment" }>;

export type WorkCommentErrorCode =
  | "invalid_input"
  | "target_not_found"
  | "invalid_parent"
  | "author_not_owned"
  | "comment_not_found"
  | "forbidden"
  | "rate_limited"
  | "pending_tags_capacity"
  | "pending_tags_unavailable";

export type CreateWorkCommentResult =
  | { readonly ok: true; readonly commentRef: string; readonly comment: CreatedCommentDto }
  | {
      readonly ok: false;
      readonly status: 400 | 403 | 404 | 429 | 503;
      readonly code: WorkCommentErrorCode;
      readonly retryAfterSeconds: number | null;
    };

export type DeleteWorkCommentResult =
  | { readonly ok: true; readonly mode: "soft" | "hard" }
  | {
      readonly ok: false;
      readonly status: 403 | 404 | 503;
      readonly code:
        "forbidden" | "comment_not_found" | "pending_tags_capacity" | "pending_tags_unavailable";
    };

export interface CreateWorkCommentParams {
  readonly actor: SessionActor;
  readonly rawInput: unknown;
  readonly now?: Date;
}

export interface DeleteWorkCommentParams {
  readonly actor: SessionActor;
  /** Path slug: the comment must belong to this work before any mutation. */
  readonly workSlug: string;
  readonly commentId: string;
  readonly now?: Date;
}

function createFail(
  status: 400 | 403 | 404 | 429 | 503,
  code: WorkCommentErrorCode,
  retryAfterSeconds: number | null = null,
): CreateWorkCommentResult {
  return { ok: false, status, code, retryAfterSeconds };
}

/**
 * Safe projection used when `toPublicCommentDto` refuses a row (for example a
 * members-only work). Every field is already server-derived, so it leaks nothing
 * the harness itself did not write.
 */
function toSafeComment(row: CommentRow, credits: readonly WorkCredit[]): CreatedCommentDto {
  const allRevealed =
    credits.length > 0 &&
    credits.every(
      (entry) => entry.credit.work_id === row.work_id && entry.credit.is_revealed === 1,
    );
  const isWorkAuthor =
    row.is_work_author_anon === 1 ||
    (row.author_id !== null &&
      allRevealed &&
      credits.some((entry) => entry.credit.author_id === row.author_id));
  return {
    kind: "comment",
    displayName: row.display_name,
    contentHtml: row.content_html,
    isWorkAuthor,
    hasHeimuSpoiler: row.has_heimu_spoiler === 1,
  };
}

const PUBLIC_COMMENT_REF_PATTERN = /^c-[0-9a-f]{16}$/;

/** Must stay byte-for-byte identical to `commentRef` in `reading.ts` (D48). */
export function publicCommentRef(commentId: string): string {
  return `c-${sha256Hex(`comment:${commentId}`).slice(0, 16)}`;
}

/**
 * Maps the opaque `c-<hash>` ref back to the raw `comments.id`, but only inside
 * one work: an unknown or foreign-work ref can never select a row.
 *
 * `scope` mirrors what the browser can actually act on: a reply may hang off
 * any live comment in the same work, while a delete may target any comment the
 * reader can see (including an already soft-deleted one, so retries stay idempotent).
 */
async function findCommentIdByPublicRef(
  client: LibsqlClient,
  workId: string,
  publicRef: string,
  scope: "live" | "any",
): Promise<string | null> {
  const filters = scope === "live" ? "AND deleted_at IS NULL" : "";
  const result = await client.execute({
    sql: `SELECT id FROM comments WHERE work_id = ? ${filters}`,
    args: [workId],
  });
  for (const row of result.rows) {
    const id = row["id"];
    if (typeof id === "string" && publicCommentRef(id) === publicRef) return id;
  }
  return null;
}

async function findParentId(
  client: LibsqlClient,
  workId: string,
  parentCommentRef: string,
): Promise<string | null> {
  // The browser only receives the opaque c- ref. Resolve it by scanning this
  // work's live comments, never by trusting a caller-supplied raw id.
  if (PUBLIC_COMMENT_REF_PATTERN.test(parentCommentRef)) {
    return findCommentIdByPublicRef(client, workId, parentCommentRef, "live");
  }

  // Internal callers (tests and future server-side flows) may still pass the
  // raw id; it is validated against the same live, same-work rules.
  const result = await client.execute({
    sql: `
      SELECT id, work_id, deleted_at
      FROM comments
      WHERE id = ?
      LIMIT 1
    `,
    args: [parentCommentRef],
  });
  const row = result.rows[0];
  if (!row) return null;
  const id = row["id"];
  if (typeof id !== "string" || row["work_id"] !== workId || row["deleted_at"] !== null) {
    return null;
  }
  return id;
}

export async function createWorkComment(
  client: LibsqlClient,
  params: CreateWorkCommentParams,
): Promise<CreateWorkCommentResult> {
  const parsed = createWorkCommentInputSchema.safeParse(params.rawInput);
  if (!parsed.success) return createFail(400, "invalid_input");
  const input = parsed.data;
  const now = params.now ?? new Date();

  const limited = await enforceNamedAction(client, "work_comment", params.actor.id, now);
  if (!limited.allowed) return createFail(429, "rate_limited", limited.retryAfterSeconds);

  if (!isPublicWorkSlug(input.workSlug)) return createFail(404, "target_not_found");
  const workResult = await client.execute({
    sql: "SELECT id, slug, visibility FROM works WHERE slug = ? LIMIT 1",
    args: [input.workSlug],
  });
  const workRow = workResult.rows[0];
  if (!workRow) return createFail(404, "target_not_found");
  const work = workRow as unknown as Pick<WorkRow, "id" | "slug" | "visibility">;
  if (!COMMENTABLE_WORK_VISIBILITIES.has(work.visibility)) {
    return createFail(404, "target_not_found");
  }

  let parentId: string | null = null;
  if (input.parentCommentRef !== null) {
    parentId = await findParentId(client, work.id, input.parentCommentRef);
    if (parentId === null) return createFail(400, "invalid_parent");
  }

  const credits = await loadWorkCredits(client, work.id);

  let authorId: string | null = null;
  let displayName: string;
  let isWorkAuthorAnon: 0 | 1 = 0;

  if (input.asAnonymousWorkAuthor) {
    const eligible = credits.find(
      (entry) =>
        entry.author.claimed_by_user_id === params.actor.id &&
        entry.credit.is_revealed === 0 &&
        entry.credit.work_id === work.id,
    );
    const alias = eligible?.credit.stage_alias_code ?? "";
    if (alias.length === 0) return createFail(403, "author_not_owned");
    displayName = alias;
    isWorkAuthorAnon = 1;
  } else if (input.authorSlug !== null) {
    const author = await loadAuthorBySlug(client, input.authorSlug);
    if (!author || author.claimed_by_user_id !== params.actor.id) {
      return createFail(403, "author_not_owned");
    }
    if (!credits.some((entry) => entry.credit.author_id === author.id)) {
      return createFail(403, "author_not_owned");
    }
    authorId = author.id;
    displayName = author.display_name;
  } else {
    const account = await client.execute({
      sql: "SELECT profile_nickname FROM users WHERE id=?",
      args: [params.actor.id],
    });
    displayName = String(account.rows[0]?.["profile_nickname"] ?? "");
  }

  const body = sanitizeCommentHtml(input.contentMarkdown);
  if (body.html.length === 0) return createFail(400, "invalid_input");

  const createdAt = now.toISOString();
  const row: CommentRow = {
    id: randomUUID(),
    work_id: work.id,
    user_id: params.actor.id,
    author_id: authorId,
    display_name: displayName,
    is_work_author_anon: isWorkAuthorAnon,
    parent_comment_id: parentId,
    content_html: body.html,
    has_heimu_spoiler: body.hasHeimuSpoiler ? 1 : 0,
    deleted_at: null,
    created_at: createdAt,
  };

  // The invalidation intent commits atomically with the comment row, the same
  // way the works write chain does it: a request that dies between the commit
  // and the best-effort `revalidateTag` leaves the tag in `cache.pending_tags`
  // for the off-request drain, instead of losing the refresh entirely.
  const commentTags = [cacheTag.work(work.slug), cacheTag.salon("folios"), cacheTag.home()];
  // Only a queue failure is retryable here; an INSERT failure still surfaces as
  // an unexpected error instead of being disguised as a capacity problem.
  let tagFailure: unknown = null;
  try {
    await withWriteTransaction(client, async (tx) => {
      await tx.execute({
        sql: `
          INSERT INTO comments (
            id, work_id, user_id, author_id, display_name, is_work_author_anon,
            parent_comment_id, content_html, has_heimu_spoiler, deleted_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
        `,
        args: [
          row.id,
          row.work_id,
          row.user_id,
          row.author_id,
          row.display_name,
          row.is_work_author_anon,
          row.parent_comment_id,
          row.content_html,
          row.has_heimu_spoiler,
          row.created_at,
        ],
      });
      try {
        await mergePendingTagsInTransaction(tx, commentTags, now);
      } catch (error) {
        tagFailure = error;
        throw error;
      }
    });
  } catch (error) {
    if (error instanceof PendingTagsCapacityError) {
      // The transaction rolled back: report a retryable 503 rather than commit
      // a comment whose invalidation could not be queued.
      return createFail(503, "pending_tags_capacity");
    }
    if (tagFailure !== null) {
      // Every other queue failure (corrupt state, storage error, a queue write
      // aborted mid-transaction) is also retryable: the row was rolled back, so
      // the caller can simply resubmit.
      return createFail(503, "pending_tags_unavailable");
    }
    throw error;
  }

  const dto = toPublicCommentDto(
    row,
    work,
    credits.map((entry) => entry.credit),
  );
  const visible = dto?.kind === "comment" ? dto : toSafeComment(row, credits);
  const badges = await loadPublicBadgesForRows(client, [
    {
      key: row.id,
      userId: row.user_id,
      authorId: row.author_id,
      anonymous: row.is_work_author_anon === 1,
    },
  ]);
  const badge = badges.get(row.id);
  return {
    ok: true,
    commentRef: publicCommentRef(row.id),
    comment:
      badge === undefined
        ? visible
        : {
            ...visible,
            displayName: row.author_id === null ? badge.nickname : visible.displayName,
            publicProfile: badge,
          },
  };
}

/**
 * Deletes a comment. Owners (and admins) only. A comment with any surviving
 * reply row is soft-deleted (content blanked) so physical one-layer threading is
 * preserved; a leaf comment is removed outright. A soft-deleted row reports
 * `mode: "soft"` again, which keeps retries idempotent.
 *
 * `commentId` may be either the raw id (tests, server-side callers) or the
 * opaque `c-<hash>` ref the reading view hands the browser; the hashed form is
 * resolved only against rows of the path work.
 */
export async function deleteWorkComment(
  client: LibsqlClient,
  params: DeleteWorkCommentParams,
): Promise<DeleteWorkCommentResult> {
  if (params.commentId.length === 0 || params.commentId.length > 200) {
    return { ok: false, status: 404, code: "comment_not_found" };
  }
  const now = params.now ?? new Date();

  let commentId = params.commentId;
  if (PUBLIC_COMMENT_REF_PATTERN.test(commentId)) {
    const workResult = await client.execute({
      sql: "SELECT id FROM works WHERE slug = ? LIMIT 1",
      args: [params.workSlug],
    });
    const workId = workResult.rows[0]?.["id"];
    if (typeof workId !== "string") return { ok: false, status: 404, code: "comment_not_found" };
    const resolved = await findCommentIdByPublicRef(client, workId, commentId, "any");
    if (resolved === null) return { ok: false, status: 404, code: "comment_not_found" };
    commentId = resolved;
  }

  const commentTags = [cacheTag.work(params.workSlug), cacheTag.salon("folios"), cacheTag.home()];
  let tagFailure: unknown = null;
  try {
    return await withWriteTransaction(client, async (tx): Promise<DeleteWorkCommentResult> => {
      // Bind the path slug to the comment row inside the write transaction so
      // checking for child replies and deleting cannot race with a new reply.
      const found = await tx.execute({
        sql: `SELECT c.id AS id, c.user_id AS user_id, c.deleted_at AS deleted_at
                FROM comments c
                JOIN works w ON w.id = c.work_id
               WHERE c.id = ? AND w.slug = ?
               LIMIT 1`,
        args: [commentId, params.workSlug],
      });
      const foundRow = found.rows[0];
      if (!foundRow) return { ok: false, status: 404, code: "comment_not_found" };

      const ownerId = foundRow["user_id"];
      const isOwner = typeof ownerId === "string" && ownerId === params.actor.id;
      if (!isOwner && params.actor.role !== "admin") {
        return { ok: false, status: 403, code: "forbidden" };
      }
      if (foundRow["deleted_at"] !== null) return { ok: true, mode: "soft" };

      const hardDeleted = await tx.execute({
        sql: `DELETE FROM comments
               WHERE id = ?
                 AND NOT EXISTS (SELECT 1 FROM comments r WHERE r.parent_comment_id = comments.id)`,
        args: [commentId],
      });
      const mode: "hard" | "soft" = hardDeleted.rowsAffected === 1 ? "hard" : "soft";
      if (mode === "soft") {
        await tx.execute({
          sql: `
            UPDATE comments
            SET deleted_at = ?, content_html = ''
            WHERE id = ? AND deleted_at IS NULL
          `,
          args: [now.toISOString(), commentId],
        });
      }
      try {
        await mergePendingTagsInTransaction(tx, commentTags, now);
      } catch (error) {
        tagFailure = error;
        throw error;
      }
      return { ok: true, mode };
    });
  } catch (error) {
    if (error instanceof PendingTagsCapacityError) {
      return { ok: false, status: 503, code: "pending_tags_capacity" };
    }
    if (tagFailure !== null) {
      return { ok: false, status: 503, code: "pending_tags_unavailable" };
    }
    throw error;
  }
}
