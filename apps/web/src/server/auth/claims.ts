import { hasGrant } from "./management.ts";
/**
 * 03 §4 R3 — historical pen-name claims.
 *
 * A claim is a short, atomic workflow: submit validates the pen name and the
 * credited works, approval flips `authors.claimed_by_user_id` only when it is
 * still empty, and auto-rejects every other pending claim for the same pen name
 * in the same transaction. Notifications and cache tags are produced by the
 * decision itself so callers cannot forget them.
 */
import { randomUUID } from "node:crypto";
import type { LibsqlClient } from "../../../../../packages/db/src/client";
import {
  cacheTag,
  formatVisibleDisplayName,
  submitPenNameClaimInputSchema,
  type AuthorRow,
  type CacheTag,
} from "@powlshaw/contracts";
import { withWriteTransaction } from "./identity";
import { isAuthorPathReserved } from "./profile-shared";
import { recordAdminAuditLog } from "../admin/audit.ts";
import { mergePendingTagsInTransaction, type PendingTagsSnapshot } from "../cache/pending-tags.ts";
import { enforceNamedAction } from "./rate-limit";

type RowRecord = Record<string, unknown>;
type Executor = Pick<LibsqlClient, "execute">;

const CLAIM_EXCERPT_MAX = 100;
const CLAIMABLE_AUTHORS_LIMIT = 20;
export const CLAIMABLE_WORKS_LIMIT = 30;
const CLAIM_TARGET_URL = "/desk/claims";

export type ClaimErrorCode =
  | "invalid_input"
  | "not_found"
  | "forbidden"
  | "claim_exists"
  | "author_not_claimable"
  | "author_already_claimed"
  | "invalid_target"
  | "claim_not_pending"
  | "ambiguous_credit"
  | "claim_not_approved"
  | "already_reverted"
  | "rate_limited";

export interface ClaimFailure {
  ok: false;
  code: ClaimErrorCode;
  status: 400 | 403 | 404 | 409 | 429;
  retryAfterSeconds?: number;
}

export type ClaimResult<T> = ({ ok: true } & T) | ClaimFailure;

export interface SubmitPenNameClaimInput {
  userId: string;
  rawInput: unknown;
  now: Date;
}

export interface SubmitPenNameClaimSuccess {
  claimId: string;
  authorSlug: string;
  preferredPenName: string | null;
}

export interface ClaimDecisionSuccess {
  authorSlug: string;
  affectedUserIds: string[];
  cacheTags: CacheTag[];
  /** Generation snapshot committed with the ownership change, for confirmation. */
  cacheSnapshot: PendingTagsSnapshot | null;
}

export interface OwnPenNameClaim {
  claimId: string;
  authorSlug: string;
  authorDisplayName: string;
  preferredPenName: string | null;
  requestedLinkVisibility: AuthorRow["link_visibility"];
  proofNote: string;
  targetWorkIds: readonly string[];
  /** Subset of `targetWorkIds` still actively credited to this account (live DB check). */
  activeWorkIds: readonly string[];
  /** True for legacy whole-pen claims when this account still holds that pen. */
  canRollbackLegacyPen: boolean;
  status: "pending" | "approved" | "rejected";
  reviewedAt: string | null;
  createdAt: string;
}

export interface ClaimRollbackSuccess {
  claimId: string;
  workId: string | null;
  workSlug: string | null;
  restoredAuthorSlug: string;
  cacheTags: CacheTag[];
  cacheSnapshot: PendingTagsSnapshot | null;
}

export interface ClaimableAuthor {
  slug: string;
  displayName: string;
}

export interface ClaimableWork {
  workId: string;
  workSlug: string;
  workTitle: string;
  eventTitle: string | null;
  sourceAuthorSlug: string;
  createdAt: string;
}

export interface OwnPenName {
  slug: string;
  displayName: string;
}

export interface ClaimProofMeta {
  penName: string | null;
  note: string;
}

export type ClaimMode = "legacy" | "work_first";

const CLAIM_META_PREFIX = /^\[PS_CLAIM_V1:(legacy|work_first):([^:\]\n]*)(?::([^\]\n]*))?\]\n?/u;
const STRUCTURED_NOTE_PREFIX = /^\[(?:PS_CLAIM_V1|PEN_NAME):/u;

interface ClaimTransfer {
  creditId: string;
  originalAuthorId: string;
  targetAuthorId: string;
}
function readTransfer(note: string, workId: string): ClaimTransfer | null | undefined {
  const encoded = CLAIM_META_PREFIX.exec(note)?.[3];
  if (encoded === undefined) return undefined;
  try {
    const ledger = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    const entry = Object.hasOwn(ledger, workId) ? ledger[workId] : null;
    if (
      entry &&
      [entry.creditId, entry.originalAuthorId, entry.targetAuthorId].every(
        (id) => typeof id === "string" && id.length > 0,
      )
    )
      return entry;
  } catch {
    /* Malformed approval metadata must never fall back to another credit. */
  }
  return null;
}

function escapeClaimNote(note: string): string {
  return STRUCTURED_NOTE_PREFIX.test(note) ? `\\${note}` : note;
}

function restoreClaimNote(note: string): string {
  return note.startsWith("\\") && STRUCTURED_NOTE_PREFIX.test(note.slice(1)) ? note.slice(1) : note;
}

/** Clean structured proof metadata stored inside `proof_note` (no schema change). */
export function parseClaimProofMeta(proofNote: string): ClaimProofMeta {
  const match = CLAIM_META_PREFIX.exec(proofNote);
  if (!match) return { penName: null, note: restoreClaimNote(proofNote) };
  let decoded = "";
  try {
    decoded = decodeURIComponent(match[2] ?? "");
  } catch {
    decoded = "";
  }
  const cleanedPenName = formatVisibleDisplayName(decoded, "");
  return {
    penName: cleanedPenName.length > 0 ? cleanedPenName : null,
    note: restoreClaimNote(proofNote.slice(match[0].length)),
  };
}

export function parseClaimMode(proofNote: string): ClaimMode | null {
  const match = CLAIM_META_PREFIX.exec(proofNote);
  if (!match) return null;
  return match[1] === "legacy" ? "legacy" : "work_first";
}

export function formatClaimProofNote(
  penName: string | null,
  note: string,
  mode: ClaimMode = "work_first",
): string {
  const trimmedName = penName?.trim() ?? "";
  const trimmedNote = escapeClaimNote(note.trim());
  const prefix = `[PS_CLAIM_V1:${mode}:${encodeURIComponent(trimmedName)}]\n`;
  return `${prefix}${trimmedNote.slice(0, Math.max(0, 2000 - prefix.length))}`;
}

function readString(row: RowRecord, key: string): string {
  const value = row[key];
  return typeof value === "string" ? value : "";
}

function readNullableString(row: RowRecord, key: string): string | null {
  const value = row[key];
  return typeof value === "string" ? value : null;
}

function readNumber(row: RowRecord, key: string): number {
  const value = row[key];
  return typeof value === "number" ? value : Number(value ?? 0) || 0;
}

function failure(
  code: ClaimErrorCode,
  status: ClaimFailure["status"],
  retryAfterSeconds?: number,
): ClaimFailure {
  return retryAfterSeconds === undefined
    ? { ok: false, code, status }
    : { ok: false, code, status, retryAfterSeconds };
}

function isClaimUniqueViolation(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    /UNIQUE constraint failed/i.test(message) &&
    (message.includes("pen_name_claims.user_id") ||
      message.includes("pen_name_claims.author_id") ||
      message.includes("uniq_pen_name_claims_pending"))
  );
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/gu, (match) => `\\${match}`);
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(", ");
}

