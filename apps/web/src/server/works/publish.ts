/**
 * Publish, revise and merge the caller's private draft under one version lock.
 * D77–D79 keep historic seals, permanent URLs and foreign credits intact.
 */
import { randomUUID } from "node:crypto";
import { applyBylines, loadExistingCredits, planBylines } from "./bylines.ts";
import { applySubmissions, planSubmissions } from "./submissions.ts";
import {
  WORK_MOTIF_TAG_MAX_LENGTH,
  type CacheTag,
  type CssSandboxWarningDto,
  type PublishWorkResultDto,
  type WorkLayout,
  type WorkTypographyConfigDto,
  type WorkVisibility,
} from "@powlshaw/contracts";

import { clearChapterDocuments } from "../search/documents.ts";
import {
  draftDocument,
  readChapterDraft,
  readDraftNotes,
} from "../../components/studio/draft-document.ts";
import {
  countWorkskinWords,
  sanitizeWorkDocument,
  sanitizeWorkHtml,
} from "../../lib/server/workskin-sandbox.ts";
import { withWriteTransaction } from "../auth/identity.ts";
import { manuscriptAccess } from "./manuscript-access.ts";
import { scheduleSearchReindex } from "../events/reveal-drain.ts";
import type { LibsqlClient } from "../db/index.ts";
import {
  isUniqueViolation,
  readNumber,
  readString,
  worksWriteFailure,
  type Executor,
  type WorksWriteFailure,
} from "./drafts.ts";
import { deriveWorkSlug, isReservedWorkSlug, normalizeWorkSlug } from "./ids.ts";
import { queueWorkWriteTagsInTransaction, type WorkWriteCacheEvent } from "./write-cache.ts";
import { PendingTagsCapacityError, PendingTagsRegistrationError } from "../cache/pending-tags.ts";

export interface PublishWorkChapterPayload {
  readonly id?: string | undefined;
  readonly slug?: string | undefined;
  readonly title: string;
  readonly contentHtml: string;
  readonly contentDocJson: string | null;
  readonly sidenotesJson?: string | undefined;
  readonly visibility: "draft" | "published" | "members_only";
}

/** Post-`zod.parse` shape of `publishWorkInputSchema` (all defaults applied). */
export interface PublishWorkPayload {
  readonly workId?: string | undefined;
  readonly expectedVersion?: number | undefined;
  readonly slug?: string | undefined;
  readonly title: string;
  readonly subtitleHook: string;
  readonly motifTag: string;
  readonly structureMode: "single" | "multi_chapter";
  readonly privateDraftDocJson?: string | undefined;
  readonly sidenotesJson?: string | undefined;
  readonly bgm?: import("@powlshaw/contracts").PublicWorkBgmDto | null | undefined;
  readonly chapters?: readonly PublishWorkChapterPayload[] | undefined;
  readonly contentDocJson: string | null;
  readonly contentHtml: string;
  readonly rawCustomCss: string;
  readonly layoutPreset: WorkLayout;
  readonly typographyConfig: WorkTypographyConfigDto;
  readonly colorSchemePolicy: "follow_site" | "light_only" | "custom_only";
  readonly visibility: WorkVisibility;
  readonly allowRobotsIndex: boolean;
  readonly authorSlugs: readonly string[];
  /** Display name of an optional new pen name; never resolves to someone else's profile. */
  readonly bylines?: readonly { penName: string }[] | undefined;
  readonly submissions?: readonly { eventSlug: string; trackSlug: string | null }[] | undefined;
  readonly withdrawEventSlugs?: readonly string[] | undefined;
  readonly newPenName?: string | undefined;
  readonly folioListed?: boolean | undefined;
  readonly folioStatus?: "completed" | "serializing" | "wip" | undefined;
  readonly eventSlug?: string | null | undefined;
  readonly trackSlug?: string | null | undefined;
  readonly isMilestone: boolean;
  readonly changeNote: string;
}

export interface PublishWorkParams {
  readonly actorId: string;
  /** `null` creates a new work; any other value must be the caller's owned work id. */
  readonly existingWorkId: string | null;
  readonly payload: PublishWorkPayload;
  readonly now?: Date;
}

export interface PublishWorkSuccess {
  readonly ok: true;
  readonly workId: string;
  readonly workSlug: string;
  readonly result: PublishWorkResultDto & { readonly historicalNameMatches: readonly string[] };
  readonly cacheTags: readonly CacheTag[];
}

