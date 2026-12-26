/** Compatibility entry points for refreshing public search documents and cache tags. */
import { CACHE_TAGS, type CacheTag } from "@powlshaw/contracts";

import type { LibsqlClient } from "../../../../../packages/db/src/client";
import { buildSegmentedColumns, type SegmentedColumns } from "../../lib/server/search-segmenter.ts";
import { buildSearchExcerpt, searchBodyText } from "../../lib/server/search-text.ts";
import { rebuildReviewSearchDocument } from "../search/documents.ts";

type Executor = Pick<LibsqlClient, "execute">;

/**
 * Multi-row batches stay far below SQLite's 32766-variable ceiling
 * (5 parameters per document row, 5 per FTS row). A batch of 1000 rows
 * covers a 667-review event in one statement per table.
 */
const REVIEW_DOC_BATCH_ROWS = 1000;
const REVIEW_FTS_BATCH_ROWS = 1000;
const REVIEW_ID_CHUNK = 3000;

interface ReviewDocumentRow {
  readonly id: string;
  readonly body_markdown: string | null;
  readonly judge_display_name: string | null;
  readonly work_id: string | null;
  readonly work_title: string | null;
  readonly work_visibility: string | null;
}

interface PreparedReviewDocument {
  readonly rowid: number;
  readonly entityId: string;
  readonly relatedWorkId: string;
  readonly excerpt: string;
  readonly title: SegmentedColumns;
  readonly body: SegmentedColumns;
}

function chunked<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
}

function textValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/**
 * Preserve the canonical writer's insertion order and rowids for new documents.
 */
async function selectReviewIds(tx: Executor, workIds: readonly string[]): Promise<string[]> {
  const placeholders = workIds.map(() => "?").join(", ");
  const reviews = await tx.execute({
    sql: `SELECT r.id
            FROM reviews r
            JOIN event_submissions es ON es.id = r.submission_id
           WHERE es.work_id IN (${placeholders}) AND r.deleted_at IS NULL`,
    args: [...workIds],
  });
  return reviews.rows.map((row) => String(row["id"]));
}

async function loadReviewRows(
  tx: Executor,
  reviewIds: readonly string[],
): Promise<Map<string, ReviewDocumentRow>> {
  const rows = new Map<string, ReviewDocumentRow>();
  for (const chunk of chunked(reviewIds, REVIEW_ID_CHUNK)) {
    const placeholders = chunk.map(() => "?").join(", ");
    const result = await tx.execute({
      sql: `SELECT r.id, r.body_markdown, r.judge_display_name,
                   w.id AS work_id, w.title AS work_title, w.visibility AS work_visibility
              FROM reviews r
              LEFT JOIN event_submissions es ON es.id = r.submission_id
              LEFT JOIN works w ON w.id = es.work_id
             WHERE r.id IN (${placeholders})`,
      args: [...chunk],
    });
    for (const row of result.rows) {
      rows.set(textValue(row["id"]), {
        id: textValue(row["id"]),
        body_markdown: row["body_markdown"] as string | null,
        judge_display_name: row["judge_display_name"] as string | null,
        work_id: row["work_id"] as string | null,
        work_title: row["work_title"] as string | null,
        work_visibility: row["work_visibility"] as string | null,
      });
    }
  }
  return rows;
}

async function loadExistingRowids(
  tx: Executor,
  reviewIds: readonly string[],
): Promise<Map<string, number>> {
  const existing = new Map<string, number>();
  for (const chunk of chunked(reviewIds, REVIEW_ID_CHUNK)) {
    const placeholders = chunk.map(() => "?").join(", ");
    const result = await tx.execute({
      sql: `SELECT rowid, entity_id FROM search_documents
             WHERE doc_type = 'review' AND entity_id IN (${placeholders})`,
      args: [...chunk],
    });
    for (const row of result.rows) {
      existing.set(textValue(row["entity_id"]), Number(row["rowid"] ?? 0));
    }
  }
  return existing;
}

/**
 * Batch published reviews while preserving rowids, excerpts, FTS columns and timestamps.
 * The canonical writer handles missing or restricted works individually.
 */
