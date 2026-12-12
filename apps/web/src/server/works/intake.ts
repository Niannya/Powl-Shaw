/**
 * D81. A row is an independent, retryable transaction. Only unclaimed
 * non-empty pens may be shared within the same operator's batch.
 */
import { createHash, randomUUID } from "node:crypto";
import { ALL_WORK_LAYOUTS, type WorkLayout, type CacheTag } from "@powlshaw/contracts";
import type { LibsqlClient } from "../db/index.ts";
import { sanitizeWorkDocument, countWorkskinWords } from "../../lib/server/workskin-sandbox.ts";
import { withWriteTransaction } from "../auth/identity.ts";
import { parseClaimProofMeta } from "../auth/claims.ts";
import { canPlanEvents } from "../auth/management.ts";
import { eventAllowsIntake, eventAllowsReview } from "../events/lifecycle.ts";
import { PendingTagsCapacityError, PendingTagsRegistrationError } from "../cache/pending-tags.ts";
import { isUniqueViolation, readNumber, readString, type Executor } from "./drafts.ts";
import { deriveWorkSlug, isReservedWorkSlug } from "./ids.ts";
import { buildWorkWriteTags, queueWorkWriteTagsInTransaction } from "./write-cache.ts";

export const MAIL_INTAKE_MAX_ROWS = 20;
export const MAIL_INTAKE_MAX_TITLE_CHARS = 200;
export const MAIL_INTAKE_MAX_BYLINE_CHARS = 24;
export const MAIL_INTAKE_MAX_TEXT_CHARS = 100_000;
export const MAIL_INTAKE_MAX_BATCH_CHARS = 2_000_000;
export const MAIL_INTAKE_MAX_KEY_CHARS = 128;
export const MAIL_INTAKE_MAX_TRACK_SLUG_CHARS = 80;

export const MAIL_INTAKE_UNSIGNED_DISPLAY = "佚名";

export type MailIntakeRowFailureCode =
  | "invalid_input"
  | "duplicate_key_in_batch"
  | "track_required"
  | "track_not_found"
  | "intake_closed"
  | "idempotency_conflict"
  | "title_required"
  | "content_required"
  | "content_too_large"
  | "batch_too_large"
  | "content_rejected"
  | "busy";

export interface MailIntakePreparedRow {
  readonly index: number;
  readonly idempotencyKey: string;
  readonly title: string;
  readonly byline: string;
  readonly contentText: string;
  readonly html: boolean;
  readonly layoutPreset: WorkLayout;
  readonly contentHash: string;
  readonly trackSlug: string | null;
}

export type MailIntakeRowResult =
  | {
      readonly index: number;
      readonly idempotencyKey: string;
      readonly status: "created";
      readonly workId: string;
      readonly workSlug: string;
      readonly title: string;
      readonly byline: string;
      readonly trackSlug: string;
      readonly submissionId: string;
    }
  | {
      readonly index: number;
      readonly idempotencyKey: string;
      readonly status: "duplicate";
      readonly workId: string;
      readonly workSlug: string;
      readonly title: string;
      readonly byline: string;
    }
  | {
      readonly index: number;
      readonly idempotencyKey: string;
      readonly status: "failed";
      readonly code: MailIntakeRowFailureCode;
      readonly message: string;
    };

export interface MailIntakeBatchResult {
  readonly event: {
    readonly id: string;
    readonly slug: string;
    readonly title: string;
    readonly intakeOpen: boolean;
  };
  readonly rows: readonly MailIntakeRowResult[];
  readonly createdCount: number;
  readonly duplicateCount: number;
  readonly failedCount: number;
  readonly cacheTags: readonly CacheTag[];
}

export type MailIntakeBatchOutcome =
  | { readonly ok: true; readonly result: MailIntakeBatchResult }
  | {
      readonly ok: false;
      readonly code:
        "forbidden" | "invalid_input" | "batch_too_large" | "event_not_found" | "intake_closed";
      readonly message: string;
    };

interface EventIntakeRow {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly status: string;
  readonly intake_open: number | null;
  readonly taken_down_at: string | null;
}

const EVENT_SELECT = `SELECT id, slug, title, status, intake_open, taken_down_at
  FROM events WHERE slug = ? LIMIT 1`;

export async function loadIntakeEvent(
  client: Executor,
  eventSlug: string,
): Promise<EventIntakeRow | null> {
  const result = await client.execute({ sql: EVENT_SELECT, args: [eventSlug] });
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: readString(row["id"]),
    slug: readString(row["slug"]),
    title: readString(row["title"]),
    status: readString(row["status"]),
    intake_open: row["intake_open"] === null ? null : readNumber(row["intake_open"]),
    taken_down_at: row["taken_down_at"] === null ? null : readString(row["taken_down_at"]),
  };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Normalised plain text used for the digest and length checks. */
