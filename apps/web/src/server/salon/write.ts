/**
 * P6 — 08 §4 R1 salon write paths (`NOTES` / `THREADS`).
 *
 * Every entry point follows the same shape: parse raw input locally, enforce the
 * named action limiter, resolve server-side identity (never a client-supplied
 * display name), sanitize the body, re-resolve references and quote sources,
 * then write inside one transaction. Business failures are returned as
 * structured values — never thrown — so route handlers can map them to status
 * codes without a try/catch.
 */
import {
  collectionSchema,
  isCollection,
  isPersonalCollection,
  resolveSelectionWithNotes,
  type Selection,
} from "./collections.ts";
import { randomUUID } from "node:crypto";

import { createSalonPostInputSchema, type CreateSalonPostInput } from "@powlshaw/contracts";

import { recordAdminAuditLog } from "../admin/audit.ts";
import { withWriteTransaction } from "../auth/identity.ts";
import { hasGrant } from "../auth/management.ts";
import { enforceNamedAction } from "../auth/rate-limit.ts";
import type { SessionActor } from "../auth/session.ts";
import type { LibsqlClient } from "../db/index.ts";
import { rebuildSalonPostSearchDocument } from "../search/documents.ts";
import { CLOCK_EXCLUDED_KEY, SALON_D22_RESTRICTION_FIELD } from "../works/audience-restriction.ts";
import { sanitizeCommentHtml } from "../works/comment-html.ts";
import { insertSalonReplyNotification } from "./notify.ts";
import { resolveSalonQuoteSource, salonChapterSlug } from "./quotes.ts";
import type { SalonQuoteErrorCode } from "./quotes.ts";
import {
  extractAndResolveSalonReferences,
  parseSalonReferenceIds,
  SALON_REFERENCE_MAX,
  serializeSalonReferenceIds,
} from "./references.ts";

/** `08 §4 R1` — the author may edit their own post for thirty minutes. */
export const SALON_EDIT_WINDOW_MS = 30 * 60 * 1000;

/** Reply bodies are capped at 4000 characters (the comment editor ceiling). */
export const SALON_REPLY_MAX_LENGTH = 4000;

const PARENT_REPLY_FIELDS = [
  "parentReplyId",
  "parentReplyRef",
  "parent_reply_id",
  "replyToReplyId",
  "reply_to_reply_id",
  "parentId",
  "parent_id",
] as const;

export type SalonWriteErrorCode =
  | "invalid_input"
  | "forbidden"
  | "not_found"
  | "edit_window_expired"
  | "rate_limited"
  | "author_not_owned"
  | "post_not_found"
  | SalonQuoteErrorCode;

export interface SalonWriteFailure {
  readonly ok: false;
  readonly status: 400 | 403 | 404 | 409 | 429;
  readonly code: SalonWriteErrorCode;
  readonly retryAfterSeconds: number | null;
}

export type CreateSalonPostResult =
  { readonly ok: true; readonly postId: string; readonly postRef: string } | SalonWriteFailure;

export type UpdateSalonPostResult =
  { readonly ok: true; readonly postId: string } | SalonWriteFailure;

export type DeleteSalonPostResult =
  { readonly ok: true; readonly mode: "soft" | "hard" } | SalonWriteFailure;

export type CreateSalonReplyResult =
  { readonly ok: true; readonly replyId: string } | SalonWriteFailure;

export type DeleteSalonReplyResult = { readonly ok: true } | SalonWriteFailure;

/**
 * Local reply schema: the shared contract only pins the post input shape.
 *
 * `@powlshaw/web` deliberately has no `zod` dependency of its own (only
 * `@powlshaw/contracts` does), so this mirrors `z.string().min(1).max(4000)`
 * with the same `safeParse` result contract the contract schemas expose.
 */
export interface SalonReplyInput {
  readonly contentMarkdown: string;
  readonly parentReplyId: string | null;
}

export type SalonReplyParseResult =
  { readonly success: true; readonly data: SalonReplyInput } | { readonly success: false };

export const salonReplyInputSchema: {
  safeParse(value: unknown): SalonReplyParseResult;
} = {
  safeParse(value: unknown): SalonReplyParseResult {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return { success: false };
    }
    const record = value as Record<string, unknown>;
    let parentReplyId: string | null = null;
    for (const field of PARENT_REPLY_FIELDS) {
      if (!Object.hasOwn(record, field)) continue;
      const rawParent = record[field];
      if (rawParent === undefined || rawParent === null) continue;
      if (typeof rawParent !== "string") return { success: false };
      const trimmed = rawParent.trim();
      if (trimmed.length === 0 || trimmed.length > 128) return { success: false };
      parentReplyId = trimmed;
      break;
    }
    const content = record["contentMarkdown"];
    if (typeof content !== "string") return { success: false };
    if (content.length < 1 || content.length > SALON_REPLY_MAX_LENGTH) return { success: false };
    return { success: true, data: { contentMarkdown: content, parentReplyId } };
  },
};

