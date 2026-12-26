import { randomUUID } from "node:crypto";

import type {
  AuthorRow,
  CacheTag,
  PublicWorkMarkDto,
  UpsertWorkMarkInput,
  WorkMarkRow,
  WorkRow,
} from "@powlshaw/contracts";
import {
  cacheTag,
  upsertWorkMarkInputSchema,
  WORK_MARK_MAX_MEMO_LENGTH,
  WORK_MARK_MAX_TAGS,
  WORK_MARK_MAX_TAG_LENGTH,
  toPublicWorkMarkDto,
} from "@powlshaw/contracts";

import type { SessionActor } from "../auth/session";
import { withWriteTransaction } from "../auth/identity.ts";
import { enforceNamedAction } from "../auth/rate-limit";
import { mergePendingTagsInTransaction, PendingTagsCapacityError } from "../cache/pending-tags.ts";
import type { LibsqlClient } from "../db";
import { loadAuthorBySlug, loadWorkCredits } from "./credits";
import { isPublicWorkSlug } from "./ids";

/**
 * P2 — work mark (点格子) upsert.
 *
 * A mark is a reader's private shelf entry (liked / reading status / tags / memo)
 * that may be published on the reader's public profile. Publication is stricter
 * than storage: `toPublicWorkMarkDto` renders it only for a published work, a
 * bound pen name and a public mark. Anything short of that stays a
 * private summary with no author/user identifiers.
 */

/** Marks allowed on works that are already public or visible to signed-in readers. */
const MARKABLE_WORK_VISIBILITIES = new Set(["published", "members_only"]);

export interface WorkMarkPrivateDto {
  readonly liked: boolean;
  readonly readStatus: WorkMarkRow["read_status"];
  readonly tags: readonly string[];
  readonly shortMemo: string;
  readonly isPublic: boolean;
  readonly updatedAt: string;
}

export type WorkMarkErrorCode =
  | "invalid_input"
  | "target_not_found"
  | "author_not_owned"
  | "rate_limited"
  | "pending_tags_capacity"
  | "pending_tags_unavailable";

export type UpsertWorkMarkResult =
  | {
      readonly ok: true;
      readonly isPublicMark: true;
      readonly cacheTags: readonly CacheTag[];
      readonly mark: PublicWorkMarkDto;
      readonly privateMark: WorkMarkPrivateDto;
    }
  | {
      readonly ok: true;
      readonly isPublicMark: false;
      readonly privateMark: WorkMarkPrivateDto;
      readonly cacheTags: readonly CacheTag[];
    }
  | {
      readonly ok: false;
      readonly status: 400 | 403 | 404 | 429 | 503;
      readonly code: WorkMarkErrorCode;
      readonly retryAfterSeconds: number | null;
    };

export interface UpsertWorkMarkParams {
  readonly actor: SessionActor;
  readonly rawInput: unknown;
  readonly now?: Date;
}

export interface GetMyWorkMarkParams {
  readonly actor: SessionActor;
  readonly targetType: "work" | "reading_book";
  readonly targetSlug: string;
}

type MarkTarget =
  | { readonly kind: "work"; readonly work: Pick<WorkRow, "id" | "slug" | "visibility"> }
  | { readonly kind: "reading_book"; readonly bookId: string };

function fail(
  status: 400 | 403 | 404 | 429 | 503,
  code: WorkMarkErrorCode,
  retryAfterSeconds: number | null = null,
): UpsertWorkMarkResult {
  return { ok: false, status, code, retryAfterSeconds };
}

function readTags(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((value): value is string => typeof value === "string")
      .slice(0, WORK_MARK_MAX_TAGS);
  } catch {
    return [];
  }
}

/** Trim, drop blanks/overlong values, dedupe case-sensitively, preserve order. */
function normalizeTags(tags: readonly string[]): string[] {
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const value of tags) {
    const tag = value.trim();
    if (tag.length === 0 || tag.length > WORK_MARK_MAX_TAG_LENGTH) continue;
    if (seen.has(tag)) continue;
    seen.add(tag);
    normalized.push(tag);
    if (normalized.length >= WORK_MARK_MAX_TAGS) break;
  }
  return normalized;
}

function toPrivateMark(row: WorkMarkRow): WorkMarkPrivateDto {
  return {
    liked: row.liked === 1,
    readStatus: row.read_status,
    tags: readTags(row.tags_json),
    shortMemo: row.short_memo,
    isPublic: row.is_public === 1,
    updatedAt: row.updated_at,
  };
}