export function normalizeIntakeText(value: string): string {
  return value
    .replace(/\r\n?/g, "\n")
    .replace(/\u0000/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * The mail body is plain text: blank lines separate paragraphs, single line
 * breaks stay inside a paragraph. The result still goes through the workskin
 * sanitizer before it is trusted.
 */
export function plainTextToWorkskinHtml(text: string): string {
  const normalized = normalizeIntakeText(text);
  if (normalized.length === 0) return "";
  return normalized
    .split(/\n{2,}/)
    .map((paragraph) => {
      const lines = paragraph
        .split("\n")
        .map((line) => escapeHtml(line.trim()))
        .filter((line) => line.length > 0);
      if (lines.length === 0) return "";
      return `<p>${lines.join("<br />")}</p>`;
    })
    .filter((paragraph) => paragraph.length > 0)
    .join("\n");
}

export function intakeContentHash(text: string): string {
  return createHash("sha256").update(normalizeIntakeText(text), "utf8").digest("hex");
}

function failureRow(
  index: number,
  key: string,
  code: MailIntakeRowFailureCode,
  message: string,
): MailIntakeRowResult {
  return { index, idempotencyKey: key, status: "failed", code, message };
}

function readStringField(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/**
 * Parses and validates the whole batch before any write. Rows that fail here
 * are reported per row; a malformed batch shape fails the request.
 */
export function prepareMailIntakeRows(
  rawRows: unknown,
):
  | { ok: true; rows: MailIntakePreparedRow[]; failures: MailIntakeRowResult[] }
  | { ok: false; message: string } {
  if (!Array.isArray(rawRows)) return { ok: false, message: "rows 必须是数组" };
  if (rawRows.length === 0) return { ok: false, message: "rows 不能为空" };
  if (rawRows.length > MAIL_INTAKE_MAX_ROWS) {
    return { ok: false, message: `单批最多 ${MAIL_INTAKE_MAX_ROWS} 篇` };
  }
  const prepared: MailIntakePreparedRow[] = [];
  const failures: MailIntakeRowResult[] = [];
  const seen = new Set<string>();
  let batchChars = 0;

  rawRows.forEach((raw, index) => {
    const fallbackKey = `row-${index + 1}`;
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      failures.push(failureRow(index, fallbackKey, "invalid_input", "每一行必须是对象"));
      return;
    }
    const row = raw as Record<string, unknown>;
    const key = (readStringField(row["idempotencyKey"]) ?? "").trim();
    if (key.length === 0 || key.length > MAIL_INTAKE_MAX_KEY_CHARS) {
      failures.push(
        failureRow(
          index,
          `row-${index + 1}`,
          "invalid_input",
          `idempotencyKey 必填且不超过 ${MAIL_INTAKE_MAX_KEY_CHARS} 字`,
        ),
      );
      return;
    }
    if (seen.has(key)) {
      failures.push(
        failureRow(
          index,
          key,
          "duplicate_key_in_batch",
          "本批内 idempotencyKey 重复，只处理第一次出现",
        ),
      );
      return;
    }
    seen.add(key);

    const title = (readStringField(row["title"]) ?? "").trim();
    if (title.length === 0) {
      failures.push(failureRow(index, key, "title_required", "标题不能为空"));
      return;
    }
    if (title.length > MAIL_INTAKE_MAX_TITLE_CHARS) {
      failures.push(
        failureRow(index, key, "invalid_input", `标题最多 ${MAIL_INTAKE_MAX_TITLE_CHARS} 字`),
      );
      return;
    }
    const html = row["contentHtml"] !== undefined;
    const layoutPreset = (row["layoutPreset"] ?? "classic_book") as WorkLayout;
    if (!ALL_WORK_LAYOUTS.includes(layoutPreset)) {
      failures.push(failureRow(index, key, "invalid_input", "请选择有效的版式"));
      return;
    }
    const contentRaw = readStringField(row[html ? "contentHtml" : "contentText"]);
    if (contentRaw === null) {
      failures.push(failureRow(index, key, "invalid_input", "正文必须是文本"));
      return;
    }
    const contentText = normalizeIntakeText(contentRaw);
    if (contentText.length === 0) {
      failures.push(failureRow(index, key, "content_required", "正文不能为空"));
      return;
    }
    if (contentText.length > MAIL_INTAKE_MAX_TEXT_CHARS) {
      failures.push(
        failureRow(
          index,
          key,
          "content_too_large",
          `单篇正文最多 ${MAIL_INTAKE_MAX_TEXT_CHARS} 字`,
        ),
      );
      return;
    }
    batchChars += contentText.length;
    const bylineRaw = readStringField(row["penName"] ?? row["byline"]);
    const byline = (bylineRaw ?? "").trim();
    if (byline.length > MAIL_INTAKE_MAX_BYLINE_CHARS) {
      failures.push(
        failureRow(index, key, "invalid_input", `署名最多 ${MAIL_INTAKE_MAX_BYLINE_CHARS} 字`),
      );
      return;
    }
    const trackSlugRaw = readStringField(row["trackSlug"]);
    const trackSlug =
      trackSlugRaw === null || trackSlugRaw.trim().length === 0 ? null : trackSlugRaw.trim();
    if (trackSlug !== null && trackSlug.length > MAIL_INTAKE_MAX_TRACK_SLUG_CHARS) {
      failures.push(failureRow(index, key, "invalid_input", "trackSlug 过长"));
      return;
    }
    prepared.push({
      index,
      idempotencyKey: key,
      title,
      byline,
      contentText,
      html,
      layoutPreset,
      contentHash: intakeContentHash(
        JSON.stringify([title, byline, contentText, html, layoutPreset, trackSlug]),
      ),
      trackSlug,
    });
  });

  if (batchChars > MAIL_INTAKE_MAX_BATCH_CHARS) {
    return { ok: false, message: `单批正文合计最多 ${MAIL_INTAKE_MAX_BATCH_CHARS} 字` };
  }
  return { ok: true, rows: prepared, failures };
}

interface TrackRow {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
}

async function loadTracks(client: Executor, eventId: string): Promise<TrackRow[]> {
  const result = await client.execute({
    sql: `SELECT id, slug, name FROM event_tracks WHERE event_id = ? AND is_tea_room = 0 ORDER BY sort_order ASC, slug ASC`,
    args: [eventId],
  });
  return result.rows.map((row) => ({
    id: readString(row["id"]),
    slug: readString(row["slug"]),
    name: readString(row["name"]),
  }));
}

function resolveTrack(
  tracks: readonly TrackRow[],
  row: MailIntakePreparedRow,
  batchTrackSlug: string | null,
): TrackRow | null {
  const wanted = row.trackSlug ?? batchTrackSlug;
  if (wanted !== null) return tracks.find((track) => track.slug === wanted) ?? null;
  return tracks.length === 1 ? (tracks[0] ?? null) : null;
}

interface ExistingSubmissionRow {
  readonly workId: string;
  readonly workSlug: string;
  readonly contentHash: string | null;
}

async function findExistingByKey(
  client: Executor,
  eventId: string,
  idempotencyKey: string,
): Promise<ExistingSubmissionRow | null> {
  const result = await client.execute({
    sql: `SELECT es.work_id, w.slug, es.intake_content_hash
            FROM event_submissions es
            JOIN works w ON w.id = es.work_id
           WHERE es.event_id = ? AND es.intake_idempotency_key = ?
           LIMIT 1`,
    args: [eventId, idempotencyKey],
  });
  const row = result.rows[0];
  if (!row) return null;
  return {
    workId: readString(row["work_id"]),
    workSlug: readString(row["slug"]),
    contentHash:
      row["intake_content_hash"] === null ? null : readString(row["intake_content_hash"]),
  };
}

interface InsertContext {
  readonly batchId: string;
  readonly event: EventIntakeRow;
  readonly eventId: string;
  readonly operatorId: string;
  readonly now: string;
}

interface CreatedRow {
  readonly workId: string;
  readonly workSlug: string;
  readonly authorSlug: string;
  readonly authorDisplay: string;
  readonly submissionId: string;
  readonly sortOrder: number;
}

async function insertOneIntakeWork(
  client: LibsqlClient,
  context: InsertContext,
  row: MailIntakePreparedRow,
  track: TrackRow,
): Promise<MailIntakeRowResult> {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      const created = await withWriteTransaction(client, async (tx) => {
        const current = await loadIntakeEvent(tx, context.event.slug);
        if (
          !current ||
          current.id !== context.eventId ||
          current.taken_down_at !== null ||
          !(await canPlanEvents(tx, context.operatorId))
        )
          return { kind: "closed" } as const;
        const activeTrack = await tx.execute({
          sql: "SELECT 1 FROM event_tracks WHERE id=? AND event_id=? AND is_tea_room=0 AND slug=?",
          args: [track.id, current.id, track.slug],
        });
        if (!activeTrack.rows.length) return { kind: "track" } as const;
        const existing = await findExistingByKey(tx, context.eventId, row.idempotencyKey);
        if (existing) {
          return existing.contentHash === row.contentHash && existing.contentHash !== null
            ? ({ kind: "duplicate", existing } as const)
            : ({ kind: "conflict", existing } as const);
        }

        const workId = randomUUID();
        const workSlug = deriveWorkSlug(row.title, randomUUID().replace(/-/g, ""));
        if (isReservedWorkSlug(workSlug)) throw new Error(`reserved work slug ${workSlug}`);

        const html = row.html ? row.contentText : plainTextToWorkskinHtml(row.contentText);
        const sanitized = sanitizeWorkDocument(
          { html, css: "" },
          { workId, workSlug, colorSchemePolicy: "follow_site" },
        );
        if (sanitized.html.replace(/<[^>]*>/g, "").trim().length === 0) {
          return { kind: "rejected" } as const;
        }
        const wordCount = countWorkskinWords(sanitized.html);

        // Use the durable batch identity, including on retries of only the failed rows.
        const prior = row.byline
          ? (
              await tx.execute({
                sql: `SELECT a.id, a.slug FROM event_submissions es
               JOIN work_authors wa ON wa.work_id=es.work_id AND wa.role='owner'
               JOIN authors a ON a.id=wa.author_id
               WHERE es.event_id=? AND es.intake_batch_id=? AND es.intake_operator_user_id=?
                 AND a.display_name=? AND a.claimed_by_user_id IS NULL AND a.is_claimable=1
                 AND a.slug LIKE 'mail-%' LIMIT 1`,
                args: [context.eventId, context.batchId, context.operatorId, row.byline],
              })
            ).rows[0]
          : undefined;
        const authorId = prior ? readString(prior["id"]) : randomUUID();
        const authorSlug = prior
          ? readString(prior["slug"])
          : `${row.byline ? "mail" : "unsigned"}-${randomUUID()}`;
        const authorDisplay = row.byline || MAIL_INTAKE_UNSIGNED_DISPLAY;

        if (!prior)
          await tx.execute({
            sql: `INSERT INTO authors
                  (id, slug, display_name, bio_markdown, claimed_by_user_id, is_claimable,
                   link_visibility, allow_robots_index, askbox_enabled, askbox_allow_anonymous,
                   inbox_rss_token_hash, created_at)
                VALUES (?, ?, ?, '', NULL, 1, 'public_grouped', 0, 1, 1, NULL, ?)`,
            args: [authorId, authorSlug, authorDisplay, context.now],
          });

        await tx.execute({
          sql: `INSERT INTO works
                  (id, slug, title, subtitle_hook, structure_mode, toc_json, content_html,
                   content_doc_json, sidenotes_json, word_count, layout_preset,
                   typography_config_json, raw_custom_css, compiled_scoped_css, color_scheme_policy,
                   bgm_meta_json, attachment_keys_json, motif_tag, folio_listed, folio_status,
                   lore_universe_id, visibility, allow_robots_index, needs_search_reindex,
                   version, initial_published_at, content_updated_at, created_at)
                VALUES (?, ?, ?, '', 'single', '[]', ?, NULL, '[]', ?, ?,
                        '{}', '', ?, 'follow_site', NULL, '[]', '', 0, 'completed',
                        NULL, 'published', 0, 1, 1, ?, ?, ?)`,
          args: [
            workId,
            workSlug,
            row.title,
            sanitized.html,
            wordCount,
            row.layoutPreset,
            sanitized.css,
            context.now,
            context.now,
            context.now,
          ],
        });

        await tx.execute({
          sql: `INSERT INTO work_authors
                  (id, work_id, author_id, sort_order, role, coauthor_postscript_md,
                   stage_alias_code, is_revealed)
                VALUES (?, ?, ?, 0, 'owner', '', NULL, 1)`,
          args: [randomUUID(), workId, authorId],
        });

        await tx.execute({
          sql: `INSERT INTO work_revisions
                  (id, work_id, chapter_id, editor_user_id, snapshot_title, snapshot_html,
                   snapshot_raw_custom_css, snapshot_scoped_css, snapshot_sidenotes_json,
                   snapshot_typography_config_json, snapshot_doc_json, is_milestone,
                   change_note, created_at)
                VALUES (?, ?, NULL, ?, ?, ?, '', ?, '[]', '{}', NULL, 1, ?, ?)`,
          args: [
            randomUUID(),
            workId,
            context.operatorId,
            row.title,
            sanitized.html,
            sanitized.css,
            "邮件代收首次发布（代收操作仅审计，不计署名）",
            context.now,
          ],
        });

        const orderResult = await tx.execute({
          sql: `SELECT COALESCE(MAX(sort_order), -1) + 1 AS next_order
                  FROM event_submissions WHERE event_id = ?`,
          args: [context.eventId],
        });
        const sortOrder = readNumber(orderResult.rows[0]?.["next_order"]);
        const submissionId = randomUUID();
        await tx.execute({
          sql: `INSERT INTO event_submissions
                  (id, event_id, track_id, match_group_id, work_id, initial_submitted_at,
                   advancement_status, faction_key, is_coach_ambush, awarded_points,
                   decided_by_id, decided_at, manual_result_label, selected_keywords_json,
                   pinned_rule_snapshot_id, chosen_traits_result_json, map_or_sandbox_meta_json,
                   sort_order, intake_operator_user_id, intake_idempotency_key,
                   intake_content_hash,intake_batch_id)
                VALUES (?, ?, ?, NULL, ?, ?, 'none', NULL, 0, NULL, NULL, NULL, NULL, '[]',
                        NULL, NULL, NULL, ?, ?, ?, ?, ?)`,
          args: [
            submissionId,
            context.eventId,
            track.id,
            workId,
            context.now,
            sortOrder,
            context.operatorId,
            row.idempotencyKey,
            row.contentHash,
            context.batchId,
          ],
        });

        const scope = {
          workSlug,
          authorSlugs: [authorSlug],
          events: [{ id: context.event.id, slug: context.event.slug }],
        } as const;
        await queueWorkWriteTagsInTransaction(tx, scope, new Date(context.now));
        return {
          kind: "created",
          workId,
          workSlug,
          authorSlug,
          authorDisplay,
          submissionId,
          sortOrder,
        } as const;
      });

      if (created.kind === "closed")
        return failureRow(
          row.index,
          row.idempotencyKey,
          "intake_closed",
          "本场已撤下或代收权限已变更",
        );
      if (created.kind === "track")
        return failureRow(
          row.index,
          row.idempotencyKey,
          "track_not_found",
          "赛道已变更，请刷新后重试",
        );
      if (created.kind === "conflict") {
        return failureRow(
          row.index,
          row.idempotencyKey,
          "idempotency_conflict",
          "该幂等键已用于另一篇不同的正文，请换一个新的幂等键重试",
        );
      }
      if (created.kind === "rejected") {
        return failureRow(
          row.index,
          row.idempotencyKey,
          "content_rejected",
          "正文未通过内容清洗，未创建任何记录",
        );
      }
      if (created.kind === "duplicate") {
        return {
          index: row.index,
          idempotencyKey: row.idempotencyKey,
          status: "duplicate",
          workId: created.existing.workId,
          workSlug: created.existing.workSlug,
          title: row.title,
          byline: row.byline,
        };
      }
      const done = created satisfies CreatedRow;
      return {
        index: row.index,
        idempotencyKey: row.idempotencyKey,
        status: "created",
        workId: done.workId,
        workSlug: done.workSlug,
        title: row.title,
        byline: done.authorDisplay,
        trackSlug: track.slug,
        submissionId: done.submissionId,
      };
    } catch (error) {
      if (isUniqueViolation(error, "works.slug") || isUniqueViolation(error, "authors.slug")) {
        continue;
      }
      if (
        isUniqueViolation(error, "event_submissions.intake_idempotency_key") ||
        isUniqueViolation(error, "uniq_event_submissions_intake_key")
      ) {
        const existing = await findExistingByKey(client, context.eventId, row.idempotencyKey);
        if (existing) {
          if (existing.contentHash !== null && existing.contentHash === row.contentHash) {
            return {
              index: row.index,
              idempotencyKey: row.idempotencyKey,
              status: "duplicate",
              workId: existing.workId,
              workSlug: existing.workSlug,
              title: row.title,
              byline: row.byline,
            };
          }
          return failureRow(
            row.index,
            row.idempotencyKey,
            "idempotency_conflict",
            "该幂等键已用于另一篇不同的正文，请换一个新的幂等键重试",
          );
        }
        return failureRow(
          row.index,
          row.idempotencyKey,
          "busy",
          "并发写入冲突，请用同一幂等键重试",
        );
      }
      if (
        error instanceof PendingTagsCapacityError ||
        error instanceof PendingTagsRegistrationError
      ) {
        return failureRow(
          row.index,
          row.idempotencyKey,
          "busy",
          "缓存标签队列繁忙，事务已回滚，请用同一幂等键重试",
        );
      }
      throw error;
    }
  }
  return failureRow(row.index, row.idempotencyKey, "busy", "同一标题连续撞名，请重试");
}

