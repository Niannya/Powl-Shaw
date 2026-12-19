/** D76. In one transaction deliver each deadline once and drain pending FTS. */
import { cacheTag, type CacheTag } from "@powlshaw/contracts";

import { withWriteTransaction } from "../auth/identity.ts";
import { mergePendingTagsInTransaction } from "../cache/pending-tags.ts";
import {
  clearChapterDocuments,
  rebuildWorkChapterSearchDocument,
  rebuildWorkSearchDocument,
} from "../search/documents.ts";
import type { LibsqlClient } from "../db/index.ts";
import { eventDeadlineReached } from "./visibility.ts";

export const CRON_NOTIFIED_WRITING_REMINDER = 1;
export const CRON_NOTIFIED_REVIEW_REMINDER = 2;

export interface EventsTickResult {
  readonly ok: true;
  readonly writingReminders: number;
  readonly reviewReminders: number;
  /** Retained for response compatibility; time never discloses a work now. */
  readonly releasedSealedWorks: number;
  readonly reindexedWorks: number;
  readonly cacheTags: readonly CacheTag[];
}

interface TickRow {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly writing_deadline_at: string | null;
  readonly review_deadline_at: string | null;
  readonly cron_notified_flags: number;
}

function numberValue(value: unknown): number {
  return typeof value === "number" ? value : Number(value ?? 0);
}

interface ReindexWorkRow {
  readonly structure_mode: string;
  readonly id: string;
  readonly slug: string;
}

/**
 * Batched FTS5 rebuild for every work whose `needs_search_reindex` flag is set.
 * Exported so the reveal Server Action can schedule an `after()` drain and the
 * cron route can use the exact same SQL path as a fallback.
 */
export async function reindexPendingWorksInTransaction(
  tx: Pick<LibsqlClient, "execute">,
  nowIso: string,
  limit: number,
): Promise<{ reindexedWorks: number; cacheTags: string[] }> {
  const stale = await tx.execute({
    sql: `SELECT w.id, w.slug,w.structure_mode
            FROM works w
           WHERE w.needs_search_reindex = 1
           ORDER BY w.content_updated_at ASC
           LIMIT ?`,
    args: [limit],
  });
  const cacheTags: string[] = [];
  let reindexedWorks = 0;
  for (const raw of stale.rows) {
    const work = raw as unknown as ReindexWorkRow;
    await rebuildWorkSearchDocument(tx, work.id, nowIso);
    // Chapters follow their parent: the same stale bit rebuilds (or deletes) each
    // chapter document so a reveal/narrow/withdraw never leaves a chapter title or
    // body behind that the work row no longer allows.
    if (work.structure_mode !== "multi_chapter") await clearChapterDocuments(tx, work.id);
    else {
      const chapters = await tx.execute({
        sql: "SELECT id FROM work_chapters WHERE work_id = ?",
        args: [work.id],
      });
      for (const chapter of chapters.rows) {
        await rebuildWorkChapterSearchDocument(tx, String(chapter["id"]), nowIso);
      }
    }
    await tx.execute({
      sql: "UPDATE works SET needs_search_reindex = 0 WHERE id = ?",
      args: [work.id],
    });
    reindexedWorks += 1;
    cacheTags.push(
      cacheTag.work(work.slug),
      cacheTag.searchFacets(),
      cacheTag.home(),
      cacheTag.feed(),
    );
  }
  return { reindexedWorks, cacheTags };
}

const REINDEX_CHUNK_SIZE = 5;

/** Standalone drain used by `after()`; never called on a read path. */
export async function reindexPendingWorks(
  client: LibsqlClient,
  options: { readonly now?: Date; readonly limit?: number } = {},
): Promise<{ ok: true; reindexedWorks: number; cacheTags: readonly string[] }> {
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();
  const limit = Math.max(1, Math.min(options.limit ?? 200, 500));
  let totalReindexed = 0;
  const requestedTags = new Set<string>();
  while (totalReindexed < limit) {
    const chunkLimit = Math.min(REINDEX_CHUNK_SIZE, limit - totalReindexed);
    const outcome = await withWriteTransaction(client, async (tx) => {
      const drained = await reindexPendingWorksInTransaction(tx, nowIso, chunkLimit);
      if (drained.reindexedWorks === 0) {
        return { reindexedWorks: 0, cacheTags: [] as string[] };
      }
      const merge = await mergePendingTagsInTransaction(tx, [...new Set(drained.cacheTags)], now);
      return { reindexedWorks: drained.reindexedWorks, cacheTags: merge.requested };
    });
    if (outcome.reindexedWorks === 0) break;
    totalReindexed += outcome.reindexedWorks;
    for (const tag of outcome.cacheTags) requestedTags.add(tag);
    if (outcome.reindexedWorks < chunkLimit) break;
  }
  return { ok: true, reindexedWorks: totalReindexed, cacheTags: [...requestedTags] };
}