function parseTargetWorkIds(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((value): value is string => typeof value === "string");
  } catch {
    return [];
  }
}

function toLinkVisibility(value: string): AuthorRow["link_visibility"] {
  return value === "strictly_isolated" ? "strictly_isolated" : "public_grouped";
}

async function insertClaimNotification(
  executor: Executor,
  input: {
    recipientUserId: string;
    authorId: string;
    authorDisplayName: string;
    claimId: string;
    approved: boolean;
    now: Date;
  },
): Promise<void> {
  const excerpt = `认领「${input.authorDisplayName}」${input.approved ? "已获批准" : "未获批准"}`;
  await executor.execute({
    sql: `INSERT INTO notifications
            (id, recipient_user_id, recipient_author_id, type, actor_display, target_type,
             target_id, target_url, excerpt, created_at, read_at)
          VALUES (?, ?, ?, 'claim_decided', '管理员', 'claim', ?, ?, ?, ?, NULL)`,
    args: [
      randomUUID(),
      input.recipientUserId,
      input.authorId,
      input.claimId,
      CLAIM_TARGET_URL,
      excerpt.length <= CLAIM_EXCERPT_MAX ? excerpt : excerpt.slice(0, CLAIM_EXCERPT_MAX),
      input.now.toISOString(),
    ],
  });
}

async function resolveTargetWorkIds(
  executor: Executor,
  authorId: string,
  slugs: readonly string[],
): Promise<{ ok: true; ids: string[] } | ClaimFailure> {
  if (slugs.length === 0) return { ok: true, ids: [] };
  const uniqueSlugs = [...new Set(slugs)];
  const result = await executor.execute({
    sql: `SELECT DISTINCT w.id AS id, w.slug AS slug
            FROM works w
            JOIN work_authors wa ON wa.work_id = w.id AND wa.author_id = ?
           WHERE w.slug IN (${placeholders(uniqueSlugs.length)})`,
    args: [authorId, ...uniqueSlugs],
  });
  const idBySlug = new Map<string, string>();
  for (const row of result.rows) {
    const record: RowRecord = row;
    idBySlug.set(readString(record, "slug"), readString(record, "id"));
  }
  if (idBySlug.size !== uniqueSlugs.length) return failure("invalid_target", 400);
  const ids = uniqueSlugs.map((slug) => idBySlug.get(slug) ?? "");
  return { ok: true, ids: [...new Set(ids)] };
}

interface UnclaimedTargetResolution {
  readonly ids: string[];
  readonly sourceAuthorId: string;
  readonly sourceAuthorSlug: string;
  readonly sourceAuthorIds: string[];
}

async function resolveUnclaimedWorkTargets(
  executor: Executor,
  slugs: readonly string[],
): Promise<{ ok: true; value: UnclaimedTargetResolution } | ClaimFailure> {
  const uniqueSlugs = [...new Set(slugs)];
  if (uniqueSlugs.length === 0) return failure("invalid_target", 400);
  const result = await executor.execute({
    sql: `SELECT w.id AS work_id, w.slug AS work_slug,
                 a.id AS author_id, a.slug AS author_slug
            FROM works w
            JOIN work_authors wa ON wa.work_id = w.id
            JOIN authors a ON a.id = wa.author_id
           WHERE w.slug IN (${placeholders(uniqueSlugs.length)})
             AND w.visibility IN ('published', 'members_only')
             AND wa.is_revealed = 1
             AND a.claimed_by_user_id IS NULL
             AND a.is_claimable = 1
           ORDER BY w.slug ASC, wa.sort_order ASC, wa.id ASC`,
    args: uniqueSlugs,
  });
  const bySlug = new Map<string, { workId: string; authors: { id: string; slug: string }[] }>();
  for (const row of result.rows) {
    const record: RowRecord = row;
    const slug = readString(record, "work_slug");
    const entry = bySlug.get(slug) ?? { workId: readString(record, "work_id"), authors: [] };
    const authorId = readString(record, "author_id");
    if (!entry.authors.some((author) => author.id === authorId)) {
      entry.authors.push({ id: authorId, slug: readString(record, "author_slug") });
    }
    bySlug.set(slug, entry);
  }
  if (uniqueSlugs.some((slug) => (bySlug.get(slug)?.authors.length ?? 0) === 0)) {
    return failure("invalid_target", 400);
  }
  const ordered = uniqueSlugs.map((slug) => bySlug.get(slug)!);
  const first = ordered[0]!;
  return {
    ok: true,
    value: {
      ids: ordered.map((entry) => entry.workId),
      sourceAuthorId: first.authors[0]!.id,
      sourceAuthorSlug: first.authors[0]!.slug,
      sourceAuthorIds: [
        ...new Set(ordered.flatMap((entry) => entry.authors.map((author) => author.id))),
      ],
    },
  };
}

function slugBaseFromPenName(name: string): string {
  const ascii = name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 40);
  return ascii.length >= 2 ? ascii : `pen-${randomUUID().slice(0, 8)}`;
}

async function ensureUniqueAuthorSlug(executor: Executor, base: string): Promise<string> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const candidate = attempt === 0 ? base : `${base}-${attempt + 1}`;
    if (!(await isAuthorPathReserved(executor, candidate))) return candidate;
  }
  return `pen-${randomUUID()}`;
}

async function createClaimantPen(
  executor: Executor,
  input: { userId: string; displayName: string; now: Date },
): Promise<{ id: string; slug: string; displayName: string }> {
  const id = randomUUID();
  const slug = await ensureUniqueAuthorSlug(executor, slugBaseFromPenName(input.displayName));
  await executor.execute({
    sql: `INSERT INTO authors
            (id, slug, display_name, bio_markdown, claimed_by_user_id, is_claimable,
             link_visibility, allow_robots_index, askbox_enabled, askbox_allow_anonymous,
             inbox_rss_token_hash, created_at)
          VALUES (?, ?, ?, '', ?, 0, 'public_grouped', 0, 1, 1, NULL, ?)`,
    args: [id, slug, input.displayName, input.userId, input.now.toISOString()],
  });
  return { id, slug, displayName: input.displayName };
}

interface WorkCreditCandidate {
  readonly creditId: string;
  readonly authorId: string;
  readonly isRevealed: boolean;
  readonly claimedUserId: string | null;
  readonly isClaimable: boolean;
}

interface WorkTargetRows {
  readonly slug: string;
  readonly visibility: string;
  readonly credits: readonly WorkCreditCandidate[];
}

interface RevalidatedWorkTargets {
  readonly creditsByWork: ReadonlyMap<string, WorkTargetRows>;
  readonly chosenByWork: ReadonlyMap<string, WorkCreditCandidate>;
  readonly workSlugs: readonly string[];
}

/**
 * Re-check every selected work inside the approval transaction. The chosen row
 * is exactly one still-eligible unclaimed credit per work, so approval never
 * deletes or rewrites another coauthor's credit.
 */