export interface MailIntakeBatchOptions {
  readonly batchId?: string;
  readonly operatorId: string;
  readonly eventSlug: string;
  readonly batchTrackSlug?: string | null;
  readonly now?: Date;
}

/**
 * Publishes one batch. Returns per-row outcomes: a failed row never aborts the
 * rest and never leaves a work, author, revision or submission behind, because
 * every row is committed or rolled back alone.
 */
export async function createMailIntakeBatch(
  client: LibsqlClient,
  options: MailIntakeBatchOptions,
  rawRows: unknown,
): Promise<MailIntakeBatchOutcome> {
  const prepared = prepareMailIntakeRows(rawRows);
  if (!prepared.ok) return { ok: false, code: "invalid_input", message: prepared.message };
  const event = await loadIntakeEvent(client, options.eventSlug);
  if (!event) return { ok: false, code: "event_not_found", message: "本场不存在" };
  if (!(await canPlanEvents(client, options.operatorId)))
    return { ok: false, code: "forbidden", message: "需要活动策划权限" };
  if (event.taken_down_at !== null) {
    return { ok: false, code: "intake_closed", message: "本场已撤下，不能代收" };
  }
  const tracks = await loadTracks(client, event.id);
  const batchTrackSlug =
    options.batchTrackSlug === undefined || options.batchTrackSlug === null
      ? null
      : options.batchTrackSlug.trim();
  const now = (options.now ?? new Date()).toISOString();
  const context: InsertContext = {
    batchId:
      options.batchId ??
      intakeContentHash(JSON.stringify(prepared.rows.map((row) => row.idempotencyKey).sort())),
    event,
    eventId: event.id,
    operatorId: options.operatorId,
    now,
  };

  const results: MailIntakeRowResult[] = [...prepared.failures];
  const cacheTags = new Set<CacheTag>();
  for (const row of prepared.rows) {
    if (batchTrackSlug !== null && batchTrackSlug.length > MAIL_INTAKE_MAX_TRACK_SLUG_CHARS) {
      results.push(failureRow(row.index, row.idempotencyKey, "invalid_input", "trackSlug 过长"));
      continue;
    }
    const track = resolveTrack(tracks, row, batchTrackSlug);
    if (track === null) {
      results.push(
        failureRow(
          row.index,
          row.idempotencyKey,
          row.trackSlug !== null || batchTrackSlug !== null ? "track_not_found" : "track_required",
          row.trackSlug !== null || batchTrackSlug !== null
            ? "赛道不存在，请检查 trackSlug"
            : "本场有多个赛道，请在上传时选择赛道",
        ),
      );
      continue;
    }
    const result = await insertOneIntakeWork(
      client,
      context,
      {
        ...row,
        contentHash: intakeContentHash(JSON.stringify([row.contentHash, track.id])),
      },
      track,
    );
    results.push(result);
    if (result.status === "created") {
      const scope = {
        workSlug: result.workSlug,
        authorSlugs: [],
        events: [{ id: event.id, slug: event.slug }],
      } as const;
      for (const tag of buildWorkWriteTags(scope)) cacheTags.add(tag);
    }
  }
  results.sort((a, b) => a.index - b.index);
  return {
    ok: true,
    result: {
      event: {
        id: event.id,
        slug: event.slug,
        title: event.title,
        intakeOpen: eventAllowsIntake(event),
      },
      rows: results,
      createdCount: results.filter((row) => row.status === "created").length,
      duplicateCount: results.filter((row) => row.status === "duplicate").length,
      failedCount: results.filter((row) => row.status === "failed").length,
      cacheTags: [...cacheTags],
    },
  };
}