function fail(
  status: 400 | 403 | 404 | 409 | 429,
  code: SalonWriteErrorCode,
  retryAfterSeconds: number | null = null,
): SalonWriteFailure {
  return { ok: false, status, code, retryAfterSeconds };
}

type Row = Record<string, unknown>;
type SalonReader = Pick<LibsqlClient, "execute">;

/**
 * The producer only needs `execute`; libSQL's transaction signature uses
 * mutable `args` while `SearchDocumentWriter` declares them readonly, so the
 * structural cast keeps the single writer type without weakening the call site.
 */
function searchWriter(writer: SalonReader): Parameters<typeof rebuildSalonPostSearchDocument>[0] {
  return writer as unknown as Parameters<typeof rebuildSalonPostSearchDocument>[0];
}

async function loadActorPublicNickname(
  tx: Pick<LibsqlClient, "execute">,
  userId: string,
): Promise<string> {
  const res = await tx.execute({
    sql: "SELECT profile_nickname FROM users WHERE id = ? LIMIT 1",
    args: [userId],
  });
  const raw = res.rows[0]?.["profile_nickname"];
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  return trimmed.length > 0 ? trimmed : "成员";
}

function str(value: unknown): string {
  return typeof value === "string" ? value : String(value ?? "");
}

function num(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function sourceSnapshot(raw: unknown): Row | null {
  if (typeof raw !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Row)
      : null;
  } catch {
    return null;
  }
}

/** A stored excerpt is not permission to quote the original again. */
function quoteSourceFromSnapshot(
  snapshot: Row | null,
): NonNullable<CreateSalonPostInput["quoteSource"]> | null {
  if (snapshot === null) return null;
  const { targetType, quoteText, chapterIndex } = snapshot;
  const slug = targetType === "book_chapter" ? snapshot["bookSlug"] : snapshot["slug"];
  if (typeof slug !== "string" || slug.length === 0) return null;
  if (typeof quoteText !== "string" || quoteText.length === 0) return null;
  if (targetType === "work") return { targetType, slug, quoteText };
  if (
    (targetType === "work_chapter" || targetType === "book_chapter") &&
    typeof chapterIndex === "number" &&
    Number.isInteger(chapterIndex) &&
    chapterIndex >= 1
  ) {
    return { targetType, slug, chapterIndex, quoteText };
  }
  return null;
}

/** Candidate IDs are resolved before the write lock; recheck their audience inside it. */
async function referencesStillVisible(
  client: SalonReader,
  idsJson: string,
  count: number,
  publicPost: boolean,
): Promise<boolean> {
  if (count === 0) return true;
  const result = await client.execute({
    sql: `SELECT COUNT(*) AS n FROM works
           WHERE id IN (SELECT value FROM json_each(?))
             AND (visibility = 'published' OR (? = 0 AND visibility = 'members_only'))`,
    args: [idsJson, publicPost ? 1 : 0],
  });
  return num(result.rows[0]?.["n"]) === count;
}

type AuthorLookup = { readonly slug: string } | { readonly id: string };

async function requireReferencedOwnedAuthor(
  client: SalonReader,
  actorId: string,
  lookup: AuthorLookup,
  workIds: readonly string[],
): Promise<{ ok: true; authorId: string; displayName: string } | SalonWriteFailure> {
  const unique = [...new Set(workIds)];
  if (unique.length === 0) return fail(403, "author_not_owned");
  const credited = await client.execute({
    sql: `SELECT a.id, a.display_name
            FROM authors a JOIN work_authors credit ON credit.author_id = a.id
           WHERE a.claimed_by_user_id = ? AND (a.slug = ? OR a.id = ?)
             AND credit.work_id IN (${unique.map(() => "?").join(", ")})
           LIMIT 1`,
    args: [
      actorId,
      "slug" in lookup ? lookup.slug : null,
      "id" in lookup ? lookup.id : null,
      ...unique,
    ],
  });
  const author = credited.rows[0];
  if (!author) return fail(403, "author_not_owned");
  return { ok: true, authorId: str(author["id"]), displayName: str(author["display_name"]) };
}

function titleOrNull(title: string | null | undefined): string | null {
  return typeof title === "string" && title.length > 0 ? title : null;
}

export interface CreateSalonPostParams {
  readonly selection?: Selection;
  readonly actor: SessionActor;
  readonly rawInput: unknown;
  readonly now?: Date;
}