async function resolveMarkTarget(
  client: LibsqlClient,
  targetType: UpsertWorkMarkInput["targetType"],
  targetSlug: string,
): Promise<MarkTarget | null> {
  if (targetType === "work") {
    if (!isPublicWorkSlug(targetSlug)) return null;
    const result = await client.execute({
      sql: "SELECT id, slug, visibility FROM works WHERE slug = ? LIMIT 1",
      args: [targetSlug],
    });
    const row = result.rows[0];
    if (!row) return null;
    const work = row as unknown as Pick<WorkRow, "id" | "slug" | "visibility">;
    if (!MARKABLE_WORK_VISIBILITIES.has(work.visibility)) return null;
    return { kind: "work", work };
  }

  if (targetSlug.length === 0 || targetSlug.length > 200) return null;
  const result = await client.execute({
    sql: "SELECT id, status FROM reading_books WHERE slug = ? AND deleted_at IS NULL LIMIT 1",
    args: [targetSlug],
  });
  const row = result.rows[0];
  if (!row) return null;
  const bookId = row["id"];
  const status = row["status"];
  if (typeof bookId !== "string" || status === "taken_down") return null;
  return { kind: "reading_book", bookId };
}

/**
 * Creates or replaces the actor's mark for one target. The unique key is
 * `(user_id, target_type, target_id)`; a second call updates the same row.
 */
export async function upsertWorkMark(
  client: LibsqlClient,
  params: UpsertWorkMarkParams,
): Promise<UpsertWorkMarkResult> {
  const raw = params.rawInput;
  // Editing a memo on the profile must not reset the like, original pen or privacy.
  const memoOnly =
    typeof raw === "object" && raw !== null && "memoOnly" in raw && raw.memoOnly === true;
  const preserveVisibility =
    memoOnly ||
    (typeof raw === "object" && raw !== null && !Array.isArray(raw) && !("isPublic" in raw));
  const parsed = upsertWorkMarkInputSchema.safeParse(
    preserveVisibility ? { ...raw, isPublic: false } : raw,
  );
  if (!parsed.success) return fail(400, "invalid_input");
  const input = parsed.data;
  const now = params.now ?? new Date();

  const limited = await enforceNamedAction(client, "work_mark", params.actor.id, now);
  if (!limited.allowed) return fail(429, "rate_limited", limited.retryAfterSeconds);

  const target = await resolveMarkTarget(client, input.targetType, input.targetSlug);
  if (!target) return fail(404, "target_not_found");

  let author: AuthorRow | null = null;
  if (input.authorSlug !== null) {
    author = await loadAuthorBySlug(client, input.authorSlug);
    if (!author || author.claimed_by_user_id !== params.actor.id) {
      return fail(403, "author_not_owned");
    }
  }

  const targetId = target.kind === "work" ? target.work.id : target.bookId;
  let isPublic = input.isPublic;
  if (preserveVisibility) {
    const pref = await client.execute({
      sql: "SELECT default_mark_public FROM users WHERE id=?",
      args: [params.actor.id],
    });
    isPublic = pref.rows[0]?.["default_mark_public"] === 1;
  }
  const tags = normalizeTags(input.tags);
  const shortMemo = input.shortMemo.trim().slice(0, WORK_MARK_MAX_MEMO_LENGTH);
  const updatedAt = now.toISOString();

  // The invalidation intent commits atomically with the mark row, the same way
  // the works write chain does it: a request that dies between the commit and
  // the best-effort `revalidateTag` leaves the tag in `cache.pending_tags` for
  // the off-request drain instead of losing the refresh.
  const markWrite = {
    sql:
      input.preserveMarkMetadata === true
        ? `
      INSERT INTO work_marks (
        id, user_id, author_id, target_type, target_id,
        liked, read_status, tags_json, short_memo, is_public, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, target_type, target_id) DO UPDATE SET
        read_status = excluded.read_status,
        is_public = ${preserveVisibility ? "work_marks.is_public" : "excluded.is_public"},
        updated_at = excluded.updated_at
    `
        : `
      INSERT INTO work_marks (
        id, user_id, author_id, target_type, target_id,
        liked, read_status, tags_json, short_memo, is_public, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, target_type, target_id) DO UPDATE SET
        author_id = ${memoOnly ? "work_marks.author_id" : "excluded.author_id"},
        liked = ${memoOnly ? "work_marks.liked" : "excluded.liked"},
        read_status = ${memoOnly ? "work_marks.read_status" : "excluded.read_status"},
        tags_json = excluded.tags_json,
        short_memo = excluded.short_memo,
        is_public = ${preserveVisibility ? "work_marks.is_public" : "excluded.is_public"},
        updated_at = excluded.updated_at
    `,
    args: [
      randomUUID(),
      params.actor.id,
      author?.id ?? null,
      input.targetType,
      targetId,
      input.liked ? 1 : 0,
      input.readStatus,
      JSON.stringify(tags),
      shortMemo,
      isPublic ? 1 : 0,
      updatedAt,
    ],
  };

  let tagFailure = false;
  let committed: { row: WorkMarkRow; cacheTags: CacheTag[] };
  try {
    committed = await withWriteTransaction(client, async (tx) => {
      const prior = (
        await tx.execute({
          sql: "SELECT is_public, tags_json FROM work_marks WHERE user_id=? AND target_type=? AND target_id=?",
          args: [params.actor.id, input.targetType, targetId],
        })
      ).rows[0];
      // RETURNING reflects preserved metadata and visibility, even on memo-only edits.
      const stored = await tx.execute({ ...markWrite, sql: markWrite.sql + " RETURNING *" });
      const row = stored.rows[0] as unknown as WorkMarkRow;
      const cacheTags: CacheTag[] =
        target.kind === "work" ? [cacheTag.work(target.work.slug), cacheTag.salon("folios")] : [];
      const wasPublic = prior?.["is_public"] === 1;
      if (wasPublic || row.is_public === 1) {
        cacheTags.push(cacheTag.user(params.actor.id));
        if (target.kind === "work") {
          const before = wasPublic ? readTags(String(prior["tags_json"])).sort() : [];
          const after = row.is_public === 1 ? readTags(row.tags_json).sort() : [];
          if (JSON.stringify(before) !== JSON.stringify(after))
            cacheTags.push(cacheTag.searchFacets());
        }
      }
      if (cacheTags.length) {
        try {
          await mergePendingTagsInTransaction(tx, cacheTags, now);
        } catch (error) {
          tagFailure = true;
          throw error;
        }
      }
      return { row, cacheTags };
    });
  } catch (error) {
    if (error instanceof PendingTagsCapacityError) return fail(503, "pending_tags_capacity");
    if (tagFailure) return fail(503, "pending_tags_unavailable");
    throw error;
  }
  const { row, cacheTags } = committed;
  const privateMark = toPrivateMark(row);

  if (target.kind === "work" && author !== null && row.is_public === 1) {
    const credits = await loadWorkCredits(client, target.work.id);
    const mark = toPublicWorkMarkDto(
      row,
      author,
      target.work,
      credits.map((entry) => entry.credit),
    );
    if (mark) return { ok: true, isPublicMark: true, mark, privateMark, cacheTags };
  }

  return { ok: true, isPublicMark: false, privateMark, cacheTags };
}