export interface MailIntakeConsoleTrack {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
}

export interface MailIntakeConsoleRow {
  readonly submissionId: string;
  readonly workId: string;
  readonly workSlug: string;
  readonly title: string;
  readonly trackSlug: string;
  readonly trackName: string;
  readonly bylineAuthorId: string;
  readonly bylineAuthorSlug: string;
  readonly bylineDisplay: string;
  readonly createdAt: string;
  readonly claimStatus: "unclaimed" | "pending" | "claimed";
  readonly pendingClaimCreatedAt: string | null;
}

export interface MailIntakeConsole {
  readonly event: {
    readonly id: string;
    readonly slug: string;
    readonly title: string;
    readonly status: string;
    readonly intakeOpen: boolean;
    readonly reviewOpen: boolean;
  };
  readonly tracks: readonly MailIntakeConsoleTrack[];
  readonly rows: readonly MailIntakeConsoleRow[];
}

export async function loadMailIntakeConsole(
  client: Executor,
  eventSlug: string,
): Promise<MailIntakeConsole | null> {
  const event = await loadIntakeEvent(client, eventSlug);
  if (!event || event.taken_down_at !== null) return null;
  const tracks = await loadTracks(client, event.id);
  const result = await client.execute({
    sql: `SELECT es.id AS submission_id, es.work_id, es.initial_submitted_at,
                 w.slug AS work_slug, w.title,
                 et.slug AS track_slug, et.name AS track_name,
                 wa.author_id AS byline_author_id,
                 a.slug AS byline_author_slug, a.display_name AS byline_display,
                 a.claimed_by_user_id AS byline_claimed_by,
                 c.id AS claim_id, c.created_at AS claim_created_at
            FROM event_submissions es
            JOIN works w ON w.id = es.work_id
            JOIN event_tracks et ON et.id = es.track_id
            LEFT JOIN work_authors wa ON wa.id = (
              SELECT id FROM work_authors WHERE work_id = w.id ORDER BY sort_order ASC, id ASC LIMIT 1
            )
            LEFT JOIN authors a ON a.id = wa.author_id
            LEFT JOIN pen_name_claims c ON c.id = (
              SELECT p.id FROM pen_name_claims p
               WHERE p.status = 'pending'
                 AND EXISTS (SELECT 1 FROM json_each(p.target_work_ids_json) WHERE value = es.work_id)
               ORDER BY p.created_at ASC LIMIT 1
            )
           WHERE es.event_id = ? AND es.intake_idempotency_key IS NOT NULL
             AND es.advancement_status <> 'withdrawn' AND w.visibility IN ('published','members_only')
             AND NOT EXISTS (SELECT 1 FROM work_authors h WHERE h.work_id=w.id AND h.is_revealed=0)
           ORDER BY es.initial_submitted_at DESC, es.sort_order ASC, es.id ASC`,
    args: [event.id],
  });
  const rows: MailIntakeConsoleRow[] = result.rows.map((row) => {
    const claimId = row["claim_id"] === null ? null : readString(row["claim_id"]);
    const claimedBy =
      row["byline_claimed_by"] === null ? null : readString(row["byline_claimed_by"]);
    return {
      submissionId: readString(row["submission_id"]),
      workId: readString(row["work_id"]),
      workSlug: readString(row["work_slug"]),
      title: readString(row["title"]),
      trackSlug: readString(row["track_slug"]),
      trackName: readString(row["track_name"]),
      bylineAuthorId: readString(row["byline_author_id"]),
      bylineAuthorSlug: readString(row["byline_author_slug"]),
      bylineDisplay: readString(row["byline_display"]),
      createdAt: readString(row["initial_submitted_at"]),
      claimStatus: claimId !== null ? "pending" : claimedBy !== null ? "claimed" : "unclaimed",
      pendingClaimCreatedAt:
        row["claim_created_at"] === null ? null : readString(row["claim_created_at"]),
    };
  });
  return {
    event: {
      id: event.id,
      slug: event.slug,
      title: event.title,
      status: event.status,
      intakeOpen: eventAllowsIntake(event),
      reviewOpen: eventAllowsReview(event),
    },
    tracks,
    rows,
  };
}