export async function createSalonPost(
  client: LibsqlClient,
  params: CreateSalonPostParams,
): Promise<CreateSalonPostResult> {
  const isCollectionInput = params.selection !== undefined;
  const rawObj =
    typeof params.rawInput === "object" &&
    params.rawInput !== null &&
    !Array.isArray(params.rawInput)
      ? (params.rawInput as Record<string, unknown>)
      : null;
  const emptyCollectionIntro =
    isCollectionInput &&
    rawObj !== null &&
    typeof rawObj["bodyMarkdown"] === "string" &&
    rawObj["bodyMarkdown"].trim().length === 0;
  const parsed = createSalonPostInputSchema.safeParse(
    emptyCollectionIntro ? { ...rawObj, bodyMarkdown: "合集" } : params.rawInput,
  );
  if (!parsed.success) return fail(400, "invalid_input");
  const input = emptyCollectionIntro ? { ...parsed.data, bodyMarkdown: "" } : parsed.data;
  const now = params.now ?? new Date();

  const limited = await enforceNamedAction(client, "salon_post", params.actor.id, now);
  if (!limited.allowed) return fail(429, "rate_limited", limited.retryAfterSeconds);

  if (input.visibility === "members_only" && params.actor.status !== "active") {
    return fail(403, "forbidden");
  }

  const body = emptyCollectionIntro ? { html: "" } : sanitizeCommentHtml(input.bodyMarkdown);
  if (!emptyCollectionIntro && body.html.trim().length === 0) return fail(400, "invalid_input");

  const id = randomUUID();
  const createdAt = now.toISOString();
  const prefixTag = params.selection?.kind ?? input.prefixTag ?? null;
  const proposalStatus = prefixTag === "提案" ? "open" : null;
  const publicPost = input.visibility === "public";
  const selection =
    params.selection === undefined ? null : collectionSchema.safeParse(params.selection);
  if (
    selection &&
    (!selection.success ||
      input.channel !== "threads" ||
      input.authorSlug !== null ||
      input.quoteSource)
  )
    return fail(400, "invalid_input");
  const references = selection
    ? []
    : await extractAndResolveSalonReferences(client, input.bodyMarkdown, {
        allowMembersOnly: !publicPost,
      });

  // Serialize source and identity checks with D22, not just the final INSERT.
  return withWriteTransaction<CreateSalonPostResult>(client, async (tx) => {
    const resolvedSelection = selection
      ? await resolveSelectionWithNotes(tx, params.actor.id, selection.data, publicPost)
      : null;
    const referenceIds = selection
      ? (resolvedSelection?.referenceIdsJson ?? null)
      : serializeSalonReferenceIds(references);
    const collectionNotesJson = resolvedSelection?.collectionNotesJson ?? "{}";
    if (
      !referenceIds ||
      !(await referencesStillVisible(
        tx,
        referenceIds,
        selection?.data.slugs.length ?? references.length,
        publicPost,
      ))
    ) {
      return fail(403, "forbidden");
    }

    let sourceWorkId: string | null = null;
    let sourceRefJson: string | null = null;
    if (input.quoteSource) {
      const quote = await resolveSalonQuoteSource(
        tx,
        params.actor,
        input.quoteSource,
        input.visibility,
      );
      if (!quote.ok) return fail(quote.status, quote.code);
      sourceWorkId = quote.value.sourceWorkId;
      sourceRefJson = quote.value.sourceRefJson;
    }

    let authorId: string | null = null;
    let displayName = await loadActorPublicNickname(tx, params.actor.id);
    if (input.authorSlug !== null) {
      const owned = await requireReferencedOwnedAuthor(
        tx,
        params.actor.id,
        { slug: input.authorSlug },
        [
          ...references.map((reference) => reference.workId),
          ...(sourceWorkId === null ? [] : [sourceWorkId]),
        ],
      );
      if (!owned.ok) return owned;
      authorId = owned.authorId;
      displayName = owned.displayName;
    }
    await tx.execute({
      sql: `INSERT INTO salon_posts (
              id, user_id, author_id, display_name, prefix_tag, channel,
              referenced_work_ids_json, collection_notes_json, proposal_status, title, body_markdown, body_html,
              source_work_id, source_ref_json, visibility, is_pinned, is_collapsed,
              collapsed_reason, replies_count, deleted_at, updated_at, last_activity_at, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, NULL, 0, NULL, NULL, ?, ?)`,
      args: [
        id,
        params.actor.id,
        authorId,
        displayName,
        prefixTag,
        input.channel,
        referenceIds,
        collectionNotesJson,
        proposalStatus,
        titleOrNull(input.title),
        input.bodyMarkdown,
        body.html,
        sourceWorkId,
        sourceRefJson,
        input.visibility,
        createdAt,
        createdAt,
      ],
    });
    // `01 §5.5` — the search projection is part of the same commit as the post
    // row; a rollback must not leave a document for a post that never existed.
    await rebuildSalonPostSearchDocument(searchWriter(tx), id, createdAt);
    return { ok: true, postId: id, postRef: id };
  });
}

export interface UpdateSalonPostParams {
  readonly selection?: Selection;
  readonly actor: SessionActor;
  readonly postId: string;
  readonly rawInput: unknown;
  readonly now?: Date;
}