async function revalidateWorkTargets(
  executor: Executor,
  input: { claimAuthorId: string; claimUserId: string; targetWorkIds: readonly string[] },
): Promise<{ ok: true; value: RevalidatedWorkTargets } | ClaimFailure> {
  const result = await executor.execute({
    sql: `SELECT w.id AS work_id, w.slug AS work_slug, w.visibility AS work_visibility,
                 wa.id AS credit_id, wa.author_id AS author_id, wa.is_revealed AS is_revealed,
                 a.claimed_by_user_id AS claimed_user_id, a.is_claimable AS is_claimable
            FROM works w
            LEFT JOIN work_authors wa ON wa.work_id = w.id
            LEFT JOIN authors a ON a.id = wa.author_id
           WHERE w.id IN (${placeholders(input.targetWorkIds.length)})
           ORDER BY w.id ASC, wa.sort_order ASC, wa.id ASC`,
    args: [...input.targetWorkIds],
  });

  const creditsByWork = new Map<string, WorkTargetRows>();
  for (const row of result.rows) {
    const record: RowRecord = row;
    const workId = readString(record, "work_id");
    const creditId = readString(record, "credit_id");
    const existing = creditsByWork.get(workId);
    const credits = existing === undefined ? [] : [...existing.credits];
    if (creditId.length > 0) {
      credits.push({
        creditId,
        authorId: readString(record, "author_id"),
        isRevealed: readNumber(record, "is_revealed") === 1,
        claimedUserId: readNullableString(record, "claimed_user_id"),
        isClaimable: readNumber(record, "is_claimable") === 1,
      });
    }
    creditsByWork.set(workId, {
      slug: existing?.slug || readString(record, "work_slug"),
      visibility: existing?.visibility || readString(record, "work_visibility"),
      credits,
    });
  }

  const chosenByWork = new Map<string, WorkCreditCandidate>();
  const workSlugs: string[] = [];
  for (const workId of input.targetWorkIds) {
    const work = creditsByWork.get(workId);
    if (work === undefined) return failure("invalid_target", 400);
    if (work.visibility !== "published" && work.visibility !== "members_only") {
      return failure("invalid_target", 400);
    }
    const eligible = work.credits.filter(
      (credit) => credit.isRevealed && credit.claimedUserId === null && credit.isClaimable,
    );
    if (eligible.length === 0) {
      const claimedByAnother = work.credits.some(
        (credit) => credit.claimedUserId !== null && credit.claimedUserId !== input.claimUserId,
      );
      return claimedByAnother
        ? failure("author_already_claimed", 409)
        : failure("invalid_target", 400);
    }
    chosenByWork.set(
      workId,
      eligible.find((credit) => credit.authorId === input.claimAuthorId) ?? eligible[0]!,
    );
    if (work.slug.length > 0) workSlugs.push(work.slug);
  }

  return { ok: true, value: { creditsByWork, chosenByWork, workSlugs } };
}

/**
 * Submit a historical pen-name claim. Duplicate *pending* claims are rejected;
 * a rejected claim may be resubmitted because the partial index only covers
 * `status = 'pending'`.
 */
export async function submitPenNameClaim(
  client: LibsqlClient,
  input: SubmitPenNameClaimInput,
): Promise<ClaimResult<SubmitPenNameClaimSuccess>> {
  const parsed = submitPenNameClaimInputSchema.safeParse(input.rawInput);
  if (!parsed.success) return failure("invalid_input", 400);

  const limited = await enforceNamedAction(client, "claim_submit", input.userId, input.now);
  if (!limited.allowed) {
    return failure("rate_limited", 429, limited.retryAfterSeconds);
  }

  const data = parsed.data;
  const claimMode: ClaimMode = data.authorSlug !== undefined ? "legacy" : "work_first";
  let authorId: string;
  let authorSlug: string;
  let targetWorkIds: string[];

  if (data.authorSlug !== undefined) {
    const authorResult = await client.execute({
      sql: "SELECT id, slug, display_name, is_claimable, claimed_by_user_id FROM authors WHERE slug = ? LIMIT 1",
      args: [data.authorSlug],
    });
    const authorRow = authorResult.rows[0];
    if (!authorRow) return failure("not_found", 404);

    const authorRecord: RowRecord = authorRow;
    authorId = readString(authorRecord, "id");
    authorSlug = readString(authorRecord, "slug");
    if (readNumber(authorRecord, "is_claimable") !== 1) {
      return failure("author_not_claimable", 409);
    }
    if (readNullableString(authorRecord, "claimed_by_user_id") !== null) {
      return failure("author_already_claimed", 409);
    }

    const resolved = await resolveTargetWorkIds(client, authorId, data.targetWorkSlugs);
    if (!resolved.ok) return resolved;
    targetWorkIds = resolved.ids;
  } else {
    const resolved = await resolveUnclaimedWorkTargets(client, data.targetWorkSlugs);
    if (!resolved.ok) return resolved;
    authorId = resolved.value.sourceAuthorId;
    authorSlug = resolved.value.sourceAuthorSlug;
    targetWorkIds = resolved.value.ids;
  }

  // D81 — a mail-intake work is one claimable piece, never a shared
  // pen name. Accept exactly one target and refuse a second concurrent
  // application, so two same-titled pieces can never be transferred together.
  if (targetWorkIds.length > 0) {
    const placeholders = targetWorkIds.map(() => "?").join(", ");
    const intakeTargets = await client.execute({
      sql: `SELECT work_id FROM event_submissions
             WHERE intake_idempotency_key IS NOT NULL AND work_id IN (${placeholders})`,
      args: targetWorkIds,
    });
    if (intakeTargets.rows.length > 0) {
      if (targetWorkIds.length !== 1) return failure("invalid_target", 400);
      const targetWorkId = targetWorkIds[0];
      if (targetWorkId === undefined) return failure("invalid_target", 400);
      const alreadyPending = await client.execute({
        sql: `SELECT 1 FROM pen_name_claims c
               WHERE c.status = 'pending'
                 AND EXISTS (
                   SELECT 1 FROM json_each(c.target_work_ids_json) WHERE value = ?
                 )
               LIMIT 1`,
        args: [targetWorkId],
      });
      if (alreadyPending.rows.length > 0) return failure("claim_exists", 409);
    }
  }

  const preferredPenName = data.preferredPenName?.trim() || data.targetAuthorSlug?.trim() || null;
  const proofNote = formatClaimProofNote(preferredPenName, data.proofNote, claimMode);

  try {
    return await withWriteTransaction(client, async (tx) => {
      const intake = await tx.execute({
        sql: "SELECT 1 FROM work_authors wa JOIN event_submissions es ON es.work_id=wa.work_id WHERE wa.author_id=? AND es.intake_idempotency_key IS NOT NULL LIMIT 1",
        args: [authorId],
      });
      if (intake.rows.length && (claimMode === "legacy" || targetWorkIds.length !== 1))
        return failure("invalid_target", 400);
      const pending = await tx.execute({
        sql: `SELECT id FROM pen_name_claims c
               WHERE status='pending' AND ((user_id=? AND author_id=? AND ?=0) OR
                (?=1 AND EXISTS(SELECT 1 FROM json_each(c.target_work_ids_json) WHERE value=?)))
               LIMIT 1`,
        args: [
          input.userId,
          authorId,
          intake.rows.length,
          intake.rows.length,
          targetWorkIds[0] ?? null,
        ],
      });
      if (pending.rows.length > 0) return failure("claim_exists", 409);

      const claimId = randomUUID();
      await tx.execute({
        sql: `INSERT INTO pen_name_claims
                (id, user_id, author_id, target_work_ids_json, requested_link_visibility,
                 proof_note, status, reviewed_by_id, reviewed_at, created_at)
              VALUES (?, ?, ?, ?, ?, ?, 'pending', NULL, NULL, ?)`,
        args: [
          claimId,
          input.userId,
          authorId,
          JSON.stringify(targetWorkIds),
          data.requestedLinkVisibility,
          proofNote,
          input.now.toISOString(),
        ],
      });
      return { ok: true, claimId, authorSlug, preferredPenName };
    });
  } catch (error) {
    if (isClaimUniqueViolation(error)) return failure("claim_exists", 409);
    throw error;
  }
}

