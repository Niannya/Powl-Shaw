/**
 * P2 — 04 §4 R4 whole-work / per-chapter draft isolation.
 *
 * Drafts are private per-editor rows that never touch the live `works` body or
 * `works.version`. The optimistic lock compares the client's `baseVersion`
 * against works.version, including when an older private row remains.
 *
 * The two partial unique indexes from the V6 schema are authoritative:
 *   - `uniq_work_drafts_single`  (work_id, editor_user_id) WHERE chapter_id IS NULL
 *   - `uniq_work_drafts_chapter` (work_id, chapter_id, editor_user_id) WHERE chapter_id IS NOT NULL
 * so an upsert must update-then-insert and recover from a UNIQUE race by
 * updating the row that won.
 */
import { randomUUID } from "node:crypto";

import type { WorkVisibility } from "@powlshaw/contracts";

import type { LibsqlClient } from "../db/index.ts";
import { canEditManuscript } from "./manuscript-access.ts";

export type WorksWriteStatus = 400 | 401 | 403 | 404 | 409 | 429 | 503;

export interface WorksWriteFailure {
  readonly ok: false;
  readonly code: string;
  readonly status: WorksWriteStatus;
  /** Present for `version_conflict` so the editor can rebase its buffer. */
  readonly currentVersion: number | null;
}

export function worksWriteFailure(
  code: string,
  status: WorksWriteStatus,
  currentVersion: number | null = null,
): WorksWriteFailure {
  return { ok: false, code, status, currentVersion };
}

/** A transaction executor and a plain client both satisfy this. */
export type Executor = Pick<LibsqlClient, "execute">;

export function isUniqueViolation(error: unknown, target: string): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /UNIQUE constraint failed/i.test(message) && message.includes(target);
}

export function readNumber(value: unknown): number {
  return typeof value === "number" ? value : Number(value ?? 0);
}

export function readString(value: unknown): string {
  return typeof value === "string" ? value : String(value ?? "");
}

export interface SaveWorkDraftInput {
  readonly actorId: string;
  readonly workId: string;
  readonly chapterId: string | null;
  readonly baseVersion: number;
  readonly draftTitle: string;
  readonly draftDocJson: string | null;
  readonly draftRawCss: string;
  readonly draftSidenotesJson: string;
}

export interface SaveWorkDraftSuccess {
  readonly ok: true;
  readonly draftId: string;
  readonly baseVersion: number;
  readonly updatedAt: string;
}

export type SaveWorkDraftOutcome = SaveWorkDraftSuccess | WorksWriteFailure;

interface DraftRow {
  readonly id: string;
  readonly base_version: number;
  readonly updated_at: string;
}

interface WorkDraftTargetRow {
  readonly id: string;
  readonly visibility: WorkVisibility;
  readonly version: number;
}

export async function loadWorkDraftTarget(
  client: Executor,
  workId: string,
): Promise<WorkDraftTargetRow | null> {
  const result = await client.execute({
    sql: "SELECT id, visibility, version FROM works WHERE id = ? LIMIT 1",
    args: [workId],
  });
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: readString(row["id"]),
    visibility: readString(row["visibility"]) as WorkVisibility,
    version: readNumber(row["version"]),
  };
}

/** Ownership is proven through `works` → `work_authors` → `authors.claimed_by_user_id`. */
export async function isWorkOwner(
  client: Executor,
  workId: string,
  actorId: string,
): Promise<boolean> {
  const result = await client.execute({
    sql: `SELECT 1 AS owned
            FROM work_authors wa
            JOIN authors a ON a.id = wa.author_id
           WHERE wa.work_id = ?
             AND wa.role = 'owner'
             AND a.claimed_by_user_id = ?
           UNION ALL SELECT 1 FROM works w
            WHERE w.id = ? AND w.visibility = 'draft' AND w.draft_owner_user_id = ?
           LIMIT 1`,
    args: [workId, actorId, workId, actorId],
  });
  return result.rows.length > 0;
}

async function findDraft(
  client: Executor,
  workId: string,
  editorUserId: string,
  chapterId: string | null,
): Promise<DraftRow | null> {
  const result =
    chapterId === null
      ? await client.execute({
          sql: `SELECT id, base_version, updated_at FROM work_drafts
                 WHERE work_id = ? AND editor_user_id = ? AND chapter_id IS NULL
                 LIMIT 1`,
          args: [workId, editorUserId],
        })
      : await client.execute({
          sql: `SELECT id, base_version, updated_at FROM work_drafts
                 WHERE work_id = ? AND editor_user_id = ? AND chapter_id = ?
                 LIMIT 1`,
          args: [workId, editorUserId, chapterId],
        });
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: readString(row["id"]),
    base_version: readNumber(row["base_version"]),
    updated_at: readString(row["updated_at"]),
  };
}