export interface ClaimableIntakeWork {
  readonly workId: string;
  readonly workSlug: string;
  readonly title: string;
  readonly bylineDisplay: string;
  readonly bylineAuthorSlug: string;
  readonly eventSlug: string;
  readonly eventTitle: string;
  readonly createdAt: string;
  readonly ownPendingClaimId: string | null;
  readonly otherPendingClaimCount: number;
}

/** Published mail-intake works whose single credit is still unclaimed. */
export async function listClaimableIntakeWorks(
  client: Executor,
  userId: string,
): Promise<ClaimableIntakeWork[]> {
  const result = await client.execute({
    sql: `SELECT w.id AS work_id, w.slug AS work_slug, w.title,
                 a.display_name AS byline_display, a.slug AS byline_author_slug,
                 e.slug AS event_slug, e.title AS event_title,
                 es.initial_submitted_at,
                 (SELECT p.id FROM pen_name_claims p
                   WHERE p.status = 'pending' AND p.user_id = ?
                     AND EXISTS (SELECT 1 FROM json_each(p.target_work_ids_json) WHERE value = w.id)
                   LIMIT 1) AS own_claim_id,
                 (SELECT COUNT(*) FROM pen_name_claims p
                   WHERE p.status = 'pending'
                     AND EXISTS (SELECT 1 FROM json_each(p.target_work_ids_json) WHERE value = w.id)) AS pending_count
            FROM event_submissions es
            JOIN events e ON e.id = es.event_id
            JOIN works w ON w.id = es.work_id
            JOIN work_authors wa ON wa.work_id = w.id AND wa.is_revealed = 1
            JOIN authors a ON a.id = wa.author_id
           WHERE es.intake_idempotency_key IS NOT NULL
             AND e.taken_down_at IS NULL AND es.advancement_status <> 'withdrawn' 
             AND w.visibility IN ('published', 'members_only')
             AND a.is_claimable = 1
             AND a.claimed_by_user_id IS NULL
           GROUP BY w.id
           ORDER BY es.initial_submitted_at DESC, es.id DESC
           LIMIT 100`,
    args: [userId],
  });
  return result.rows.map((row) => ({
    workId: readString(row["work_id"]),
    workSlug: readString(row["work_slug"]),
    title: readString(row["title"]),
    bylineDisplay: readString(row["byline_display"]),
    bylineAuthorSlug: readString(row["byline_author_slug"]),
    eventSlug: readString(row["event_slug"]),
    eventTitle: readString(row["event_title"]),
    createdAt: readString(row["initial_submitted_at"]),
    ownPendingClaimId: row["own_claim_id"] === null ? null : readString(row["own_claim_id"]),
    otherPendingClaimCount: readNumber(row["pending_count"]),
  }));
}