export type PublishWorkOutcome = PublishWorkSuccess | WorksWriteFailure;

interface ExistingWork {
  readonly id: string;
  readonly slug: string;
  readonly visibility: WorkVisibility;
  readonly version: number;
  readonly initialPublishedAt: string | null;
  readonly sidenotesJson: string;
  readonly bgmJson: string | null;
  readonly allowRobotsIndex: boolean;
  readonly sharedCss: boolean;
  readonly rawCss: string;
  readonly compiledCss: string;
  readonly structureMode: string;
  readonly folioListed: boolean;
  readonly folioStatus: "completed" | "serializing" | "wip";
}

interface PublishCoreSuccess {
  readonly ok: true;
  readonly workId: string;
  readonly workSlug: string;
  readonly authorSlugs: readonly string[];
  readonly events: readonly WorkWriteCacheEvent[];
  readonly result: PublishWorkResultDto & { readonly historicalNameMatches: readonly string[] };
  readonly cacheTags: readonly CacheTag[];
}

type PublishCoreOutcome = PublishCoreSuccess | WorksWriteFailure;

interface PreparedChapter {
  readonly incomingId: string | null;
  readonly requestedSlug: string | null;
  readonly title: string;
  readonly sortOrder: number;
  readonly contentHtml: string;
  readonly contentDocJson: string | null;
  readonly sidenotesJson: string;
  readonly wordCount: number;
  readonly visibility: "draft" | "published" | "members_only";
}

interface PublishDatabaseInput {
  readonly actorId: string;
  readonly workId: string;
  readonly workSlug: string;
  readonly existing: ExistingWork | null;
  readonly payload: PublishWorkPayload;
  readonly contentHtml: string;
  readonly compiledCss: string;
  readonly wordCount: number;
  readonly preparedChapters: readonly PreparedChapter[] | null;
  readonly cssWarnings: readonly CssSandboxWarningDto[];
  readonly now: Date | undefined;
}

const PUBLISH_LIKE_VISIBILITIES: ReadonlySet<WorkVisibility> = new Set<WorkVisibility>([
  "published",
  "members_only",
  "submitted_sealed",
]);

const RETENTION_LIMIT = 30;

function isPublishedLike(visibility: WorkVisibility): boolean {
  return PUBLISH_LIKE_VISIBILITIES.has(visibility);
}

async function loadExistingWork(client: Executor, workId: string): Promise<ExistingWork | null> {
  const result = await client.execute({
    sql: `SELECT id, slug, visibility, version, initial_published_at, sidenotes_json,bgm_meta_json,
                 folio_listed, folio_status, raw_custom_css, compiled_scoped_css, allow_robots_index, structure_mode,
                 CASE WHEN json_valid(typography_config_json)
                   THEN json_extract(typography_config_json,'$.shareCustomCssSource') ELSE 0 END AS shared_css
            FROM works WHERE id = ? LIMIT 1`,
    args: [workId],
  });
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: readString(row["id"]),
    slug: readString(row["slug"]),
    visibility: readString(row["visibility"]) as WorkVisibility,
    version: readNumber(row["version"]),
    initialPublishedAt:
      row["initial_published_at"] === null ? null : readString(row["initial_published_at"]),
    sidenotesJson: readString(row["sidenotes_json"]),
    bgmJson: row["bgm_meta_json"] === null ? null : readString(row["bgm_meta_json"]),
    rawCss: readString(row["raw_custom_css"]),
    compiledCss: readString(row["compiled_scoped_css"]),
    sharedCss: readNumber(row["shared_css"]) === 1,
    allowRobotsIndex: readNumber(row["allow_robots_index"]) === 1,
    structureMode: readString(row["structure_mode"]),
    folioListed: readNumber(row["folio_listed"]) === 1,
    folioStatus: readString(row["folio_status"]) as ExistingWork["folioStatus"],
  };
}

async function slugTaken(client: Executor, slug: string): Promise<boolean> {
  const result = await client.execute({
    sql: "SELECT 1 AS taken FROM works WHERE slug = ? LIMIT 1",
    args: [slug],
  });
  return result.rows.length > 0;
}

type SlugDecision =
  | { readonly ok: true; readonly slug: string }
  | {
      readonly ok: false;
      readonly failure: WorksWriteFailure;
    };

function slugIsLocked(work: ExistingWork): boolean {
  return isPublishedLike(work.visibility) || work.initialPublishedAt !== null;
}