async function loadPendingClaim(
  executor: Executor,
  claimId: string,
): Promise<{
  claimId: string;
  userId: string;
  authorId: string;
  authorSlug: string;
  authorDisplayName: string;
  requestedLinkVisibility: AuthorRow["link_visibility"];
  targetWorkIds: string[];
  proofNote: string;
  status: "pending" | "approved" | "rejected";
} | null> {
  const result = await executor.execute({
    sql: `SELECT c.id AS claim_id,
                 c.user_id AS user_id,
                 c.author_id AS author_id,
                 c.target_work_ids_json AS target_work_ids_json,
                 c.requested_link_visibility AS requested_link_visibility,
                 c.proof_note AS proof_note,
                 c.status AS status,
                 a.slug AS author_slug,
                 a.display_name AS author_display_name
            FROM pen_name_claims c
            JOIN authors a ON a.id = c.author_id
           WHERE c.id = ?
           LIMIT 1`,
    args: [claimId],
  });
  const row = result.rows[0];
  if (!row) return null;
  const record: RowRecord = row;
  const status = readString(record, "status");
  return {
    claimId: readString(record, "claim_id"),
    userId: readString(record, "user_id"),
    authorId: readString(record, "author_id"),
    authorSlug: readString(record, "author_slug"),
    authorDisplayName: readString(record, "author_display_name"),
    requestedLinkVisibility: toLinkVisibility(readString(record, "requested_link_visibility")),
    targetWorkIds: parseTargetWorkIds(readString(record, "target_work_ids_json")),
    proofNote: readString(record, "proof_note"),
    status: status === "approved" ? "approved" : status === "rejected" ? "rejected" : "pending",
  };
}