async function loadEditablePost(
  client: SalonReader,
  postId: string,
  actorId: string,
  now: Date,
): Promise<{ ok: true; row: Row } | SalonWriteFailure> {
  const found = await client.execute({
    sql: "SELECT * FROM salon_posts WHERE id = ? LIMIT 1",
    args: [postId],
  });
  const row = found.rows[0];
  if (!row) return fail(404, "post_not_found");
  if (row["user_id"] !== actorId) return fail(403, "forbidden");
  if (row["deleted_at"] !== null) return fail(404, "post_not_found");

  const createdAtMs = Date.parse(str(row["created_at"]));
  if (
    !isCollection(row["prefix_tag"]) &&
    (!Number.isFinite(createdAtMs) || now.getTime() - createdAtMs > SALON_EDIT_WINDOW_MS)
  ) {
    return fail(403, "edit_window_expired");
  }
  return { ok: true, row };
}

/** Recognize older D22 posts that predate the per-post restriction marker. */
async function hasLegacyD22Citation(client: SalonReader, row: Row): Promise<boolean> {
  const workIds = parseSalonReferenceIds(
    str(row["referenced_work_ids_json"]),
    isCollection(row["prefix_tag"]),
  );
  if (typeof row["source_work_id"] === "string") workIds.push(row["source_work_id"]);
  if (workIds.length === 0) return false;
  const result = await client.execute({
    sql: `SELECT 1
            FROM site_settings setting
            CROSS JOIN json_each(CASE WHEN json_valid(setting.value_json)
                                     THEN setting.value_json ELSE '[]' END) excluded
           WHERE setting.key = ?
             AND excluded.value IN (SELECT value FROM json_each(?))
           LIMIT 1`,
    args: [CLOCK_EXCLUDED_KEY, JSON.stringify(workIds)],
  });
  return result.rows.length > 0;
}