async function resolveTargetSlug(
  client: Executor,
  existing: ExistingWork | null,
  payload: PublishWorkPayload,
): Promise<SlugDecision> {
  if (existing !== null) {
    const locked = slugIsLocked(existing);
    if (payload.slug === undefined) return { ok: true, slug: existing.slug };
    const normalized = normalizeWorkSlug(payload.slug);
    if (normalized === null || normalized.length < 2 || isReservedWorkSlug(normalized)) {
      return { ok: false, failure: worksWriteFailure("invalid_input", 400) };
    }
    if (normalized === existing.slug) return { ok: true, slug: existing.slug };
    if (locked) return { ok: false, failure: worksWriteFailure("slug_immutable", 409) };
    if (await slugTaken(client, normalized)) {
      return { ok: false, failure: worksWriteFailure("slug_taken", 409) };
    }
    return { ok: true, slug: normalized };
  }

  if (payload.slug !== undefined) {
    const normalized = normalizeWorkSlug(payload.slug);
    if (normalized === null || normalized.length < 2 || isReservedWorkSlug(normalized)) {
      return { ok: false, failure: worksWriteFailure("invalid_input", 400) };
    }
    if (await slugTaken(client, normalized)) {
      return { ok: false, failure: worksWriteFailure("slug_taken", 409) };
    }
    return { ok: true, slug: normalized };
  }

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const candidate = deriveWorkSlug(payload.title, randomUUID());
    if (!(await slugTaken(client, candidate))) return { ok: true, slug: candidate };
  }
  return { ok: false, failure: worksWriteFailure("slug_taken", 409) };
}