/** Approve one pending claim atomically; every other pending claim for the pen name is rejected. */
export async function approvePenNameClaim(
  client: LibsqlClient,
  input: { claimId: string; reviewerId: string; now: Date },
): Promise<ClaimResult<ClaimDecisionSuccess>> {
  return withWriteTransaction(client, async (tx) => {
    const claim = await loadPendingClaim(tx, input.claimId);
    if (claim === null) return failure("not_found", 404);
    if (claim.userId === input.reviewerId || !(await hasGrant(tx, input.reviewerId, "members")))
      return failure("forbidden", 403);
    if (claim.status !== "pending") return failure("claim_not_pending", 409);

    const proofMeta = parseClaimProofMeta(claim.proofNote);
    const claimMode =
      parseClaimMode(claim.proofNote) ??
      (claim.targetWorkIds.length === 0 ? "legacy" : "work_first");
    const transfers = new Map<string, ClaimTransfer>();
    let targetAuthorId = claim.authorId;
    let targetAuthorSlug = claim.authorSlug;
    let targetAuthorDisplayName = claim.authorDisplayName;
    const workSlugs: string[] = [];
    const eventSlugs = new Set<string>();
    const eventIds = new Set<string>();
    const touchedSourceAuthorIds = new Set<string>();
    const mergedExistingWorkIds = new Set<string>();

    if (claimMode === "legacy") {
      const intake = await tx.execute({
        sql: "SELECT 1 FROM work_authors wa JOIN event_submissions es ON es.work_id=wa.work_id WHERE wa.author_id=? AND es.intake_idempotency_key IS NOT NULL LIMIT 1",
        args: [claim.authorId],
      });
      if (intake.rows.length) return failure("invalid_target", 400);
      // Explicit `authorSlug` claims keep their original meaning: the whole
      // historical pen name changes owner, so every work under it follows.
      // Defense-in-depth: also require `is_claimable = 1` and clear any residual `inbox_rss_token_hash`.
      const claimed = await tx.execute({
        sql: `UPDATE authors
                 SET claimed_by_user_id = ?, link_visibility = ?, inbox_rss_token_hash = NULL
               WHERE id = ? AND claimed_by_user_id IS NULL AND is_claimable = 1`,
        args: [claim.userId, claim.requestedLinkVisibility, claim.authorId],
      });
      if (claimed.rowsAffected !== 1) return failure("author_already_claimed", 409);

      if (claim.targetWorkIds.length > 0) {
        const workRows = await tx.execute({
          sql: `SELECT id, slug FROM works WHERE id IN (${placeholders(claim.targetWorkIds.length)})`,
          args: claim.targetWorkIds,
        });
        for (const row of workRows.rows) {
          const slug = readString(row as RowRecord, "slug");
          if (slug.length > 0) workSlugs.push(slug);
        }
        for (const workId of claim.targetWorkIds) {
          await tx.execute({
            sql: "UPDATE works SET needs_search_reindex = 1 WHERE id = ?",
            args: [workId],
          });
        }
      }
    } else {
      if (claim.targetWorkIds.length === 0) return failure("invalid_target", 400);

      // Resolve the pen name before touching credits. The target is either an
      // existing owned pen, an explicitly requested new pen, or a fresh pen
      // named after the claimant. The historical source pen is never absorbed.
      const preferredPenName = proofMeta.penName;
      let existing: RowRecord | undefined;
      if (preferredPenName !== null) {
        const found = await tx.execute({
          sql: `SELECT id, slug, display_name FROM authors
                 WHERE claimed_by_user_id = ? AND (display_name = ? OR slug = ?)
                 ORDER BY created_at ASC, id ASC
                 LIMIT 1`,
          args: [claim.userId, preferredPenName, preferredPenName],
        });
        existing = found.rows[0] as RowRecord | undefined;
      } else {
        const primary = await tx.execute({
          sql: `SELECT id, slug, display_name FROM authors
                 WHERE claimed_by_user_id = ?
                 ORDER BY created_at ASC, id ASC
                 LIMIT 1`,
          args: [claim.userId],
        });
        existing = primary.rows[0] as RowRecord | undefined;
      }

      const revalidated = await revalidateWorkTargets(tx, {
        claimAuthorId: claim.authorId,
        claimUserId: claim.userId,
        targetWorkIds: claim.targetWorkIds,
      });
      if (!revalidated.ok) return revalidated;
      const { creditsByWork, chosenByWork, workSlugs: targetSlugs } = revalidated.value;
      workSlugs.push(...targetSlugs);

      if (existing !== undefined) {
        targetAuthorId = readString(existing, "id");
        targetAuthorSlug = readString(existing, "slug");
        targetAuthorDisplayName = readString(existing, "display_name");
      } else if (preferredPenName !== null) {
        const pen = await createClaimantPen(tx, {
          userId: claim.userId,
          displayName: preferredPenName,
          now: input.now,
        });
        targetAuthorId = pen.id;
        targetAuthorSlug = pen.slug;
        targetAuthorDisplayName = pen.displayName;
      } else {
        const userResult = await tx.execute({
          sql: "SELECT profile_nickname FROM users WHERE id = ? LIMIT 1",
          args: [claim.userId],
        });
        const userRow = userResult.rows[0] as RowRecord | undefined;
        const nickname = (
          userRow === undefined ? "" : readString(userRow, "profile_nickname")
        ).trim();
        const pen = await createClaimantPen(tx, {
          userId: claim.userId,
          displayName: formatVisibleDisplayName(nickname, "成员"),
          now: input.now,
        });
        targetAuthorId = pen.id;
        targetAuthorSlug = pen.slug;
        targetAuthorDisplayName = pen.displayName;
      }

      for (const workId of claim.targetWorkIds) {
        const work = creditsByWork.get(workId);
        const chosen = chosenByWork.get(workId);
        if (work === undefined || chosen === undefined) {
          return failure("invalid_target", 400);
        }
        touchedSourceAuthorIds.add(chosen.authorId);
        if (chosen.authorId !== targetAuthorId) {
          const targetAlreadyCredited = work.credits.some(
            (credit) => credit.authorId === targetAuthorId,
          );
          if (targetAlreadyCredited) {
            // Merging into a pen that already holds a credit on this work must
            // remove only the selected duplicate, never another coauthor.
            // Record it so a later per-work rollback cannot strip the claimant's original credit.
            mergedExistingWorkIds.add(workId);
            await tx.execute({
              sql: "DELETE FROM work_authors WHERE id = ?",
              args: [chosen.creditId],
            });
          } else {
            transfers.set(workId, {
              creditId: chosen.creditId,
              originalAuthorId: chosen.authorId,
              targetAuthorId,
            });
            await tx.execute({
              sql: "UPDATE work_authors SET author_id = ? WHERE id = ?",
              args: [targetAuthorId, chosen.creditId],
            });
          }
        }
        await tx.execute({
          sql: "UPDATE works SET needs_search_reindex = 1 WHERE id = ?",
          args: [workId],
        });
      }

      // Empty source pen names are closed to further claiming. A work-first
      // claim transfers only the selected work credits and never attaches
      // historical or unsigned ("佚名") source pens to the claimant's account.
      for (const authorId of touchedSourceAuthorIds) {
        if (authorId === targetAuthorId) continue;
        const remaining = await tx.execute({
          sql: "SELECT COUNT(*) AS n FROM work_authors WHERE author_id = ?",
          args: [authorId],
        });
        if (Number(remaining.rows[0]?.["n"] ?? 0) === 0) {
          await tx.execute({
            sql: `UPDATE authors SET is_claimable = 0
                   WHERE id = ? AND claimed_by_user_id IS NULL`,
            args: [authorId],
          });
        }
      }
    }

    if (claim.targetWorkIds.length > 0) {
      const eventRows = await tx.execute({
        sql: `SELECT DISTINCT e.id AS id, e.slug AS slug
                FROM event_submissions es
                JOIN events e ON e.id = es.event_id
               WHERE es.work_id IN (${placeholders(claim.targetWorkIds.length)})`,
        args: claim.targetWorkIds,
      });
      for (const row of eventRows.rows) {
        const eid = readString(row as RowRecord, "id");
        const slug = readString(row as RowRecord, "slug");
        if (eid.length > 0) eventIds.add(eid);
        if (slug.length > 0) eventSlugs.add(slug);
      }
    }

    const rollbackableWorkIds =
      mergedExistingWorkIds.size > 0
        ? claim.targetWorkIds.filter((wid) => !mergedExistingWorkIds.has(wid))
        : claim.targetWorkIds;
    await tx.execute({
      sql: `UPDATE pen_name_claims
               SET status = 'approved', reviewed_by_id = ?, reviewed_at = ?, target_work_ids_json = ?,proof_note=?
             WHERE id = ?`,
      args: [
        input.reviewerId,
        input.now.toISOString(),
        JSON.stringify(rollbackableWorkIds),
        claimMode === "legacy"
          ? claim.proofNote
          : "[PS_CLAIM_V1:work_first:" +
            encodeURIComponent(proofMeta.penName ?? "") +
            ":" +
            Buffer.from(JSON.stringify(Object.fromEntries(transfers))).toString("base64url") +
            "]\n" +
            escapeClaimNote(proofMeta.note),
        claim.claimId,
      ],
    });
    await recordAdminAuditLog(tx, {
      actorUserId: input.reviewerId,
      action: "claim_approve",
      targetType: "pen_name_claim",
      targetId: claim.claimId,
      metadata: {
        claimantUserId: claim.userId,
        authorSlug: targetAuthorSlug,
        claimMode,
        workCount: claim.targetWorkIds.length,
      },
      createdAt: input.now.toISOString(),
    });
    await insertClaimNotification(tx, {
      recipientUserId: claim.userId,
      authorId: targetAuthorId,
      authorDisplayName: targetAuthorDisplayName,
      claimId: claim.claimId,
      approved: true,
      now: input.now,
    });

    const otherPending = await tx.execute({
      sql: `SELECT id, user_id, proof_note FROM pen_name_claims
             WHERE status = 'pending' AND id <> ?
               AND (
                 (? = 'legacy' AND author_id = ?)
                 OR EXISTS(
                   SELECT 1 FROM json_each(target_work_ids_json)
                    WHERE value IN (SELECT value FROM json_each(?))
                 )
               )`,
      args: [claim.claimId, claimMode, claim.authorId, JSON.stringify(claim.targetWorkIds)],
    });
    const affectedUserIds: string[] = [claim.userId];
    for (const row of otherPending.rows) {
      const record: RowRecord = row;
      const otherClaimId = readString(record, "id");
      const otherUserId = readString(record, "user_id");
      const otherMeta = parseClaimProofMeta(readString(record, "proof_note"));
      await tx.execute({
        sql: `UPDATE pen_name_claims
                 SET status = 'rejected', reviewed_by_id = ?, reviewed_at = ?
               WHERE id = ? AND status = 'pending'`,
        args: [input.reviewerId, input.now.toISOString(), otherClaimId],
      });
      await insertClaimNotification(tx, {
        recipientUserId: otherUserId,
        authorId: claim.authorId,
        authorDisplayName: otherMeta.penName ?? claim.authorDisplayName,
        claimId: otherClaimId,
        approved: false,
        now: input.now,
      });
      if (!affectedUserIds.includes(otherUserId)) affectedUserIds.push(otherUserId);
    }

    const related = await tx.execute({
      sql: `SELECT slug FROM authors
             WHERE claimed_by_user_id = ?`,
      args: [claim.userId],
    });
    const cacheTags = new Set<CacheTag>([
      cacheTag.publicProfiles(),
      cacheTag.user(claim.userId),
      cacheTag.author(targetAuthorSlug),
      cacheTag.author(claim.authorSlug),
      cacheTag.home(),
      cacheTag.searchFacets(),
      cacheTag.feed(),
      cacheTag.eventsIndex(),
      cacheTag.reviewsIndex(),
    ]);
    if (touchedSourceAuthorIds.size > 0) {
      const touchedSlugs = await tx.execute({
        sql: `SELECT slug FROM authors WHERE id IN (${placeholders(touchedSourceAuthorIds.size)})`,
        args: [...touchedSourceAuthorIds],
      });
      for (const row of touchedSlugs.rows) {
        const slug = readString(row as RowRecord, "slug");
        if (slug.length > 0) cacheTags.add(cacheTag.author(slug));
      }
    }
    for (const row of related.rows) {
      const slug = readString(row as RowRecord, "slug");
      if (slug.length > 0) cacheTags.add(cacheTag.author(slug));
    }
    for (const slug of workSlugs) cacheTags.add(cacheTag.work(slug));
    for (const slug of eventSlugs) cacheTags.add(cacheTag.event(slug));
    for (const eid of eventIds) cacheTags.add(cacheTag.reviews(eid));

    const merge = await mergePendingTagsInTransaction(tx, [...cacheTags], input.now);
    return {
      ok: true,
      authorSlug: targetAuthorSlug,
      affectedUserIds,
      cacheTags: [...cacheTags],
      cacheSnapshot: merge.snapshot,
    };
  });
}