export async function updateSalonPost(
  client: LibsqlClient,
  params: UpdateSalonPostParams,
): Promise<UpdateSalonPostResult> {
  const isCollectionInput = params.selection !== undefined;
  const rawObj =
    typeof params.rawInput === "object" &&
    params.rawInput !== null &&
    !Array.isArray(params.rawInput)
      ? (params.rawInput as Record<string, unknown>)
      : null;
  const emptyCollectionIntro =
    isCollectionInput &&
    rawObj !== null &&
    typeof rawObj["bodyMarkdown"] === "string" &&
    rawObj["bodyMarkdown"].trim().length === 0;
  const parsed = createSalonPostInputSchema.safeParse(
    emptyCollectionIntro ? { ...rawObj, bodyMarkdown: "合集" } : params.rawInput,
  );
  if (!parsed.success) return fail(400, "invalid_input");
  const input = emptyCollectionIntro ? { ...parsed.data, bodyMarkdown: "" } : parsed.data;
  const { actor, postId } = params;
  const now = params.now ?? new Date();

  const preflight = await loadEditablePost(client, postId, actor.id, now);
  if (!preflight.ok) return preflight;
  const limited = await enforceNamedAction(client, "salon_post_update", actor.id, now);
  if (!limited.allowed) return fail(429, "rate_limited", limited.retryAfterSeconds);

  const body = emptyCollectionIntro ? { html: "" } : sanitizeCommentHtml(input.bodyMarkdown);
  if (!emptyCollectionIntro && body.html.trim().length === 0) return fail(400, "invalid_input");

  const publicPost = input.visibility === "public";
  const selection =
    params.selection === undefined ? null : collectionSchema.safeParse(params.selection);
  if (
    selection &&
    (!selection.success ||
      input.channel !== "threads" ||
      input.authorSlug !== null ||
      input.quoteSource)
  )
    return fail(400, "invalid_input");
  const references = selection
    ? []
    : await extractAndResolveSalonReferences(client, input.bodyMarkdown, {
        allowMembersOnly: !publicPost,
      });

  return withWriteTransaction<UpdateSalonPostResult>(client, async (tx) => {
    // A delete or audience change can commit while we are acquiring the write transaction.
    const editable = await loadEditablePost(tx, postId, actor.id, now);
    if (!editable.ok) return editable;
    const { row } = editable;
    if (
      isCollection(row["prefix_tag"]) !== !!selection ||
      (selection &&
        isPersonalCollection(row["prefix_tag"]) !== isPersonalCollection(selection.data.kind))
    )
      return fail(400, "invalid_input");
    if (row["channel"] !== input.channel) return fail(400, "invalid_input");
    if (input.visibility === "members_only" && actor.status !== "active") {
      return fail(403, "forbidden");
    }

    let sourceWorkId = typeof row["source_work_id"] === "string" ? row["source_work_id"] : null;
    let sourceRefJson = typeof row["source_ref_json"] === "string" ? row["source_ref_json"] : null;
    const snapshot = sourceSnapshot(sourceRefJson);
    if (publicPost && snapshot?.["targetType"] === "book_chapter") {
      return fail(403, "reading_book_public_quote_blocked");
    }
    const marked = snapshot !== null && snapshot[SALON_D22_RESTRICTION_FIELD] === true;
    const d22Restricted =
      marked || (row["visibility"] === "members_only" && (await hasLegacyD22Citation(tx, row)));
    if (publicPost && d22Restricted) return fail(403, "forbidden");
    const resolvedSelection = selection
      ? await resolveSelectionWithNotes(tx, params.actor.id, selection.data, publicPost)
      : null;
    let referenceIds = selection
      ? (resolvedSelection?.referenceIdsJson ?? null)
      : serializeSalonReferenceIds(references);
    const collectionNotesJson = resolvedSelection?.collectionNotesJson ?? "{}";
    if (
      !referenceIds ||
      !(await referencesStillVisible(
        tx,
        referenceIds,
        selection?.data.slugs.length ?? references.length,
        publicPost,
      ))
    ) {
      return fail(403, "forbidden");
    }

    // A citation-only D22 lock is metadata, not a quote to revalidate.
    if (sourceWorkId === null && marked && Object.keys(snapshot).length === 1) {
      sourceRefJson = null;
    }
    let quoteInput = input.quoteSource;
    if (quoteInput === undefined && (sourceRefJson !== null || sourceWorkId !== null)) {
      quoteInput = quoteSourceFromSnapshot(snapshot);
      if (quoteInput === null) return fail(404, "quote_source_not_found");
    }
    if (quoteInput === null) {
      sourceWorkId = null;
      sourceRefJson = null;
    } else if (quoteInput !== undefined) {
      const original = quoteSourceFromSnapshot(snapshot);
      const retained =
        original &&
        original.targetType === quoteInput.targetType &&
        original.slug === quoteInput.slug &&
        original.quoteText === quoteInput.quoteText &&
        (original.targetType === "work" || original.chapterIndex === quoteInput.chapterIndex);
      const stableSlug =
        retained && quoteInput.targetType === "work_chapter"
          ? salonChapterSlug(sourceRefJson, sourceWorkId)
          : undefined;
      if (stableSlug === false || stableSlug === null) return fail(404, "chapter_not_found");
      const quote = await resolveSalonQuoteSource(
        tx,
        actor,
        quoteInput,
        input.visibility,
        stableSlug,
        retained && typeof snapshot?.["chapterId"] === "string" ? snapshot["chapterId"] : undefined,
      );
      if (!quote.ok) return fail(quote.status, quote.code);
      if (retained) {
        if (sourceWorkId !== quote.value.sourceWorkId) return fail(404, "quote_source_not_found");
        if (quoteInput.targetType === "book_chapter") {
          const live = sourceSnapshot(quote.value.sourceRefJson);
          if (snapshot?.["bookId"] != null && snapshot["bookId"] !== live?.["bookId"])
            return fail(404, "chapter_not_found");
        }
        // Preserve the frozen coordinates and the mobile source micro-card.
        if (!selection && sourceWorkId && snapshot?.["contentRevision"] != null) {
          const ids = new Set([sourceWorkId, ...references.map((ref) => ref.workId)]);
          referenceIds = JSON.stringify([...ids].slice(0, SALON_REFERENCE_MAX));
        }
      } else {
        sourceWorkId = quote.value.sourceWorkId;
        sourceRefJson = quote.value.sourceRefJson;
      }
    }

    // Retaining an excerpt keeps its frozen byline, subject to the public credit gate.
    const keepByline =
      input.authorSlug === null && input.quoteSource === undefined && sourceRefJson !== null;
    let authorId = keepByline && typeof row["author_id"] === "string" ? row["author_id"] : null;
    let displayName =
      (keepByline ? str(row["display_name"]).trim() : "") ||
      (await loadActorPublicNickname(tx, actor.id));
    let lookup: AuthorLookup | null = null;
    if (input.authorSlug !== null) lookup = { slug: input.authorSlug };
    else if (publicPost && authorId !== null) lookup = { id: authorId };
    if (lookup !== null) {
      const owned = await requireReferencedOwnedAuthor(tx, actor.id, lookup, [
        ...references.map((reference) => reference.workId),
        ...(sourceWorkId === null ? [] : [sourceWorkId]),
      ]);
      if (!owned.ok) return owned;
      authorId = owned.authorId;
      if (!keepByline) displayName = owned.displayName;
    }
    if (d22Restricted) {
      sourceRefJson = JSON.stringify({
        ...sourceSnapshot(sourceRefJson),
        [SALON_D22_RESTRICTION_FIELD]: true,
      });
    }

    const prefixTag = params.selection?.kind ?? input.prefixTag ?? null;
    await tx.execute({
      sql: `UPDATE salon_posts
               SET author_id = ?, display_name = ?, prefix_tag = ?, proposal_status = ?,
                   title = ?, body_markdown = ?, body_html = ?, referenced_work_ids_json = ?,
                   collection_notes_json = ?,
                   source_work_id = ?, source_ref_json = ?, visibility = ?, updated_at = ?
             WHERE id = ?`,
      args: [
        authorId,
        displayName,
        prefixTag,
        prefixTag === "提案" ? str(row["proposal_status"]) || "open" : null,
        titleOrNull(input.title),
        input.bodyMarkdown,
        body.html,
        referenceIds,
        collectionNotesJson,
        sourceWorkId,
        sourceRefJson,
        input.visibility,
        now.toISOString(),
        postId,
      ],
    });
    await rebuildSalonPostSearchDocument(searchWriter(tx), postId, now.toISOString());
    return { ok: true, postId };
  });
}