export async function rebuildWorkReviewDocuments(
  tx: Executor,
  workIds: readonly string[],
  nowIso: string,
): Promise<void> {
  if (workIds.length === 0) return;
  const reviewIds = await selectReviewIds(tx, workIds);
  if (reviewIds.length === 0) return;
  const reviewRows = await loadReviewRows(tx, reviewIds);
  const existingRowids = await loadExistingRowids(tx, reviewIds);
  const maxRowResult = await tx.execute(
    "SELECT COALESCE(MAX(rowid), 0) AS max_rowid FROM search_documents",
  );
  let nextRowid = Number(maxRowResult.rows[0]?.["max_rowid"] ?? 0);

  const prepared: PreparedReviewDocument[] = [];
  const fallback: string[] = [];
  for (const reviewId of reviewIds) {
    const row = reviewRows.get(reviewId);
    if (row === undefined || row.work_id === null || row.work_visibility !== "published") {
      fallback.push(reviewId);
      continue;
    }
    let rowid = existingRowids.get(reviewId);
    if (rowid === undefined) {
      nextRowid += 1;
      rowid = nextRowid;
    }
    const bodyPlain = searchBodyText(textValue(row.body_markdown));
    prepared.push({
      rowid,
      entityId: reviewId,
      relatedWorkId: row.work_id,
      excerpt: buildSearchExcerpt(bodyPlain),
      title: buildSegmentedColumns(
        `${textValue(row.work_title)} ${textValue(row.judge_display_name)}`.trim(),
      ),
      body: buildSegmentedColumns(bodyPlain),
    });
  }

  for (const batch of chunked(prepared, REVIEW_DOC_BATCH_ROWS)) {
    const values = batch.map(() => "(?, 'review', ?, ?, 'public', 0, ?, ?)").join(", ");
    const args: (string | number)[] = [];
    for (const document of batch) {
      args.push(
        document.rowid,
        document.entityId,
        document.relatedWorkId,
        document.excerpt,
        nowIso,
      );
    }
    await tx.execute({
      sql: `INSERT INTO search_documents
              (rowid, doc_type, entity_id, related_work_id, visibility_scope,
               is_spoiler_zone, plain_excerpt_text, updated_at)
            VALUES ${values}
            ON CONFLICT(rowid) DO UPDATE SET
              related_work_id = excluded.related_work_id,
              visibility_scope = excluded.visibility_scope,
              is_spoiler_zone = excluded.is_spoiler_zone,
              plain_excerpt_text = excluded.plain_excerpt_text,
              updated_at = excluded.updated_at`,
      args,
    });
  }

  const rowids = prepared.map((document) => document.rowid);
  for (const chunk of chunked(rowids, REVIEW_FTS_BATCH_ROWS)) {
    await tx.execute({
      sql: `DELETE FROM search_documents_fts WHERE rowid IN (${chunk.map(() => "?").join(", ")})`,
      args: [...chunk],
    });
  }
  for (const batch of chunked(prepared, REVIEW_FTS_BATCH_ROWS)) {
    const values = batch.map(() => "(?, ?, ?, ?, ?)").join(", ");
    const args: (string | number)[] = [];
    for (const document of batch) {
      args.push(
        document.rowid,
        document.title.segTokens,
        document.title.bigramTokens,
        document.body.segTokens,
        document.body.bigramTokens,
      );
    }
    await tx.execute({
      sql: `INSERT INTO search_documents_fts
              (rowid, title_seg_tokens, title_bigram_tokens, body_seg_tokens, body_bigram_tokens)
            VALUES ${values}`,
      args,
    });
  }

  for (const reviewId of fallback) {
    await rebuildReviewSearchDocument(tx, reviewId, nowIso);
  }
}

/** Legacy event transitions must never publish works. */
export const releaseEventSealsInTransaction: (
  tx: Executor,
  eventId: string,
  nowIso: string,
) => Promise<string[]> = async () => [];

export interface RevealWorkResult {
  readonly ok: true;
  readonly workId: string;
  readonly workSlug: string;
  readonly published: boolean;
  readonly creditsRevealed: number;
  readonly askboxItemsPublished: number;
  readonly cacheTags: CacheTag[];
}

export type RevealWorkFailureCode = "not_found" | "not_public" | "not_submitted";

export interface RevealWorkFailure {
  readonly ok: false;
  readonly code: RevealWorkFailureCode;
}

export type RevealWorkOutcome = RevealWorkResult | RevealWorkFailure;