/** Reject one pending claim and notify its owner. */
export async function rejectPenNameClaim(
  client: LibsqlClient,
  input: { claimId: string; reviewerId: string; now: Date },
): Promise<ClaimResult<ClaimDecisionSuccess>> {
  return withWriteTransaction(client, async (tx) => {
    const claim = await loadPendingClaim(tx, input.claimId);
    if (claim === null) return failure("not_found", 404);
    if (claim.userId === input.reviewerId || !(await hasGrant(tx, input.reviewerId, "members")))
      return failure("forbidden", 403);
    if (claim.status !== "pending") return failure("claim_not_pending", 409);

    await tx.execute({
      sql: `UPDATE pen_name_claims
               SET status = 'rejected', reviewed_by_id = ?, reviewed_at = ?
             WHERE id = ? AND status = 'pending'`,
      args: [input.reviewerId, input.now.toISOString(), claim.claimId],
    });
    await recordAdminAuditLog(tx, {
      actorUserId: input.reviewerId,
      action: "claim_reject",
      targetType: "pen_name_claim",
      targetId: claim.claimId,
      metadata: { claimantUserId: claim.userId, authorSlug: claim.authorSlug },
      createdAt: input.now.toISOString(),
    });
    const proofMeta = parseClaimProofMeta(claim.proofNote);
    await insertClaimNotification(tx, {
      recipientUserId: claim.userId,
      authorId: claim.authorId,
      authorDisplayName: proofMeta.penName ?? claim.authorDisplayName,
      claimId: claim.claimId,
      approved: false,
      now: input.now,
    });

    return {
      ok: true,
      authorSlug: claim.authorSlug,
      affectedUserIds: [claim.userId],
      cacheTags: [],
      cacheSnapshot: null,
    };
  });
}

/** Cancel the user's own pending claim before staff review. */
export async function cancelOwnPenNameClaim(
  client: LibsqlClient,
  input: { claimId: string; userId: string },
): Promise<ClaimResult<{ claimId: string }>> {
  return withWriteTransaction(client, async (tx) => {
    const claim = await loadPendingClaim(tx, input.claimId);
    if (claim === null) return failure("not_found", 404);
    if (claim.userId !== input.userId) return failure("forbidden", 403);
    if (claim.status !== "pending") return failure("claim_not_pending", 409);

    const deleted = await tx.execute({
      sql: "DELETE FROM pen_name_claims WHERE id = ? AND user_id = ? AND status = 'pending'",
      args: [input.claimId, input.userId],
    });
    if (deleted.rowsAffected !== 1) return failure("claim_not_pending", 409);
    return { ok: true, claimId: input.claimId };
  });
}

async function createUnclaimedAuthor(
  executor: Executor,
  input: { displayName: string; now: Date },
): Promise<{ id: string; slug: string; displayName: string }> {
  const id = randomUUID();
  const displayName = input.displayName.trim() || "佚名";
  const slug = await ensureUniqueAuthorSlug(executor, slugBaseFromPenName(displayName));
  await executor.execute({
    sql: `INSERT INTO authors
            (id, slug, display_name, bio_markdown, claimed_by_user_id, is_claimable,
             link_visibility, allow_robots_index, askbox_enabled, askbox_allow_anonymous,
             inbox_rss_token_hash, created_at)
          VALUES (?, ?, ?, '', NULL, 1, 'public_grouped', 0, 1, 1, NULL, ?)`,
    args: [id, slug, displayName, input.now.toISOString()],
  });
  return { id, slug, displayName };
}

/**
 * Roll back an approved claim (either a single claimed work or a legacy whole-pen claim).
 * Callable by the claimant themselves (self-service rollback for misclaimed works)
 * or by staff with `moderation` / `members` grant.
 */