export interface DeleteSalonPostParams {
  readonly actor: SessionActor;
  readonly postId: string;
  readonly now?: Date;
}

export async function deleteSalonPost(
  client: LibsqlClient,
  params: DeleteSalonPostParams,
): Promise<DeleteSalonPostResult> {
  const now = params.now ?? new Date();
  const found = await client.execute({
    sql: "SELECT * FROM salon_posts WHERE id = ? LIMIT 1",
    args: [params.postId],
  });
  const row = found.rows[0] as Row | undefined;
  if (!row) return fail(404, "post_not_found");

  const isOwner = str(row["user_id"]) === params.actor.id;
  const isAdmin = params.actor.role === "admin";
  if (!isOwner && !isAdmin) return fail(403, "forbidden");

  if (row["deleted_at"] !== null) {
    // Idempotent convergence for rows soft-deleted before this producer existed.
    await withWriteTransaction(client, async (tx) => {
      await rebuildSalonPostSearchDocument(searchWriter(tx), params.postId, now.toISOString());
    });
    return { ok: true, mode: "soft" };
  }

  const limited = await enforceNamedAction(client, "salon_delete", params.actor.id, now);
  if (!limited.allowed) return fail(429, "rate_limited", limited.retryAfterSeconds);

  const replies = await client.execute({
    sql: "SELECT COUNT(*) AS n FROM salon_replies WHERE post_id = ?",
    args: [params.postId],
  });
  const actualReplies = num(replies.rows[0]?.["n"]);
  const counter = num(row["replies_count"]);

  if (actualReplies > 0 || counter > 0) {
    await withWriteTransaction(client, async (tx) => {
      await softDeletePost(tx, params.postId, now);
      await rebuildSalonPostSearchDocument(searchWriter(tx), params.postId, now.toISOString());
    });
    return { ok: true, mode: "soft" };
  }

  // Hard delete only when no reply survived; re-check inside the transaction so a
  // concurrent reply cannot be orphaned by a stale count.
  const mode = await withWriteTransaction(client, async (tx) => {
    const again = await tx.execute({
      sql: "SELECT COUNT(*) AS n FROM salon_replies WHERE post_id = ?",
      args: [params.postId],
    });
    if (num(again.rows[0]?.["n"]) > 0) {
      await softDeletePost(tx, params.postId, now);
      await rebuildSalonPostSearchDocument(searchWriter(tx), params.postId, now.toISOString());
      return "soft" as const;
    }
    await tx.execute({ sql: "DELETE FROM salon_posts WHERE id = ?", args: [params.postId] });
    // F3: a hard delete must not leave inbox rows pointing at a vanished post.
    // Soft delete keeps the placeholder, so it keeps the notifications too.
    await tx.execute({
      sql: "DELETE FROM notifications WHERE target_type = 'salon_post' AND target_id = ?",
      args: [params.postId],
    });
    await rebuildSalonPostSearchDocument(searchWriter(tx), params.postId, now.toISOString());
    return "hard" as const;
  });

  return { ok: true, mode };
}

async function softDeletePost(
  client: Pick<LibsqlClient, "execute">,
  postId: string,
  now: Date,
): Promise<void> {
  await client.execute({
    sql: `UPDATE salon_posts
             SET deleted_at = ?, is_collapsed = 1, is_pinned = 0, collapsed_reason = 'deleted',
                 title = NULL, body_markdown = '', body_html = '',
                 source_work_id = NULL, source_ref_json = NULL,
                 referenced_work_ids_json = '[]', collection_notes_json = '{}'
           WHERE id = ? AND deleted_at IS NULL`,
    args: [now.toISOString(), postId],
  });
}

export interface CreateSalonReplyParams {
  readonly actor: SessionActor;
  readonly postId: string;
  readonly rawInput: unknown;
  readonly now?: Date;
}