export interface OwnIntakeClaim {
  readonly claimId: string;
  readonly status: "pending" | "approved" | "rejected";
  readonly createdAt: string;
  readonly workSlug: string;
  readonly workTitle: string;
  readonly eventSlug: string;
  readonly eventTitle: string;
}

export async function listOwnIntakeClaims(
  client: Executor,
  userId: string,
): Promise<OwnIntakeClaim[]> {
  const result = await client.execute({
    sql: `SELECT c.id AS claim_id, c.status, c.created_at,
                 w.slug AS work_slug, w.title AS work_title,
                 e.slug AS event_slug, e.title AS event_title
            FROM pen_name_claims c
            JOIN event_submissions es ON es.work_id IN (
              SELECT value FROM json_each(c.target_work_ids_json)
            ) AND es.intake_idempotency_key IS NOT NULL
            JOIN works w ON w.id = es.work_id
            JOIN events e ON e.id = es.event_id
           WHERE c.user_id = ? AND e.taken_down_at IS NULL AND es.advancement_status <> 'withdrawn' 
           GROUP BY c.id
           ORDER BY c.created_at DESC
           LIMIT 50`,
    args: [userId],
  });
  return result.rows.map((row) => ({
    claimId: readString(row["claim_id"]),
    status: readString(row["status"]) as OwnIntakeClaim["status"],
    createdAt: readString(row["created_at"]),
    workSlug: readString(row["work_slug"]),
    workTitle: readString(row["work_title"]),
    eventSlug: readString(row["event_slug"]),
    eventTitle: readString(row["event_title"]),
  }));
}