export async function rollbackClaimedWork(
  client: LibsqlClient,
  input: { claimId: string; workId: string | null; actorId: string; now: Date },
): Promise<ClaimResult<ClaimRollbackSuccess>> {
  return withWriteTransaction(client, async (tx) => {
    const claim = await loadPendingClaim(tx, input.claimId);
    if (claim === null) return failure("not_found", 404);
    const isSelf = claim.userId === input.actorId;
    const isStaff =
      !isSelf &&
      ((await hasGrant(tx, input.actorId, "moderation")) ||
        (await hasGrant(tx, input.actorId, "members")));
    if (!isSelf && !isStaff) return failure("forbidden", 403);
    if (claim.status !== "approved") return failure("claim_not_approved", 409);

    const cacheTags = new Set<CacheTag>([
      cacheTag.publicProfiles(),
      cacheTag.user(claim.userId),
      cacheTag.author(claim.authorSlug),
      cacheTag.home(),
      cacheTag.searchFacets(),
      cacheTag.feed(),
      cacheTag.eventsIndex(),
      cacheTag.reviewsIndex(),
      cacheTag.salon("folios"),
    ]);

    const relatedPens = await tx.execute({
      sql: "SELECT slug FROM authors WHERE claimed_by_user_id = ?",
      args: [claim.userId],
    });
    for (const row of relatedPens.rows) {
      const slug = readString(row as RowRecord, "slug");
      if (slug.length > 0) cacheTags.add(cacheTag.author(slug));
    }

    // Legacy whole-pen claim rollback (`workId === null` on a legacy claim)
    const rollbackMode =
      parseClaimMode(claim.proofNote) ??
      (claim.targetWorkIds.length === 0 ? "legacy" : "work_first");
    if (input.workId === null) {
      if (rollbackMode !== "legacy") return failure("invalid_target", 400);
      // Security (P0): clear `inbox_rss_token_hash`, `bio_markdown`, and `users.askbox_author_id`
      // so a prior claimant cannot retain private inbox RSS access or profile leakage if another user claims this pen.
      const updated = await tx.execute({
        sql: `UPDATE authors
                 SET claimed_by_user_id = NULL, is_claimable = 1,
                     inbox_rss_token_hash = NULL, bio_markdown = ''
               WHERE id = ? AND claimed_by_user_id = ?`,
        args: [claim.authorId, claim.userId],
      });
      if (updated.rowsAffected !== 1) return failure("already_reverted", 409);
      await tx.execute({
        sql: "UPDATE users SET askbox_author_id = NULL WHERE id = ? AND askbox_author_id = ?",
        args: [claim.userId, claim.authorId],
      });

      const affectedWorks = await tx.execute({
        sql: `SELECT w.id, w.slug FROM works w
                JOIN work_authors wa ON wa.work_id = w.id
               WHERE wa.author_id = ?`,
        args: [claim.authorId],
      });
      const affectedWorkIds: string[] = [];
      for (const row of affectedWorks.rows) {
        const rec = row as RowRecord;
        const wId = readString(rec, "id");
        const wSlug = readString(rec, "slug");
        if (wId) affectedWorkIds.push(wId);
        if (wSlug) cacheTags.add(cacheTag.work(wSlug));
      }
      if (affectedWorkIds.length > 0) {
        await tx.execute({
          sql: `UPDATE works SET needs_search_reindex = 1 WHERE id IN (${placeholders(affectedWorkIds.length)})`,
          args: affectedWorkIds,
        });
        const eventRows = await tx.execute({
          sql: `SELECT DISTINCT e.id AS id, e.slug AS slug
                  FROM event_submissions es
                  JOIN events e ON e.id = es.event_id
                 WHERE es.work_id IN (${placeholders(affectedWorkIds.length)})`,
          args: affectedWorkIds,
        });
        for (const row of eventRows.rows) {
          const eid = readString(row as RowRecord, "id");
          const slug = readString(row as RowRecord, "slug");
          if (slug) cacheTags.add(cacheTag.event(slug));
          if (eid) cacheTags.add(cacheTag.reviews(eid));
        }
      }

      if (isStaff) {
        await recordAdminAuditLog(tx, {
          actorUserId: input.actorId,
          action: "claim_rollback_legacy",
          targetType: "pen_name_claim",
          targetId: claim.claimId,
          metadata: { claimantUserId: claim.userId, authorSlug: claim.authorSlug },
          createdAt: input.now.toISOString(),
        });
        const excerpt = `管理员已回退笔名「${claim.authorDisplayName}」的认领关联`;
        await tx.execute({
          sql: `INSERT INTO notifications
                  (id, recipient_user_id, recipient_author_id, type, actor_display, target_type,
                   target_id, target_url, excerpt, created_at, read_at)
                VALUES (?, ?, ?, 'claim_decided', '管理员', 'claim', ?, ?, ?, ?, NULL)`,
          args: [
            randomUUID(),
            claim.userId,
            claim.authorId,
            claim.claimId,
            CLAIM_TARGET_URL,
            excerpt.slice(0, CLAIM_EXCERPT_MAX),
            input.now.toISOString(),
          ],
        });
      }

      const merge = await mergePendingTagsInTransaction(tx, [...cacheTags], input.now);
      return {
        ok: true,
        claimId: claim.claimId,
        workId: null,
        workSlug: null,
        restoredAuthorSlug: claim.authorSlug,
        cacheTags: [...cacheTags],
        cacheSnapshot: merge.snapshot,
      };
    }

    // Per-work rollback from an approved claim
    if (!claim.targetWorkIds.includes(input.workId)) {
      return failure("invalid_target", 400);
    }

    const workRes = await tx.execute({
      sql: "SELECT id, slug, title, visibility FROM works WHERE id = ? LIMIT 1",
      args: [input.workId],
    });
    const workRow = workRes.rows[0] as RowRecord | undefined;
    if (!workRow) return failure("not_found", 404);
    const workSlug = readString(workRow, "slug");
    const workTitle = readString(workRow, "title");
    if (workRow["visibility"] === "submitted_sealed") {
      return failure("forbidden", 403);
    }

    const transfer = readTransfer(claim.proofNote, input.workId);
    if (
      transfer === null ||
      (!transfer && rollbackMode === "work_first" && claim.targetWorkIds.length !== 1)
    )
      return failure("ambiguous_credit", 409);
    const originalAuthorId = transfer?.originalAuthorId ?? claim.authorId;
    const creditRes = await tx.execute({
      sql: `SELECT wa.id AS credit_id, wa.author_id AS author_id, wa.is_revealed AS is_revealed,
                   a.slug AS author_slug, a.display_name AS display_name
              FROM work_authors wa
              JOIN authors a ON a.id = wa.author_id
             WHERE wa.work_id = ? AND a.claimed_by_user_id = ?
             ${transfer ? "AND wa.id = ? AND wa.author_id = ?" : ""}`,
      args: [
        input.workId,
        claim.userId,
        ...(transfer ? [transfer.creditId, transfer.targetAuthorId] : []),
      ],
    });
    if (creditRes.rows.length > 1) return failure("ambiguous_credit", 409);
    const creditRow = creditRes.rows[0] as RowRecord | undefined;
    if (!creditRow) return failure("already_reverted", 409);
    if (readNumber(creditRow, "is_revealed") !== 1) return failure("forbidden", 403);

    const creditId = readString(creditRow, "credit_id");
    const oldAuthorSlug = readString(creditRow, "author_slug");
    if (oldAuthorSlug) cacheTags.add(cacheTag.author(oldAuthorSlug));

    // Reuse original unclaimed historical author if still unclaimed & not already on this work;
    // otherwise create a fresh unclaimed claimable author preserving the historical display name.
    const sourceAuthorRes = await tx.execute({
      sql: `SELECT id, slug, display_name, claimed_by_user_id FROM authors WHERE id = ? LIMIT 1`,
      args: [originalAuthorId],
    });
    const sourceAuthorRow = sourceAuthorRes.rows[0] as RowRecord | undefined;
    const sourceUnclaimed =
      sourceAuthorRow !== undefined &&
      readNullableString(sourceAuthorRow, "claimed_by_user_id") === null;
    const sourceAlreadyOnWork = sourceUnclaimed
      ? (
          await tx.execute({
            sql: "SELECT 1 FROM work_authors WHERE work_id = ? AND author_id = ? LIMIT 1",
            args: [input.workId, originalAuthorId],
          })
        ).rows.length > 0
      : false;

    let restoredAuthorId: string;
    let restoredAuthorSlug: string;
    if (sourceUnclaimed && !sourceAlreadyOnWork) {
      restoredAuthorId = originalAuthorId;
      restoredAuthorSlug = readString(sourceAuthorRow, "slug");
      await tx.execute({
        sql: "UPDATE authors SET is_claimable = 1 WHERE id = ? AND claimed_by_user_id IS NULL",
        args: [restoredAuthorId],
      });
    } else {
      const fresh = await createUnclaimedAuthor(tx, {
        displayName:
          (sourceAuthorRow && readString(sourceAuthorRow, "display_name")) ||
          readString(creditRow, "display_name") ||
          "佚名",
        now: input.now,
      });
      restoredAuthorId = fresh.id;
      restoredAuthorSlug = fresh.slug;
    }

    await tx.execute({
      sql: "UPDATE work_authors SET author_id = ? WHERE id = ?",
      args: [restoredAuthorId, creditId],
    });
    await tx.execute({
      sql: "UPDATE works SET needs_search_reindex = 1 WHERE id = ?",
      args: [input.workId],
    });

    cacheTags.add(cacheTag.author(restoredAuthorSlug));
    if (workSlug) cacheTags.add(cacheTag.work(workSlug));
    const eventRows = await tx.execute({
      sql: `SELECT DISTINCT e.id AS id, e.slug AS slug
              FROM event_submissions es
              JOIN events e ON e.id = es.event_id
             WHERE es.work_id = ?`,
      args: [input.workId],
    });
    for (const row of eventRows.rows) {
      const eid = readString(row as RowRecord, "id");
      const slug = readString(row as RowRecord, "slug");
      if (slug) cacheTags.add(cacheTag.event(slug));
      if (eid) cacheTags.add(cacheTag.reviews(eid));
    }

    if (isStaff) {
      await recordAdminAuditLog(tx, {
        actorUserId: input.actorId,
        action: "claim_rollback_work",
        targetType: "pen_name_claim",
        targetId: claim.claimId,
        metadata: { claimantUserId: claim.userId, workId: input.workId, workSlug },
        createdAt: input.now.toISOString(),
      });
      const excerpt = `管理员已解除作品《${workTitle || workSlug}》的认领关联`;
      await tx.execute({
        sql: `INSERT INTO notifications
                (id, recipient_user_id, recipient_author_id, type, actor_display, target_type,
                 target_id, target_url, excerpt, created_at, read_at)
              VALUES (?, ?, ?, 'claim_decided', '管理员', 'claim', ?, ?, ?, ?, NULL)`,
        args: [
          randomUUID(),
          claim.userId,
          restoredAuthorId,
          claim.claimId,
          CLAIM_TARGET_URL,
          excerpt.slice(0, CLAIM_EXCERPT_MAX),
          input.now.toISOString(),
        ],
      });
    }

    const merge = await mergePendingTagsInTransaction(tx, [...cacheTags], input.now);
    return {
      ok: true,
      claimId: claim.claimId,
      workId: input.workId,
      workSlug: workSlug || null,
      restoredAuthorSlug,
      cacheTags: [...cacheTags],
      cacheSnapshot: merge.snapshot,
    };
  });
}