async function updateDraft(
  client: Executor,
  draftId: string,
  input: SaveWorkDraftInput,
  expectedBaseVersion: number,
  expectedUpdatedAt: string,
  nextBaseVersion: number,
  updatedAt: string,
): Promise<boolean> {
  // Compare-and-set on the row's previous `updated_at` (plus base_version) so
  // two concurrent saves that both read the same snapshot cannot overwrite
  // each other even when `works.version` did not change between them.
  const result = await client.execute({
    sql: `UPDATE work_drafts
             SET draft_title = ?, draft_doc_json = ?, draft_raw_css = ?,
                 draft_sidenotes_json = ?, base_version = ?, updated_at = ?
           WHERE id = ? AND base_version = ? AND updated_at = ? AND EXISTS (SELECT 1 FROM works w WHERE w.id=work_drafts.work_id AND w.version=?)`,
    args: [
      input.draftTitle,
      input.draftDocJson,
      input.draftRawCss,
      input.draftSidenotesJson,
      nextBaseVersion,
      updatedAt,
      draftId,
      expectedBaseVersion,
      expectedUpdatedAt,
      nextBaseVersion,
    ],
  });
  return result.rowsAffected === 1;
}

/** Draft snapshots must advance their stamp even within the same millisecond. */
function nextUpdatedAt(now: Date, previous: string | null): string {
  const current = now.getTime();
  const prior = previous === null ? Number.NaN : Date.parse(previous);
  return new Date(Number.isFinite(prior) && current <= prior ? prior + 1 : current).toISOString();
}

/**
 * Saves (creates or replaces) the caller's draft for one work or one chapter.
 *
 * Drafts are refused for sealed works: once `submitted_sealed` the body must
 * stay byte-identical until the blind review release, so a late editor cannot
 * leak a changed revision through a private draft.
 */
export async function saveWorkDraft(
  client: LibsqlClient,
  input: SaveWorkDraftInput,
  now: Date = new Date(),
): Promise<SaveWorkDraftOutcome> {
  if (!input.workId) return worksWriteFailure("invalid_input", 400);
  const work = await loadWorkDraftTarget(client, input.workId);
  if (!work) return worksWriteFailure("not_found", 404);
  if (!(await canEditManuscript(client, work.id, input.actorId))) {
    return worksWriteFailure("forbidden", 403);
  }
  if (work.visibility === "submitted_sealed") {
    return worksWriteFailure("forbidden", 403);
  }

  if (input.chapterId !== null) {
    const chapter = await client.execute({
      sql: "SELECT 1 AS owned FROM work_chapters WHERE id = ? AND work_id = ? LIMIT 1",
      args: [input.chapterId, work.id],
    });
    if (chapter.rows.length === 0) return worksWriteFailure("chapter_not_found", 404);
  }

  const existing = await findDraft(client, work.id, input.actorId, input.chapterId);
  const currentVersion = work.version;
  if (input.baseVersion !== currentVersion) {
    return worksWriteFailure("version_conflict", 409, currentVersion);
  }

  const updatedAt = nextUpdatedAt(now, existing?.updated_at ?? null);
  if (existing !== null) {
    const updated = await updateDraft(
      client,
      existing.id,
      input,
      existing.base_version,
      existing.updated_at,
      work.version,
      updatedAt,
    );
    if (!updated) {
      return worksWriteFailure(
        "version_conflict",
        409,
        (await loadWorkDraftTarget(client, work.id))?.version ?? work.version,
      );
    }
    return { ok: true, draftId: existing.id, baseVersion: work.version, updatedAt };
  }

  const draftId = randomUUID();
  try {
    const inserted = await client.execute({
      sql: `INSERT INTO work_drafts
              (id, work_id, chapter_id, editor_user_id, draft_title, draft_doc_json,
               draft_raw_css, draft_sidenotes_json, base_version, updated_at)
            SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM works WHERE id=? AND version=?)`,
      args: [
        draftId,
        work.id,
        input.chapterId,
        input.actorId,
        input.draftTitle,
        input.draftDocJson,
        input.draftRawCss,
        input.draftSidenotesJson,
        work.version,
        updatedAt,
        work.id,
        work.version,
      ],
    });
    if (!inserted.rowsAffected)
      return worksWriteFailure(
        "version_conflict",
        409,
        (await loadWorkDraftTarget(client, work.id))?.version ?? work.version,
      );
    return { ok: true, draftId, baseVersion: work.version, updatedAt };
  } catch (error) {
    if (!isUniqueViolation(error, "work_drafts")) throw error;
    const winner = await findDraft(client, work.id, input.actorId, input.chapterId);
    if (winner === null) throw error;
    if (winner.base_version !== input.baseVersion) {
      return worksWriteFailure("version_conflict", 409, winner.base_version);
    }
    const updated = await updateDraft(
      client,
      winner.id,
      input,
      winner.base_version,
      winner.updated_at,
      work.version,
      updatedAt,
    );
    if (!updated) {
      return worksWriteFailure(
        "version_conflict",
        409,
        (await loadWorkDraftTarget(client, work.id))?.version ?? work.version,
      );
    }
    return { ok: true, draftId: winner.id, baseVersion: work.version, updatedAt };
  }
}