export async function createSalonReply(
  client: LibsqlClient,
  params: CreateSalonReplyParams,
): Promise<CreateSalonReplyResult> {
  const parsed = salonReplyInputSchema.safeParse(params.rawInput);
  if (!parsed.success) return fail(400, "invalid_input");
  const input = parsed.data;
  const now = params.now ?? new Date();

  const found = await client.execute({
    sql: "SELECT id, user_id, visibility, deleted_at FROM salon_posts WHERE id = ? LIMIT 1",
    args: [params.postId],
  });
  const post = found.rows[0] as Row | undefined;
  if (!post || post["deleted_at"] !== null) return fail(404, "post_not_found");
  if (str(post["visibility"]) === "members_only" && params.actor.status !== "active") {
    return fail(403, "forbidden");
  }

  const limited = await enforceNamedAction(client, "salon_reply", params.actor.id, now);
  if (!limited.allowed) return fail(429, "rate_limited", limited.retryAfterSeconds);

  const body = sanitizeCommentHtml(input.contentMarkdown);
  if (body.html.trim().length === 0) return fail(400, "invalid_input");

  const id = randomUUID();
  const createdAt = now.toISOString();

  const created = await withWriteTransaction<CreateSalonReplyResult>(client, async (tx) => {
    const live = await tx.execute({
      sql: "SELECT id, visibility, deleted_at FROM salon_posts WHERE id = ? LIMIT 1",
      args: [params.postId],
    });
    const livePost = live.rows[0] as Row | undefined;
    if (!livePost || livePost["deleted_at"] !== null) return fail(404, "post_not_found");
    if (str(livePost["visibility"]) === "members_only" && params.actor.status !== "active") {
      return fail(403, "forbidden");
    }

    if (input.parentReplyId !== null) {
      const parentCheck = await tx.execute({
        sql: "SELECT id FROM salon_replies WHERE id = ? AND post_id = ? LIMIT 1",
        args: [input.parentReplyId, params.postId],
      });
      if (parentCheck.rows.length === 0) return fail(400, "invalid_input");
    }

    const replyDisplayName = await loadActorPublicNickname(tx, params.actor.id);
    await tx.execute({
      sql: `INSERT INTO salon_replies
              (id, post_id, parent_reply_id, user_id, author_id, display_name, content_html, created_at)
            VALUES (?, ?, ?, ?, NULL, ?, ?, ?)`,
      args: [
        id,
        params.postId,
        input.parentReplyId,
        params.actor.id,
        replyDisplayName,
        body.html,
        createdAt,
      ],
    });
    await tx.execute({
      sql: `UPDATE salon_posts
               SET replies_count = replies_count + 1, last_activity_at = ?
             WHERE id = ?`,
      args: [createdAt, params.postId],
    });
    await insertSalonReplyNotification(tx as unknown as LibsqlClient, {
      postId: params.postId,
      parentReplyId: input.parentReplyId,
      replyUserId: params.actor.id,
      replyDisplayName,
      replyHtml: body.html,
      now,
    });
    return { ok: true, replyId: id };
  });

  return created;
}

export interface DeleteSalonReplyParams {
  readonly actor: SessionActor;
  readonly postId: string;
  readonly replyId: string;
  readonly now?: Date;
}

export async function deleteSalonReply(
  client: LibsqlClient,
  params: DeleteSalonReplyParams,
): Promise<DeleteSalonReplyResult> {
  const now = params.now ?? new Date();

  const postResult = await client.execute({
    sql: "SELECT id, user_id FROM salon_posts WHERE id = ? LIMIT 1",
    args: [params.postId],
  });
  const post = postResult.rows[0] as Row | undefined;
  if (!post) return fail(404, "post_not_found");

  const replyResult = await client.execute({
    sql: `SELECT id, user_id, display_name, created_at, parent_reply_id
            FROM salon_replies WHERE id = ? AND post_id = ? LIMIT 1`,
    args: [params.replyId, params.postId],
  });
  const reply = replyResult.rows[0] as Row | undefined;
  if (!reply) return fail(404, "post_not_found");

  const isOwner = str(reply["user_id"]) === params.actor.id;
  const isAdmin = params.actor.role === "admin";
  if (!isOwner && !isAdmin) return fail(403, "forbidden");

  const limited = await enforceNamedAction(client, "salon_delete", params.actor.id, now);
  if (!limited.allowed) return fail(429, "rate_limited", limited.retryAfterSeconds);

  const deleted = await withWriteTransaction<boolean>(client, async (tx) => {
    const del = await tx.execute({
      sql: "DELETE FROM salon_replies WHERE id = ? AND post_id = ?",
      args: [params.replyId, params.postId],
    });
    if ((del.rowsAffected ?? 0) !== 1) return false;
    await tx.execute({
      sql: `UPDATE salon_posts
               SET replies_count = MAX(COALESCE(replies_count, 0) - 1, 0),
                   last_activity_at = MAX(
                     created_at,
                     COALESCE(
                       (SELECT MAX(created_at) FROM salon_replies WHERE post_id = ?),
                       created_at
                     )
                   )
             WHERE id = ?`,
      args: [params.postId, params.postId],
    });

    // F2: the notification is written with the reply's own `now`, so the exact
    // (recipient, actor_display, created_at) key identifies it. Delete only when
    // the key resolves to a single row; an ambiguous or empty key is left alone.
    const recipientIds = new Set<string>();
    const postOwnerId = str(post["user_id"]);
    if (postOwnerId.length > 0) recipientIds.add(postOwnerId);
    const parentReplyId = reply["parent_reply_id"];
    if (typeof parentReplyId === "string" && parentReplyId.length > 0) {
      const parentRow = await tx.execute({
        sql: "SELECT user_id FROM salon_replies WHERE id = ? AND post_id = ? LIMIT 1",
        args: [parentReplyId, params.postId],
      });
      const parentOwnerId = str(parentRow.rows[0]?.["user_id"]);
      if (parentOwnerId.length > 0) recipientIds.add(parentOwnerId);
    }
    const actorDisplay = str(reply["display_name"]);
    const repliedAt = str(reply["created_at"]);
    if (actorDisplay.length > 0 && repliedAt.length > 0) {
      for (const recipientUserId of recipientIds) {
        const matches = await tx.execute({
          sql: `SELECT id FROM notifications
                 WHERE type = 'salon_replied' AND target_type = 'salon_post'
                   AND target_id = ? AND recipient_user_id = ?
                   AND actor_display = ? AND created_at = ?
                 LIMIT 2`,
          args: [params.postId, recipientUserId, actorDisplay, repliedAt],
        });
        if (matches.rows.length === 1) {
          await tx.execute({
            sql: "DELETE FROM notifications WHERE id = ?",
            args: [str(matches.rows[0]?.["id"])],
          });
        }
      }
    }
    return true;
  });

  if (!deleted) return fail(404, "post_not_found");
  return { ok: true };
}