/** Claims submitted by one account, newest first. */
export async function listOwnClaims(
  client: LibsqlClient,
  userId: string,
): Promise<OwnPenNameClaim[]> {
  const result = await client.execute({
    sql: `SELECT c.id AS claim_id,
                 c.author_id AS author_id,
                 c.target_work_ids_json AS target_work_ids_json,
                 c.requested_link_visibility AS requested_link_visibility,
                 c.proof_note AS proof_note,
                 c.status AS status,
                 c.reviewed_at AS reviewed_at,
                 c.created_at AS created_at,
                 a.slug AS author_slug,
                 a.display_name AS author_display_name,
                 a.claimed_by_user_id AS author_claimed_by
            FROM pen_name_claims c
            JOIN authors a ON a.id = c.author_id
           WHERE c.user_id = ?
           ORDER BY c.created_at DESC, c.id DESC`,
    args: [userId],
  });

  const approvedWorkIds = new Set<string>();
  const parsedRows = result.rows.map((row) => {
    const record: RowRecord = row;
    const status = readString(record, "status");
    const normalizedStatus: OwnPenNameClaim["status"] =
      status === "approved" ? "approved" : status === "rejected" ? "rejected" : "pending";
    const targetWorkIds = parseTargetWorkIds(readString(record, "target_work_ids_json"));
    if (normalizedStatus === "approved") {
      for (const id of targetWorkIds) approvedWorkIds.add(id);
    }
    return { record, normalizedStatus, targetWorkIds };
  });

  const heldWorkIds = new Map<string, Map<string, string>>();
  if (approvedWorkIds.size > 0) {
    const ids = [...approvedWorkIds];
    const heldRes = await client.execute({
      sql: `SELECT wa.work_id AS work_id,wa.id,wa.author_id
              FROM work_authors wa
              JOIN authors a ON a.id = wa.author_id
             WHERE wa.work_id IN (${placeholders(ids.length)})
               AND a.claimed_by_user_id = ?
               AND wa.is_revealed = 1`,
      args: [...ids, userId],
    });
    for (const row of heldRes.rows) {
      const wid = readString(row as RowRecord, "work_id");
      const held = heldWorkIds.get(wid) ?? new Map<string, string>();
      held.set(String(row["id"]), String(row["author_id"]));
      heldWorkIds.set(wid, held);
    }
  }

  return parsedRows.map(({ record, normalizedStatus, targetWorkIds }) => {
    const rawProof = readString(record, "proof_note");
    const proof = parseClaimProofMeta(rawProof);
    const mode = parseClaimMode(rawProof) ?? (targetWorkIds.length === 0 ? "legacy" : "work_first");
    const activeWorkIds =
      normalizedStatus === "approved"
        ? targetWorkIds.filter((id) => {
            const entry = readTransfer(rawProof, id);
            return entry
              ? heldWorkIds.get(id)?.get(entry.creditId) === entry.targetAuthorId
              : entry !== null && heldWorkIds.has(id);
          })
        : [];
    const canRollbackLegacyPen =
      normalizedStatus === "approved" &&
      mode === "legacy" &&
      readNullableString(record, "author_claimed_by") === userId;
    return {
      claimId: readString(record, "claim_id"),
      authorSlug: readString(record, "author_slug"),
      authorDisplayName: readString(record, "author_display_name"),
      preferredPenName: proof.penName,
      requestedLinkVisibility: toLinkVisibility(readString(record, "requested_link_visibility")),
      proofNote: proof.note,
      targetWorkIds,
      activeWorkIds,
      canRollbackLegacyPen,
      status: normalizedStatus,
      reviewedAt: readNullableString(record, "reviewed_at"),
      createdAt: readString(record, "created_at"),
    };
  });
}

/**
 * Unclaimed, claimable pen names matching a literal search term. `%` and `_`
 * are escaped so a user query can never become a wildcard scan.
 */
export async function listClaimableAuthors(
  client: LibsqlClient,
  query: string,
): Promise<ClaimableAuthor[]> {
  const term = query.trim();
  if (term.length === 0) return [];
  const pattern = `%${escapeLike(term)}%`;
  const result = await client.execute({
    sql: `SELECT slug, display_name
            FROM authors
           WHERE is_claimable = 1
             AND claimed_by_user_id IS NULL
             AND (display_name LIKE ? ESCAPE '\\' OR slug LIKE ? ESCAPE '\\')
           ORDER BY display_name ASC, id ASC
           LIMIT ?`,
    args: [pattern, pattern, CLAIMABLE_AUTHORS_LIMIT],
  });
  return result.rows.map((row) => {
    const record: RowRecord = row;
    return {
      slug: readString(record, "slug"),
      displayName: readString(record, "display_name"),
    };
  });
}

/**
 * Work-first claim discovery: search public works whose credited author is
 * still unclaimed. Never enumerate suggestions before a search.
 */
export async function listClaimableWorks(
  client: LibsqlClient,
  query: string,
  offset = 0,
): Promise<ClaimableWork[]> {
  const term = query.trim();
  if (!term || term.length > 200 || !Number.isSafeInteger(offset) || offset < 0) return [];
  const pattern = `%${escapeLike(term)}%`;
  const editions = ["一", "二", "三", "四", "五", "六", "七", "八", "九", "十"];
  const alternate = pattern.replace(
    /第(10|[1-9一二三四五六七八九十])届/g,
    (_, n: string) => "第" + (editions[Number(n) - 1] ?? String(editions.indexOf(n) + 1)) + "届",
  );
  const result = await client.execute({
    sql: `SELECT w.id AS work_id, w.slug AS work_slug, w.title AS work_title,
                 w.created_at AS created_at,
                 MIN(a.slug) AS source_author_slug,
                 (SELECT e.title FROM event_submissions es
                    JOIN events e ON e.id = es.event_id
                   WHERE es.work_id = w.id AND e.taken_down_at IS NULL AND es.advancement_status <> 'withdrawn'
                   ORDER BY e.created_at DESC, e.id DESC
                   LIMIT 1) AS event_title
            FROM works w
            JOIN work_authors wa ON wa.work_id = w.id
            JOIN authors a ON a.id = wa.author_id
           WHERE a.claimed_by_user_id IS NULL
             AND a.is_claimable = 1
             AND wa.is_revealed = 1
             AND w.visibility IN ('published', 'members_only')
             AND (
               w.title LIKE ? ESCAPE '\\'
               OR a.display_name LIKE ? ESCAPE '\\'
               OR a.slug LIKE ? ESCAPE '\\'
               OR EXISTS (
                 SELECT 1 FROM event_submissions es
                   JOIN events e ON e.id = es.event_id
                  WHERE es.work_id = w.id AND e.taken_down_at IS NULL AND es.advancement_status <> 'withdrawn' AND (e.title LIKE ? ESCAPE '\\' OR e.title LIKE ? ESCAPE '\\')
               )
             )
           GROUP BY w.id
           ORDER BY w.created_at DESC, w.id DESC
           LIMIT ? OFFSET ?`,
    args: [pattern, pattern, pattern, pattern, alternate, CLAIMABLE_WORKS_LIMIT, offset],
  });
  return result.rows.map((row) => {
    const record: RowRecord = row;
    return {
      workId: readString(record, "work_id"),
      workSlug: readString(record, "work_slug"),
      workTitle: readString(record, "work_title"),
      eventTitle: readNullableString(record, "event_title"),
      sourceAuthorSlug: readString(record, "source_author_slug"),
      createdAt: readString(record, "created_at"),
    };
  });
}

/** The account's existing pen names, for the work-first claim picker. */
export async function listOwnPenNames(client: LibsqlClient, userId: string): Promise<OwnPenName[]> {
  const result = await client.execute({
    sql: `SELECT slug, display_name FROM authors
           WHERE claimed_by_user_id = ?
           ORDER BY created_at ASC, id ASC`,
    args: [userId],
  });
  return result.rows.map((row) => {
    const record: RowRecord = row;
    return {
      slug: readString(record, "slug"),
      displayName: readString(record, "display_name"),
    };
  });
}