// The recipient set never enters a DTO. A single INSERT deduplicates overlapping roles.
// A deadline edit resets only its own bit, and the flag is committed with the messages.
async function sendDeadlineReminder(
  tx: Pick<LibsqlClient, "execute">,
  event: TickRow,
  phase: "writing" | "review",
  nowIso: string,
) {
  const participants =
    phase === "writing"
      ? `
    SELECT a.claimed_by_user_id FROM event_submissions es
      JOIN work_authors wa ON wa.work_id = es.work_id
      JOIN authors a ON a.id = wa.author_id
     WHERE es.event_id = ? AND es.advancement_status <> 'withdrawn'`
      : `
    SELECT user_id FROM event_judges
     WHERE event_id = ? AND trim(judge_persona_alias) <> ''
    UNION
    SELECT reviewer_user_id FROM reviews
     WHERE event_id = ? AND deleted_at IS NULL`;
  await tx.execute({
    sql: `INSERT INTO notifications
            (id, recipient_user_id, type, actor_display, target_type, target_id,
             target_url, excerpt, created_at)
          SELECT lower(hex(randomblob(16))), u.id, 'event_deadline_reminder', ?, 'event', ?, ?, ?, ?
            FROM users u
           WHERE u.is_active = 1 AND u.status = 'active' AND (
              u.role = 'admin' OR u.id IN (
                SELECT user_id FROM user_grants WHERE grant_key = 'events'
                UNION ${participants}
              )
           )`,
    args: [
      event.title,
      event.id,
      `/${phase === "writing" ? "events" : "reviews"}/${encodeURIComponent(event.slug)}`,
      phase === "writing" ? "已到写作截止时间。" : "已到评议截止时间。",
      nowIso,
      event.id,
      ...(phase === "review" ? [event.id] : []),
    ],
  });
}

export async function runEventsTick(
  client: LibsqlClient,
  options: { readonly now?: Date; readonly reindexLimit?: number } = {},
): Promise<EventsTickResult> {
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();
  const reindexLimit = Math.max(1, Math.min(options.reindexLimit ?? 50, 500));

  const outcome = await withWriteTransaction(client, async (tx) => {
    const tags: string[] = [];
    let writingReminders = 0;
    let reviewReminders = 0;
    const releasedSealedWorks = 0;
    let reindexedWorks = 0;

    const events = await tx.execute({
      sql: `SELECT id, slug, title, writing_deadline_at, review_deadline_at, cron_notified_flags
              FROM events
             WHERE taken_down_at IS NULL AND status <> 'archived' AND (
               (writing_deadline_at IS NOT NULL AND (cron_notified_flags & 1) = 0) OR
               (review_deadline_at IS NOT NULL AND (cron_notified_flags & 2) = 0)
             )
             ORDER BY sort_order ASC, created_at ASC`,
    });
    for (const raw of events.rows) {
      const event = raw as unknown as TickRow;
      const flags = numberValue(event.cron_notified_flags);
      let nextFlags = flags;

      if (
        eventDeadlineReached(event.writing_deadline_at, now) &&
        (flags & CRON_NOTIFIED_WRITING_REMINDER) === 0
      ) {
        nextFlags |= CRON_NOTIFIED_WRITING_REMINDER;
        await sendDeadlineReminder(tx, event, "writing", nowIso);
        writingReminders += 1;
        tags.push(cacheTag.event(event.slug));
      }

      if (
        eventDeadlineReached(event.review_deadline_at, now) &&
        (flags & CRON_NOTIFIED_REVIEW_REMINDER) === 0
      ) {
        nextFlags |= CRON_NOTIFIED_REVIEW_REMINDER;
        await sendDeadlineReminder(tx, event, "review", nowIso);
        reviewReminders += 1;
        tags.push(cacheTag.event(event.slug));
      }

      // Time never discloses a work: releasing the body or the bylines is an
      // explicit per-work admin/owner action (`setWorkDisclosure`).

      if (nextFlags !== flags) {
        await tx.execute({
          sql: "UPDATE events SET cron_notified_flags = ? WHERE id = ?",
          args: [nextFlags, event.id],
        });
      }
    }

    const reindex = await reindexPendingWorksInTransaction(tx, nowIso, reindexLimit);
    reindexedWorks += reindex.reindexedWorks;
    tags.push(...reindex.cacheTags);

    const merge = await mergePendingTagsInTransaction(tx, [...new Set(tags)], now);
    return {
      writingReminders,
      reviewReminders,
      releasedSealedWorks,
      reindexedWorks,
      cacheTags: merge.requested,
    };
  });

  return { ok: true, ...outcome };
}