function safeNotes(raw: string, slug: string) {
  return JSON.stringify(
    (readDraftNotes(raw) ?? []).map(({ id, index, label, contentHtml }) => ({
      id,
      index,
      label,
      contentHtml: sanitizeWorkHtml(contentHtml, slug).html,
    })),
  );
}
async function publishIntoDatabase(
  client: LibsqlClient,
  input: PublishDatabaseInput,
): Promise<PublishCoreOutcome> {
  try {
    return await withWriteTransaction(client, async (tx) => {
      // Stamp the first submission in the actual write transaction, not before sanitization.
      const now = input.now ?? new Date();
      const nowIso = now.toISOString();
      const current = input.existing === null ? null : await loadExistingWork(tx, input.workId);
      if (input.existing !== null && current === null) {
        return worksWriteFailure("not_found", 404);
      }
      const access = current ? await manuscriptAccess(tx, current.id, input.actorId) : "owner";
      if (!access) return worksWriteFailure("forbidden", 403);
      if (current !== null) {
        if (
          input.payload.expectedVersion !== undefined &&
          input.payload.expectedVersion !== current.version
        ) {
          return worksWriteFailure("version_conflict", 409, current.version);
        }
        if (slugIsLocked(current) && input.workSlug !== current.slug) {
          return worksWriteFailure("slug_immutable", 409);
        }
      }

      const existingCredits = current ? await loadExistingCredits(tx, current.id) : [];
      const editor = access === "editor";
      const actorIsOwner = !editor;
      const seal = current?.visibility === "submitted_sealed";
      if (!seal && input.payload.visibility === "submitted_sealed")
        return worksWriteFailure("invalid_input", 400);
      if (
        current &&
        editor &&
        (current.visibility !== input.payload.visibility ||
          current.structureMode !== input.payload.structureMode)
      ) {
        return worksWriteFailure("forbidden", 403);
      }
      if (
        current &&
        isPublishedLike(current.visibility) &&
        !isPublishedLike(input.payload.visibility)
      ) {
        return worksWriteFailure("withdraw_blocked", 409);
      }
      const bylines = await planBylines(
        tx,
        input.actorId,
        input.payload,
        existingCredits,
        editor,
        seal,
      );
      if (!("credits" in bylines)) return bylines;
      const effectiveSlugs = bylines.credits.map((c) => c.slug);

      // A partial editor submission is a patch. Only a complete chapter list
      // can reorder the book, and only its owner can delete missing chapters.
      const multi = input.payload.structureMode === "multi_chapter";
      const privateDraft = readChapterDraft(input.payload.privateDraftDocJson);
      if (
        input.payload.privateDraftDocJson !== undefined &&
        (!privateDraft ||
          input.payload.visibility !== "draft" ||
          privateDraft.structureMode !== input.payload.structureMode ||
          (multi && privateDraft.chapters.length !== input.preparedChapters?.length))
      )
        return worksWriteFailure("invalid_input", 400);
      const previous =
        multi && current
          ? (
              await tx.execute({
                sql: "SELECT id, slug, title, sort_order, word_count, visibility FROM work_chapters WHERE work_id = ? ORDER BY sort_order, id",
                args: [input.workId],
              })
            ).rows.map((row) => ({
              id: readString(row["id"]),
              slug: readString(row["slug"]),
              title: readString(row["title"]),
              sortOrder: readNumber(row["sort_order"]),
              wordCount: readNumber(row["word_count"]),
              visibility: readString(row["visibility"]),
            }))
          : [];
      const existingById = new Map(previous.map((ch) => [ch.id, ch]));
      const submitted = input.preparedChapters ?? [];
      const incomingIds = new Set<string>();
      for (const { incomingId, visibility } of submitted) {
        if (
          editor &&
          (!incomingId ||
            !existingById.has(incomingId) ||
            existingById.get(incomingId)?.visibility === "draft" ||
            visibility !== existingById.get(incomingId)?.visibility)
        )
          return worksWriteFailure("forbidden", 403);
        if (!incomingId) continue;
        if (incomingIds.has(incomingId)) return worksWriteFailure("invalid_input", 400);
        incomingIds.add(incomingId);
      }
      const omitted = previous.filter((ch) => !incomingIds.has(ch.id));
      const retained = editor || !input.preparedChapters ? omitted : [];
      let nextOrder = (previous.at(-1)?.sortOrder ?? -1) + 1;
      const usedSlugs = new Set(previous.map((ch) => ch.slug));
      const changes = submitted.map((ch) => {
        const existing = ch.incomingId ? existingById.get(ch.incomingId) : undefined;
        const sortOrder = retained.length ? (existing?.sortOrder ?? nextOrder++) : ch.sortOrder;
        if (existing) return { ...ch, sortOrder, slug: existing.slug };
        const baseSlug =
          ch.requestedSlug && /^[a-z0-9-]+$/u.test(ch.requestedSlug)
            ? ch.requestedSlug
            : `chapter-${sortOrder + 1}`;
        let slug = baseSlug;
        let suffix = 2;
        while (usedSlugs.has(slug)) {
          slug = `${baseSlug}-${suffix++}`;
        }
        usedSlugs.add(slug);
        return { ...ch, sortOrder, slug };
      });
      const finalChapters = [...changes, ...retained].sort((a, b) => a.sortOrder - b.sortOrder);
      if (
        multi &&
        input.payload.visibility !== "draft" &&
        !finalChapters.some(
          (ch) =>
            ch.visibility === "published" ||
            (input.payload.visibility === "members_only" && ch.visibility === "members_only"),
        )
      ) {
        return worksWriteFailure("chapters_required", 400);
      }
      const finalVisibility = seal ? "submitted_sealed" : input.payload.visibility;
      const live = finalChapters.filter(
        (ch) =>
          ch.visibility === "published" ||
          ((finalVisibility === "members_only" || finalVisibility === "draft") &&
            ch.visibility === "members_only"),
      );
      const tocJson = JSON.stringify(
        live.map((ch) => ({
          id: `toc-${ch.slug}`,
          chapterSlug: ch.slug,
          title: ch.title,
          level: 1,
          wordCount: ch.wordCount,
        })),
      );
      const counted = live.length ? live : finalChapters;
      const wordCount = counted.length
        ? counted.reduce((n, ch) => n + ch.wordCount, 0)
        : input.wordCount;
      const first = counted[0];
      let contentHtml = input.contentHtml;
      let contentDocJson = multi ? null : input.payload.contentDocJson;
      let sidenotesJson = multi
        ? "[]"
        : input.payload.sidenotesJson === undefined
          ? (current?.sidenotesJson ?? "[]")
          : safeNotes(input.payload.sidenotesJson, input.workSlug);
      const bgmJson =
        input.payload.bgm === undefined
          ? (current?.bgmJson ?? null)
          : input.payload.bgm
            ? JSON.stringify(input.payload.bgm)
            : null;
      if (first && "id" in first) {
        // Read only the preserved opening, never all chapter bodies.
        const opening = await tx.execute({
          sql: "SELECT content_html,content_doc_json,sidenotes_json FROM work_chapters WHERE work_id = ? AND id = ?",
          args: [input.workId, first.id],
        });
        contentHtml = readString(opening.rows[0]?.["content_html"]);
        const doc = opening.rows[0]?.["content_doc_json"];
        contentDocJson = typeof doc === "string" ? doc : null;
        sidenotesJson = readString(opening.rows[0]?.["sidenotes_json"]) || "[]";
      } else if (first) {
        contentHtml = first.contentHtml;
        contentDocJson = first.contentDocJson;
        sidenotesJson = first.sidenotesJson;
      }

      const submissions = await planSubmissions(
        tx,
        input.workId,
        input.actorId,
        input.payload,
        seal || existingCredits.some((c) => c.hidden),
        actorIsOwner,
      );
      if (!("events" in submissions)) return submissions;
      const isFirstEventSubmission = submissions.add.length > 0;
      const { events, assignedOutOfComp } = submissions;
      const rawCss =
        editor && current && !current.sharedCss ? current.rawCss : input.payload.rawCustomCss;
      const compiledCss =
        editor && current && !current.sharedCss ? current.compiledCss : input.compiledCss;
      const robots = editor && current ? current.allowRobotsIndex : input.payload.allowRobotsIndex;
      const nextVersion = current === null ? 1 : current.version + 1;
      const initialPublishedAt =
        current?.initialPublishedAt ?? (isPublishedLike(finalVisibility) ? nowIso : null);
      const typographyJson = JSON.stringify(
        editor && current
          ? { ...input.payload.typographyConfig, shareCustomCssSource: current.sharedCss }
          : input.payload.typographyConfig,
      );

      const folioListed = actorIsOwner
        ? (input.payload.folioListed ?? current?.folioListed ?? true)
        : (current?.folioListed ?? false);
      const draftOwner = finalVisibility === "draft" ? input.actorId : null;
      const folioStatus = actorIsOwner
        ? (input.payload.folioStatus ?? current?.folioStatus ?? "completed")
        : (current?.folioStatus ?? "completed");

      if (current === null) {
        await tx.execute({
          sql: `INSERT INTO works
                  (id, slug, title, subtitle_hook, motif_tag, structure_mode, toc_json,
                   content_html, content_doc_json, sidenotes_json, word_count, layout_preset,
                   typography_config_json, raw_custom_css, compiled_scoped_css,
                   color_scheme_policy, bgm_meta_json, attachment_keys_json, lore_universe_id,
                   visibility, allow_robots_index, needs_search_reindex, version,
                   initial_published_at, content_updated_at, created_at,
                   folio_listed, folio_status, draft_owner_user_id)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', NULL,
                        ?, ?, 1, 1, ?, ?, ?, ?, ?, ?)`,
          args: [
            input.workId,
            input.workSlug,
            input.payload.title,
            input.payload.subtitleHook,
            input.payload.motifTag,
            input.payload.structureMode,
            tocJson,
            contentHtml,
            contentDocJson,
            sidenotesJson,
            wordCount,
            input.payload.layoutPreset,
            typographyJson,
            rawCss,
            compiledCss,
            input.payload.colorSchemePolicy,
            bgmJson,
            finalVisibility,
            robots ? 1 : 0,
            initialPublishedAt,
            nowIso,
            nowIso,
            folioListed ? 1 : 0,
            folioStatus,
            draftOwner,
          ],
        });
      } else {
        const updated = await tx.execute({
          sql: `UPDATE works
                   SET slug = ?, title = ?, subtitle_hook = ?, motif_tag = ?,
                       structure_mode = ?, toc_json = ?, content_html = ?, content_doc_json = ?,
                       sidenotes_json = ?, word_count = ?, layout_preset = ?,
                       typography_config_json = ?, raw_custom_css = ?, compiled_scoped_css = ?,
                       color_scheme_policy = ?, bgm_meta_json=?,visibility = ?, allow_robots_index = ?,
                       needs_search_reindex = 1, version = ?, initial_published_at = ?,
                       content_updated_at = ?, folio_listed = ?, folio_status = ?, draft_owner_user_id = ?
                 WHERE id = ? AND version = ?`,
          args: [
            input.workSlug,
            input.payload.title,
            input.payload.subtitleHook,
            input.payload.motifTag,
            input.payload.structureMode,
            tocJson,
            contentHtml,
            contentDocJson,
            sidenotesJson,
            wordCount,
            input.payload.layoutPreset,
            typographyJson,
            rawCss,
            compiledCss,
            input.payload.colorSchemePolicy,
            bgmJson,
            finalVisibility,
            robots ? 1 : 0,
            nextVersion,
            initialPublishedAt,
            nowIso,
            folioListed ? 1 : 0,
            folioStatus,
            draftOwner,
            input.workId,
            current.version,
          ],
        });
        if (updated.rowsAffected === 0) {
          const fresh = await loadExistingWork(tx, input.workId);
          return worksWriteFailure("version_conflict", 409, fresh?.version ?? current.version);
        }
      }

      let persistedChapters:
        | Array<{
            readonly id: string;
            readonly slug: string;
            readonly title: string;
            readonly sortOrder: number;
            readonly visibility: "draft" | "published" | "members_only";
          }>
        | undefined;
      if (multi) {
        if (input.preparedChapters) persistedChapters = [];
        for (const ch of changes) {
          const chapterVis: "draft" | "published" | "members_only" =
            finalVisibility === "draft"
              ? ch.visibility
              : finalVisibility === "members_only" && ch.visibility === "published"
                ? "members_only"
                : ch.visibility;
          if (ch.incomingId && existingById.has(ch.incomingId)) {
            await tx.execute({
              sql: `UPDATE work_chapters
                       SET title = ?, sort_order = ?, content_html = ?, content_doc_json = ?,
                           sidenotes_json = ?, word_count = ?, version = version + 1,
                           visibility = ?, updated_at = ?
                     WHERE id = ? AND work_id = ?`,
              args: [
                ch.title,
                ch.sortOrder,
                ch.contentHtml,
                ch.contentDocJson,
                ch.sidenotesJson,
                ch.wordCount,
                chapterVis,
                nowIso,
                ch.incomingId,
                input.workId,
              ],
            });
            persistedChapters?.push({
              id: ch.incomingId,
              slug: ch.slug,
              title: ch.title,
              sortOrder: ch.sortOrder,
              visibility: chapterVis,
            });
          } else {
            const chapterId = randomUUID();
            await tx.execute({
              sql: `INSERT INTO work_chapters
                      (id, work_id, slug, title, sort_order, content_html, content_doc_json,
                       sidenotes_json, word_count, version, visibility, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
              args: [
                chapterId,
                input.workId,
                ch.slug,
                ch.title,
                ch.sortOrder,
                ch.contentHtml,
                ch.contentDocJson,
                ch.sidenotesJson,
                ch.wordCount,
                chapterVis,
                nowIso,
                nowIso,
              ],
            });
            persistedChapters?.push({
              id: chapterId,
              slug: ch.slug,
              title: ch.title,
              sortOrder: ch.sortOrder,
              visibility: chapterVis,
            });
          }
        }

        const removedIds = input.preparedChapters ? omitted.map((ch) => ch.id) : [];
        if (removedIds.length > 0 && actorIsOwner) {
          const placeholders = removedIds.map(() => "?").join(", ");
          await tx.execute({
            sql: `DELETE FROM notifications
                   WHERE target_type = 'bubble'
                     AND target_id IN (
                       SELECT id FROM margin_bubbles
                        WHERE target_type = 'work_chapter' AND target_id IN (${placeholders})
                     )`,
            args: removedIds,
          });
          await tx.execute({
            sql: `DELETE FROM margin_bubbles
                   WHERE target_type = 'work_chapter' AND target_id IN (${placeholders})`,
            args: removedIds,
          });
          await tx.execute({
            sql: `DELETE FROM search_documents_fts WHERE rowid IN (
                    SELECT rowid FROM search_documents
                     WHERE doc_type = 'work_chapter' AND entity_id IN (${placeholders})
                  )`,
            args: removedIds,
          });
          await tx.execute({
            sql: `DELETE FROM search_documents
                   WHERE doc_type = 'work_chapter' AND entity_id IN (${placeholders})`,
            args: removedIds,
          });
          await tx.execute({
            sql: `DELETE FROM work_chapters WHERE work_id = ? AND id IN (${placeholders})`,
            args: [input.workId, ...removedIds],
          });
        }
      }

      if (!multi && current?.structureMode === "multi_chapter")
        await clearChapterDocuments(tx, input.workId);
      await applyBylines(tx, input.workId, existingCredits, bylines, nowIso);
      await applySubmissions(tx, input.workId, submissions, nowIso);

      await tx.execute({
        sql: `INSERT INTO work_revisions
                (id, work_id, chapter_id, editor_user_id, snapshot_title, snapshot_html,
                 snapshot_raw_custom_css, snapshot_scoped_css, snapshot_sidenotes_json,
                 snapshot_typography_config_json, snapshot_doc_json, is_milestone,
                 change_note, created_at)
              VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [
          randomUUID(),
          input.workId,
          input.actorId,
          input.payload.title,
          contentHtml,
          rawCss,
          compiledCss,
          sidenotesJson,
          typographyJson,
          contentDocJson,
          input.payload.isMilestone ? 1 : 0,
          input.payload.changeNote,
          nowIso,
        ],
      });
      // Retention is keyed by (work_id, chapter_id): this whole-work publish path
      // only ever writes chapter_id IS NULL rows, so per-chapter revision history
      // written by chapter routes is pruned there with the same 30-row rule.
      await tx.execute({
        sql: `DELETE FROM work_revisions
               WHERE work_id = ?
                 AND chapter_id IS NULL
                 AND is_milestone = 0
                 AND id NOT IN (
                   SELECT id FROM work_revisions
                    WHERE work_id = ? AND chapter_id IS NULL AND is_milestone = 0
                    ORDER BY created_at DESC, id DESC
                    LIMIT ?
                 )`,
        args: [input.workId, input.workId, RETENTION_LIMIT],
      });

      await tx.execute({
        sql: "DELETE FROM work_drafts WHERE work_id = ? AND chapter_id IS NULL AND editor_user_id = ?",
        args: [input.workId, input.actorId],
      });

      // Commit both editing modes with the new IDs before the browser clears its recovery key.
      if (privateDraft) {
        const chapters = privateDraft.chapters.map((ch, i) => ({
          ...ch,
          ...persistedChapters?.[i],
        }));
        const index = privateDraft.chapters.findIndex(
          (ch) => ch.id === privateDraft.activeChapterId,
        );
        const doc = draftDocument(
          chapters,
          chapters[index]?.id ?? null,
          privateDraft.active.contentHtml,
          privateDraft.active.contentDocJson,
          privateDraft.structureMode,
          privateDraft.single,
          privateDraft.active.sidenotes,
          privateDraft.bgm,
        );
        await tx.execute({
          sql: "INSERT INTO work_drafts (id,work_id,chapter_id,editor_user_id,draft_title,draft_doc_json,draft_raw_css,draft_sidenotes_json,base_version,updated_at) VALUES (?,?,NULL,?,?,?,?,?,?,?)",
          args: [
            randomUUID(),
            input.workId,
            input.actorId,
            input.payload.title,
            doc,
            rawCss,
            JSON.stringify(privateDraft.active.sidenotes ?? []),
            nextVersion,
            nowIso,
          ],
        });
      }
      // The invalidation intent commits atomically with the work mutation.
      const pendingTags = await queueWorkWriteTagsInTransaction(
        tx,
        {
          workSlug: input.workSlug,
          authorSlugs: [
            ...new Set([...effectiveSlugs, ...[...existingCredits.values()].map((c) => c.slug)]),
          ],
          events,
        },
        now,
      );

      return {
        ok: true as const,
        workId: input.workId,
        workSlug: input.workSlug,
        authorSlugs: effectiveSlugs,
        events,
        result: {
          workSlug: input.workSlug,
          version: nextVersion,
          visibility: finalVisibility,
          isFirstEventSubmission,
          assignedOutOfComp,
          cssWarnings: input.cssWarnings,
          historicalNameMatches: bylines.historicalNameMatches,
          ...(persistedChapters !== undefined ? { chapters: persistedChapters } : {}),
        },
        cacheTags: pendingTags.requested,
      };
    });
  } catch (error) {
    if (isUniqueViolation(error, "works.slug")) {
      return worksWriteFailure("slug_taken", 409);
    }
    if (isUniqueViolation(error, "event_submissions")) {
      return worksWriteFailure("event_conflict", 409);
    }
    if (error instanceof PendingTagsCapacityError) {
      // The transaction rolled back; the route must report a retryable 503
      // rather than commit a write whose invalidation could not be queued.
      return worksWriteFailure("pending_tags_capacity", 503);
    }
    if (error instanceof PendingTagsRegistrationError) {
      return worksWriteFailure("pending_tags_registration_failed", 503);
    }
    throw error;
  }
}

export async function publishWork(
  client: LibsqlClient,
  params: PublishWorkParams,
): Promise<PublishWorkOutcome> {
  const payload = params.payload;
  if (
    payload.visibility !== "draft" &&
    !payload.authorSlugs.length &&
    !payload.newPenName &&
    !payload.bylines?.length
  ) {
    return worksWriteFailure("invalid_input", 400);
  }
  if (payload.title.trim().length === 0) return worksWriteFailure("invalid_input", 400);
  if (payload.motifTag.length > WORK_MOTIF_TAG_MAX_LENGTH) {
    return worksWriteFailure("invalid_input", 400);
  }
  const hasTrack = payload.trackSlug !== undefined && payload.trackSlug !== null;
  const hasEvent = payload.eventSlug !== undefined && payload.eventSlug !== null;
  if (payload.visibility !== "draft" && hasTrack && !hasEvent)
    return worksWriteFailure("invalid_input", 400);

  const existing =
    params.existingWorkId === null ? null : await loadExistingWork(client, params.existingWorkId);
  if (params.existingWorkId !== null && existing === null) {
    return worksWriteFailure("not_found", 404);
  }
  if (existing !== null && !(await manuscriptAccess(client, existing.id, params.actorId))) {
    return worksWriteFailure("forbidden", 403);
  }

  const slugDecision = await resolveTargetSlug(client, existing, payload);
  if (!slugDecision.ok) return slugDecision.failure;

  const workId = existing?.id ?? randomUUID();
  const buildSanitizedInput = (targetSlug: string): PublishDatabaseInput => {
    const sanitized = sanitizeWorkDocument(
      { html: payload.contentHtml, css: payload.rawCustomCss },
      {
        workId,
        workSlug: targetSlug,
        colorSchemePolicy: payload.colorSchemePolicy,
      },
    );
    let preparedChapters: PreparedChapter[] | null = null;

    if (
      payload.structureMode === "multi_chapter" &&
      payload.chapters &&
      payload.chapters.length > 0
    ) {
      preparedChapters = payload.chapters.map((ch, idx) => {
        const chSanitized = sanitizeWorkDocument(
          { html: ch.contentHtml, css: "" },
          {
            workId,
            workSlug: targetSlug,
            colorSchemePolicy: payload.colorSchemePolicy,
          },
        );
        return {
          incomingId: ch.id && !ch.id.startsWith("local-ch-") ? ch.id : null,
          requestedSlug: ch.slug ?? null,
          title: ch.title.trim() || `第 ${idx + 1} 章`,
          sortOrder: idx,
          contentHtml: chSanitized.html,
          contentDocJson: ch.contentDocJson,
          sidenotesJson: safeNotes(ch.sidenotesJson ?? "[]", targetSlug),
          wordCount: countWorkskinWords(chSanitized.html),
          visibility: ch.visibility,
        };
      });
    }
    return {
      actorId: params.actorId,
      workId,
      workSlug: targetSlug,
      existing,
      payload,
      contentHtml: sanitized.html,
      compiledCss: sanitized.css,
      wordCount: countWorkskinWords(sanitized.html),
      preparedChapters,
      cssWarnings: sanitized.warnings,
      now: params.now,
    };
  };

  let databaseInput = buildSanitizedInput(slugDecision.slug);

  if (existing !== null) {
    const core = await publishIntoDatabase(client, databaseInput);
    // Publish/edit flips `needs_search_reindex`; drain the index post-response so the
    // work is searchable immediately, with the cron pass as the durable fallback.
    if (core.ok) scheduleSearchReindex(client);
    return core;
  }

  // A derived slug is the only retryable UNIQUE collision: regenerate entropy
  // and rerun the whole transaction (the failed attempt rolled back).
  const explicitSlug = payload.slug !== undefined;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const candidateDecision =
      attempt === 0 ? slugDecision : await resolveTargetSlug(client, null, payload);
    if (!candidateDecision.ok) return candidateDecision.failure;
    if (attempt > 0) {
      databaseInput = buildSanitizedInput(candidateDecision.slug);
    }
    const core = await publishIntoDatabase(client, databaseInput);
    if (core.ok) {
      scheduleSearchReindex(client);
      return core;
    }
    if (core.code === "slug_taken" && !explicitSlug) continue;
    return core;
  }
  return worksWriteFailure("slug_taken", 409);
}