export type ToggleSalonPostPinResult =
  | {
      readonly ok: true;
      readonly postId: string;
      readonly channel: "notes" | "threads";
      readonly prefixTag: string | null;
      readonly isPinned: boolean;
    }
  | SalonWriteFailure;

export type ToggleFolioWorkPinResult =
  | {
      readonly ok: true;
      readonly workSlug: string;
      readonly isPinned: boolean;
    }
  | SalonWriteFailure;

export async function canPinSalonContent(
  client: SalonReader,
  actor: SessionActor | null,
): Promise<boolean> {
  if (!actor) return false;
  if (actor.role === "admin") return true;
  return hasGrant(client as LibsqlClient, actor.id, "moderation");
}

export async function toggleSalonPostPin(
  client: LibsqlClient,
  params: {
    readonly actor: SessionActor;
    readonly postId: string;
    readonly pinned: boolean;
    readonly now?: Date;
  },
): Promise<ToggleSalonPostPinResult> {
  const now = params.now ?? new Date();
  const postId = params.postId.trim();
  if (!postId) return fail(400, "invalid_input");

  return withWriteTransaction<ToggleSalonPostPinResult>(client, async (tx) => {
    if (!(await canPinSalonContent(tx, params.actor))) {
      return fail(403, "forbidden");
    }
    const found = await tx.execute({
      sql: "SELECT id, channel, prefix_tag, deleted_at FROM salon_posts WHERE id = ? LIMIT 1",
      args: [postId],
    });
    const row = found.rows[0] as Row | undefined;
    if (!row || row["deleted_at"] !== null) return fail(404, "post_not_found");

    const channel = str(row["channel"]) === "notes" ? "notes" : "threads";
    const prefixTag = typeof row["prefix_tag"] === "string" ? row["prefix_tag"] : null;
    await tx.execute({
      sql: "UPDATE salon_posts SET is_pinned = ? WHERE id = ?",
      args: [params.pinned ? 1 : 0, postId],
    });
    await recordAdminAuditLog(tx, {
      actorUserId: params.actor.id,
      action: params.pinned ? "salon_post_pin" : "salon_post_unpin",
      targetType: "salon_post",
      targetId: postId,
      metadata: { channel, prefixTag, pinned: params.pinned },
      createdAt: now.toISOString(),
    });
    return { ok: true, postId, channel, prefixTag, isPinned: params.pinned };
  });
}

export async function toggleFolioWorkPin(
  client: LibsqlClient,
  params: {
    readonly actor: SessionActor;
    readonly workSlug: string;
    readonly pinned: boolean;
    readonly now?: Date;
  },
): Promise<ToggleFolioWorkPinResult> {
  const now = params.now ?? new Date();
  const workSlug = params.workSlug.trim();
  if (!workSlug) return fail(400, "invalid_input");

  return withWriteTransaction<ToggleFolioWorkPinResult>(client, async (tx) => {
    if (!(await canPinSalonContent(tx, params.actor))) {
      return fail(403, "forbidden");
    }
    const found = await tx.execute({
      sql: `SELECT id, slug, folio_listed, visibility
              FROM works
             WHERE slug = ?
             LIMIT 1`,
      args: [workSlug],
    });
    const row = found.rows[0] as Row | undefined;
    const vis = str(row?.["visibility"]);
    if (!row || num(row["folio_listed"]) !== 1 || (vis !== "published" && vis !== "members_only")) {
      return fail(404, "not_found");
    }
    const workId = str(row["id"]);
    await tx.execute({
      sql: "UPDATE works SET folio_pinned = ? WHERE id = ?",
      args: [params.pinned ? 1 : 0, workId],
    });
    await recordAdminAuditLog(tx, {
      actorUserId: params.actor.id,
      action: params.pinned ? "folio_work_pin" : "folio_work_unpin",
      targetType: "work",
      targetId: workId,
      metadata: { workSlug, pinned: params.pinned },
      createdAt: now.toISOString(),
    });
    return { ok: true, workSlug, isPinned: params.pinned };
  });
}