const ONE_PUBLIC_WORK = "SELECT id FROM works WHERE id = ? AND visibility = 'published'";
const PUBLIC_EVENT_WORKS = `SELECT w.id FROM event_submissions es JOIN works w ON w.id = es.work_id
                             JOIN events e ON e.id = es.event_id AND e.taken_down_at IS NULL
                             WHERE es.event_id = ? AND es.advancement_status <> 'withdrawn'
                               AND w.visibility = 'published'`;

async function reindexPublishedScope(
  tx: Executor,
  workScope: typeof ONE_PUBLIC_WORK | typeof PUBLIC_EVENT_WORKS,
  scopeRef: string,
  nowIso: string = new Date().toISOString(),
): Promise<{
  revealedWorks: number;
  cacheTags: CacheTag[];
}> {
  const works = await tx.execute({
    sql: `UPDATE works SET needs_search_reindex = 1 WHERE id IN (${workScope}) RETURNING id, slug`,
    args: [scopeRef],
  });
  if (works.rows.length === 0) {
    return { revealedWorks: 0, cacheTags: [] };
  }
  await rebuildWorkReviewDocuments(
    tx,
    works.rows.map((row) => String(row["id"])),
    nowIso,
  );

  const authors = await tx.execute({
    sql: `SELECT DISTINCT a.slug FROM work_authors wa JOIN authors a ON a.id = wa.author_id
           WHERE wa.work_id IN (${workScope})`,
    args: [scopeRef],
  });
  const events = await tx.execute({
    sql: `SELECT DISTINCT e.slug, e.id
            FROM event_submissions es JOIN events e ON e.id = es.event_id
           WHERE es.work_id IN (${workScope})`,
    args: [scopeRef],
  });
  const cacheTags = new Set<CacheTag>([
    CACHE_TAGS.feed(),
    CACHE_TAGS.searchFacets(),
    CACHE_TAGS.wander(),
    CACHE_TAGS.home(),
    CACHE_TAGS.reviewsIndex(),
    CACHE_TAGS.eventsIndex(),
    CACHE_TAGS.salon(),
    CACHE_TAGS.salon("folios"),
  ]);
  for (const row of works.rows) cacheTags.add(CACHE_TAGS.work(String(row["slug"])));
  for (const row of authors.rows) cacheTags.add(CACHE_TAGS.author(String(row["slug"])));
  for (const row of events.rows) {
    cacheTags.add(CACHE_TAGS.event(String(row["slug"])));
    cacheTags.add(CACHE_TAGS.reviews(String(row["id"])));
  }
  return {
    revealedWorks: works.rows.length,
    cacheTags: [...cacheTags],
  };
}

/** Fixed number of SQL statements regardless of the number of submissions. */
export async function revealEventCreditsInTransaction(
  tx: Executor,
  eventId: string,
): Promise<{ revealedWorks: number; cacheTags: CacheTag[] }> {
  return reindexPublishedScope(tx, PUBLIC_EVENT_WORKS, eventId);
}

export async function revealWorkCreditsInTransaction(
  tx: Executor,
  workId: string,
  options: { readonly eventId?: string } = {},
): Promise<RevealWorkOutcome> {
  const workResult = await tx.execute({
    sql: "SELECT slug, visibility FROM works WHERE id = ? LIMIT 1",
    args: [workId],
  });
  const work = workResult.rows[0];
  if (work === undefined) return { ok: false, code: "not_found" };
  if (work["visibility"] !== "published") return { ok: false, code: "not_public" };

  if (options.eventId !== undefined) {
    const submission = await tx.execute({
      sql: `SELECT 1 FROM event_submissions es JOIN events e ON e.id = es.event_id
             WHERE es.event_id = ? AND es.work_id = ? AND es.advancement_status <> 'withdrawn' AND e.taken_down_at IS NULL LIMIT 1`,
      args: [options.eventId, workId],
    });
    if (submission.rows.length === 0) return { ok: false, code: "not_submitted" };
  }

  const { cacheTags } = await reindexPublishedScope(tx, ONE_PUBLIC_WORK, workId);
  return {
    ok: true,
    workId,
    workSlug: String(work["slug"]),
    published: true,
    creditsRevealed: 0,
    askboxItemsPublished: 0,
    cacheTags,
  };
}