export interface IntakeClaimTarget {
  readonly claimId: string;
  readonly status: "pending" | "approved" | "rejected";
  readonly workId: string;
  readonly workSlug: string;
  readonly workTitle: string;
  readonly eventId: string;
  readonly eventSlug: string;
  readonly claimantUserId: string;
  readonly claimantUsername: string | null;
  readonly preferredPenName: string | null;
  readonly proofNote: string;
  readonly requestedLinkVisibility: string;
}

/** The intake claim behind a curator decision, or null when it is not an intake claim. */
export async function loadIntakeClaimTarget(
  client: Executor,
  claimId: string,
  eventSlug: string,
): Promise<IntakeClaimTarget | null> {
  const result = await client.execute({
    sql: `SELECT c.id, c.status, c.target_work_ids_json, c.proof_note,
                 c.requested_link_visibility, c.user_id,
                 u.username,
                 es.work_id, es.event_id,
                 w.slug AS work_slug, w.title AS work_title,
                 e.slug AS event_slug
            FROM pen_name_claims c
            JOIN users u ON u.id = c.user_id
            JOIN event_submissions es ON es.intake_idempotency_key IS NOT NULL
              AND EXISTS (SELECT 1 FROM json_each(c.target_work_ids_json) WHERE value = es.work_id)
            JOIN works w ON w.id = es.work_id
            JOIN events e ON e.id = es.event_id
           WHERE c.id = ? AND e.slug = ?
           LIMIT 1`,
    args: [claimId, eventSlug],
  });
  const row = result.rows[0];
  if (!row) return null;
  let targetIds: unknown[] = [];
  try {
    const parsed = JSON.parse(readString(row["target_work_ids_json"]));
    if (Array.isArray(parsed)) targetIds = parsed;
  } catch {
    return null;
  }
  if (targetIds.length !== 1) return null;
  const meta = parseClaimProofMeta(readString(row["proof_note"]));
  return {
    claimId: readString(row["id"]),
    status: readString(row["status"]) as IntakeClaimTarget["status"],
    workId: readString(row["work_id"]),
    workSlug: readString(row["work_slug"]),
    workTitle: readString(row["work_title"]),
    eventId: readString(row["event_id"]),
    eventSlug: readString(row["event_slug"]),
    claimantUserId: readString(row["user_id"]),
    claimantUsername: row["username"] === null ? null : readString(row["username"]),
    preferredPenName: meta.penName,
    proofNote: meta.note,
    requestedLinkVisibility: readString(row["requested_link_visibility"]),
  };
}