/** Reads the actor's own mark (desk/tests). Never exposes another user's row. */
export async function getMyWorkMark(
  client: LibsqlClient,
  params: GetMyWorkMarkParams,
): Promise<WorkMarkPrivateDto | null> {
  let targetId: string | null = null;
  if (params.targetType === "work") {
    if (!isPublicWorkSlug(params.targetSlug)) return null;
    const result = await client.execute({
      sql: "SELECT id FROM works WHERE slug = ? LIMIT 1",
      args: [params.targetSlug],
    });
    const row = result.rows[0];
    const id = row?.["id"];
    targetId = typeof id === "string" ? id : null;
  } else {
    if (params.targetSlug.length === 0 || params.targetSlug.length > 200) return null;
    const result = await client.execute({
      sql: "SELECT id FROM reading_books WHERE slug = ? LIMIT 1",
      args: [params.targetSlug],
    });
    const row = result.rows[0];
    const id = row?.["id"];
    targetId = typeof id === "string" ? id : null;
  }
  if (!targetId) return null;

  const stored = await client.execute({
    sql: `
      SELECT * FROM work_marks
      WHERE user_id = ? AND target_type = ? AND target_id = ?
      LIMIT 1
    `,
    args: [params.actor.id, params.targetType, targetId],
  });
  const storedRow = stored.rows[0];
  if (!storedRow) return null;
  return toPrivateMark(storedRow as unknown as WorkMarkRow);
}
