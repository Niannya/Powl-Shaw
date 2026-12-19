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

import { countWorkskinWords, sanitizeWorkDocument } from "../../lib/server/workskin-sandbox.ts";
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
  readonly tocJson: string;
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
    sql: `SELECT id, slug, visibility, version, initial_published_at, sidenotes_json,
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

      if (input.payload.structureMode === "multi_chapter") {
        if (input.preparedChapters !== null) {
          if (input.payload.visibility !== "draft") {
            const liveChapterCount = input.preparedChapters.filter((ch) =>
              input.payload.visibility === "members_only"
                ? ch.visibility === "published" || ch.visibility === "members_only"
                : ch.visibility === "published",
            ).length;
            if (liveChapterCount === 0) {
              return worksWriteFailure("chapters_required", 400);
            }
          }
        } else if (input.payload.visibility !== "draft") {
          if (current === null) return worksWriteFailure("chapters_required", 400);
          const chapterResult = await tx.execute({
            sql: `SELECT COUNT(*) AS count FROM work_chapters
                   WHERE work_id = ? AND visibility IN ('published', 'members_only')`,
            args: [input.workId],
          });
          if (readNumber(chapterResult.rows[0]?.["count"]) === 0) {
            return worksWriteFailure("chapters_required", 400);
          }
        }
      }

      const submissions = await planSubmissions(
        tx,
        input.workId,
        input.actorId,
        input.payload,
        seal || existingCredits.some((c) => c.hidden),
      );
      if (!("events" in submissions)) return submissions;
      const isFirstEventSubmission = submissions.add.length > 0;
      const { events, assignedOutOfComp } = submissions;
      const finalVisibility = seal ? "submitted_sealed" : input.payload.visibility;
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
      const sidenotesJson = current?.sidenotesJson ?? "[]";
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
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, '[]', NULL,
                        ?, ?, 1, 1, ?, ?, ?, ?, ?, ?)`,
          args: [
            input.workId,
            input.workSlug,
            input.payload.title,
            input.payload.subtitleHook,
            input.payload.motifTag,
            input.payload.structureMode,
            input.tocJson,
            input.contentHtml,
            input.payload.contentDocJson,
            sidenotesJson,
            input.wordCount,
            input.payload.layoutPreset,
            typographyJson,
            rawCss,
            compiledCss,
            input.payload.colorSchemePolicy,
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
                       color_scheme_policy = ?, visibility = ?, allow_robots_index = ?,
                       needs_search_reindex = 1, version = ?, initial_published_at = ?,
                       content_updated_at = ?, folio_listed = ?, folio_status = ?, draft_owner_user_id = ?
                 WHERE id = ? AND version = ?`,
          args: [
            input.workSlug,
            input.payload.title,
            input.payload.subtitleHook,
            input.payload.motifTag,
            input.payload.structureMode,
            input.tocJson,
            input.contentHtml,
            input.payload.contentDocJson,
            sidenotesJson,
            input.wordCount,
            input.payload.layoutPreset,
            typographyJson,
            rawCss,
            compiledCss,
            input.payload.colorSchemePolicy,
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
      if (input.payload.structureMode === "multi_chapter" && input.preparedChapters !== null) {
        const existingChRows = await tx.execute({
          sql: "SELECT id, slug, title, word_count, visibility FROM work_chapters WHERE work_id = ? ORDER BY sort_order ASC, id ASC",
          args: [input.workId],
        });
        const existingById = new Map(
          existingChRows.rows.map((r) => [readString(r["id"]), readString(r["slug"])]),
        );
        const existingMetaById = new Map(
          existingChRows.rows.map((r) => [
            readString(r["id"]),
            {
              slug: readString(r["slug"]),
              title: readString(r["title"]),
              wordCount: Number(r["word_count"] ?? 0),
              visibility: readString(r["visibility"]),
            },
          ]),
        );
        const usedSlugs = new Set<string>();
        const keptIds: string[] = [];
        persistedChapters = [];
        const tocEntries: Array<{
          id: string;
          chapterSlug: string;
          title: string;
          level: number;
          wordCount: number;
        }> = [];

        for (const ch of input.preparedChapters) {
          const matchedSlug = ch.incomingId ? existingById.get(ch.incomingId) : undefined;
          const chapterVis: "draft" | "published" | "members_only" =
            finalVisibility === "draft"
              ? ch.visibility
              : finalVisibility === "members_only" && ch.visibility === "published"
                ? "members_only"
                : ch.visibility;
          if (matchedSlug !== undefined && ch.incomingId) {
            usedSlugs.add(matchedSlug);
            keptIds.push(ch.incomingId);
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
            persistedChapters.push({
              id: ch.incomingId,
              slug: matchedSlug,
              title: ch.title,
              sortOrder: ch.sortOrder,
              visibility: chapterVis,
            });
            if (chapterVis !== "draft") {
              tocEntries.push({
                id: `toc-${matchedSlug}`,
                chapterSlug: matchedSlug,
                title: ch.title,
                level: 1,
                wordCount: ch.wordCount,
              });
            }
          } else {
            const chapterId = randomUUID();
            const baseSlug =
              ch.requestedSlug && /^[a-z0-9-]+$/u.test(ch.requestedSlug)
                ? ch.requestedSlug
                : `chapter-${ch.sortOrder + 1}`;
            let finalSlug = baseSlug;
            let suffix = 2;
            while (usedSlugs.has(finalSlug) || [...existingById.values()].includes(finalSlug)) {
              finalSlug = `${baseSlug}-${suffix}`;
              suffix += 1;
            }
            usedSlugs.add(finalSlug);
            keptIds.push(chapterId);
            await tx.execute({
              sql: `INSERT INTO work_chapters
                      (id, work_id, slug, title, sort_order, content_html, content_doc_json,
                       sidenotes_json, word_count, version, visibility, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
              args: [
                chapterId,
                input.workId,
                finalSlug,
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
            persistedChapters.push({
              id: chapterId,
              slug: finalSlug,
              title: ch.title,
              sortOrder: ch.sortOrder,
              visibility: chapterVis,
            });
            if (chapterVis !== "draft") {
              tocEntries.push({
                id: `toc-${finalSlug}`,
                chapterSlug: finalSlug,
                title: ch.title,
                level: 1,
                wordCount: ch.wordCount,
              });
            }
          }
        }

        const removedIds = [...existingById.keys()].filter((id) => !keptIds.includes(id));
        if (removedIds.length > 0 && actorIsOwner) {
          const placeholders = removedIds.map(() => "?").join(", ");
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
        } else if (removedIds.length > 0 && !actorIsOwner) {
          // Non-owner editors cannot delete chapters; keep untouched chapters in toc_json so DB and TOC stay aligned.
          for (const preservedId of removedIds) {
            const preserved = existingMetaById.get(preservedId);
            if (preserved && preserved.visibility !== "draft") {
              tocEntries.push({
                id: `toc-${preserved.slug}`,
                chapterSlug: preserved.slug,
                title: preserved.title,
                level: 1,
                wordCount: preserved.wordCount,
              });
            }
          }
        }
        await tx.execute({
          sql: "UPDATE works SET toc_json = ? WHERE id = ?",
          args: [JSON.stringify(tocEntries), input.workId],
        });
      }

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
          input.contentHtml,
          rawCss,
          compiledCss,
          sidenotesJson,
          typographyJson,
          input.payload.contentDocJson,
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
    let effectiveContentHtml = sanitized.html;
    let effectiveWordCount = countWorkskinWords(sanitized.html);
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
          sidenotesJson: ch.sidenotesJson ?? "[]",
          wordCount: countWorkskinWords(chSanitized.html),
          visibility: ch.visibility,
        };
      });
      const liveChapters = preparedChapters.filter((ch) => ch.visibility !== "draft");
      const countedChapters = liveChapters.length > 0 ? liveChapters : preparedChapters;
      effectiveWordCount = countedChapters.reduce((sum, ch) => sum + ch.wordCount, 0);
      effectiveContentHtml = countedChapters[0]?.contentHtml ?? sanitized.html;
    }
    return {
      actorId: params.actorId,
      workId,
      workSlug: targetSlug,
      existing,
      payload,
      contentHtml: effectiveContentHtml,
      compiledCss: sanitized.css,
      wordCount: effectiveWordCount,
      tocJson: "[]",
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
