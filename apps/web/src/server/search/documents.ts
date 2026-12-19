/**
 * 01 §5.5 / §4 R7 — the single writer for the `search_documents` projection.
 *
 * `search_documents.rowid` is the FTS5 rowid, so every document write must
 * create/update both rows in lockstep. Each producer below reads the entity's
 * own row, maps its visibility onto the query-side scope vocabulary, derives
 * the body from the canonical extractor (`searchBodyText`) and the 200-char
 * excerpt (`buildSearchExcerpt`), then converges document + FTS. Deleting the
 * document is the convergence for every state the public search may not show
 * (draft, pending review, taken_down, soft-deleted). A sealed (`submitted_sealed`)
 * entry is the one exception: spec 01 §R7 requires it to stay indexed with only
 * the author's `stage_alias_code`, never the real title or body, until the reveal
 * transaction rebuilds it.
 *
 * Call sites own their transaction; these functions only execute SQL on the
 * passed executor.
 */
import { buildSegmentedColumns } from "../../lib/server/search-segmenter.ts";
import { buildSearchExcerpt, searchBodyText } from "../../lib/server/search-text.ts";

export type SearchDocType =
  "work" | "work_chapter" | "review" | "essay" | "lore" | "salon" | "book_chapter";

export type SearchVisibilityScope = "public" | "members_only";

export interface SearchDocumentWriter {
  execute(query: string | { sql: string; args?: readonly (string | number | null)[] }): Promise<{
    rows: readonly Record<string, unknown>[];
    rowsAffected?: number;
  }>;
}

export interface SearchDocumentInput {
  readonly docType: SearchDocType;
  readonly entityId: string;
  readonly relatedWorkId: string | null;
  readonly visibilityScope: SearchVisibilityScope;
  readonly isSpoilerZone: boolean;
  readonly titleText: string;
  readonly bodyPlain: string;
  readonly nowIso: string;
}

function numberValue(value: unknown): number {
  return typeof value === "number" ? value : Number(value ?? 0);
}

function textValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** Keep dormant chapter rows for the author, but remove both index layers. */
export async function clearChapterDocuments(writer: SearchDocumentWriter, workId: string) {
  const filter =
    "doc_type='work_chapter' AND (related_work_id=? OR entity_id IN (SELECT id FROM work_chapters WHERE work_id=?))";
  const args = [workId, workId];
  await writer.execute({
    sql: `DELETE FROM search_documents_fts WHERE rowid IN (SELECT rowid FROM search_documents WHERE ${filter})`,
    args,
  });
  await writer.execute({ sql: `DELETE FROM search_documents WHERE ${filter}`, args });
}

/** Deletes both the document row and its FTS row; a no-op is fine. */
export async function deleteSearchDocument(
  writer: SearchDocumentWriter,
  docType: SearchDocType,
  entityId: string,
): Promise<void> {
  const existing = await writer.execute({
    sql: "SELECT rowid FROM search_documents WHERE doc_type = ? AND entity_id = ? LIMIT 1",
    args: [docType, entityId],
  });
  const rowid = numberValue(existing.rows[0]?.["rowid"]);
  if (rowid === 0) return;
  await writer.execute({ sql: "DELETE FROM search_documents_fts WHERE rowid = ?", args: [rowid] });
  await writer.execute({ sql: "DELETE FROM search_documents WHERE rowid = ?", args: [rowid] });
}

/**
 * Converges one document onto the canonical dual-column shape. `input === null`
 * deletes the document; the caller decides readability.
 */
export async function upsertSearchDocument(
  writer: SearchDocumentWriter,
  input: SearchDocumentInput | null,
  docType: SearchDocType,
  entityId: string,
): Promise<void> {
  if (input === null) {
    await deleteSearchDocument(writer, docType, entityId);
    return;
  }
  const title = buildSegmentedColumns(input.titleText.trim());
  const body = buildSegmentedColumns(input.bodyPlain);
  const excerpt = buildSearchExcerpt(input.bodyPlain);
  const existing = await writer.execute({
    sql: "SELECT rowid FROM search_documents WHERE doc_type = ? AND entity_id = ? LIMIT 1",
    args: [input.docType, input.entityId],
  });
  let rowid = numberValue(existing.rows[0]?.["rowid"]);
  if (rowid === 0) {
    await writer.execute({
      sql: `INSERT INTO search_documents
              (doc_type, entity_id, related_work_id, visibility_scope, is_spoiler_zone,
               plain_excerpt_text, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)`,
      args: [
        input.docType,
        input.entityId,
        input.relatedWorkId,
        input.visibilityScope,
        input.isSpoilerZone ? 1 : 0,
        excerpt,
        input.nowIso,
      ],
    });
    const inserted = await writer.execute({
      sql: "SELECT rowid FROM search_documents WHERE doc_type = ? AND entity_id = ? LIMIT 1",
      args: [input.docType, input.entityId],
    });
    rowid = numberValue(inserted.rows[0]?.["rowid"]);
    if (rowid === 0) return;
  } else {
    await writer.execute({
      sql: `UPDATE search_documents
               SET related_work_id = ?, visibility_scope = ?, is_spoiler_zone = ?,
                   plain_excerpt_text = ?, updated_at = ?
             WHERE rowid = ?`,
      args: [
        input.relatedWorkId,
        input.visibilityScope,
        input.isSpoilerZone ? 1 : 0,
        excerpt,
        input.nowIso,
        rowid,
      ],
    });
  }
  await writer.execute({ sql: "DELETE FROM search_documents_fts WHERE rowid = ?", args: [rowid] });
  await writer.execute({
    sql: `INSERT INTO search_documents_fts
            (rowid, title_seg_tokens, title_bigram_tokens, body_seg_tokens, body_bigram_tokens)
          VALUES (?, ?, ?, ?, ?)`,
    args: [rowid, title.segTokens, title.bigramTokens, body.segTokens, body.bigramTokens],
  });
}

function scopeForVisibility(visibility: string): SearchVisibilityScope | null {
  if (visibility === "published" || visibility === "public") return "public";
  if (visibility === "members_only") return "members_only";
  return null;
}

/**
 * 04 §5.2 / 01 §R7 — the single blind identity string a sealed work may expose.
 * Coauthors share one code, so the first non-empty row is authoritative; a
 * legacy work without one has nothing indexable while sealed.
 */
async function loadStageAlias(writer: SearchDocumentWriter, workId: string): Promise<string> {
  const result = await writer.execute({
    sql: `SELECT stage_alias_code FROM work_authors
           WHERE work_id = ? AND stage_alias_code IS NOT NULL AND stage_alias_code <> ''
           ORDER BY sort_order ASC, id ASC
           LIMIT 1`,
    args: [workId],
  });
  return textValue(result.rows[0]?.["stage_alias_code"]);
}

interface WorkRow {
  readonly id: string;
  readonly title: string;
  readonly subtitle_hook: string | null;
  readonly content_html: string | null;
  readonly visibility: string;
}

/** Rebuilds the `work` document (cron reindex and import share this path). */
export async function rebuildWorkSearchDocument(
  writer: SearchDocumentWriter,
  workId: string,
  nowIso: string,
): Promise<void> {
  const result = await writer.execute({
    sql: `SELECT id, title, subtitle_hook, content_html, visibility FROM works WHERE id = ? LIMIT 1`,
    args: [workId],
  });
  const row = result.rows[0];
  if (row === undefined) {
    await deleteSearchDocument(writer, "work", workId);
    return;
  }
  const work = row as unknown as WorkRow;
  if (work.visibility === "submitted_sealed") {
    // Spec 01 §R7: unrevealed works index only the stage alias (title and body are
    // withheld), so the doc exists without leaking the work identity.
    const alias = await loadStageAlias(writer, workId);
    if (alias.length === 0) {
      await deleteSearchDocument(writer, "work", workId);
      return;
    }
    await upsertSearchDocument(
      writer,
      {
        docType: "work",
        entityId: work.id,
        relatedWorkId: null,
        visibilityScope: "public",
        isSpoilerZone: false,
        titleText: alias,
        bodyPlain: "",
        nowIso,
      },
      "work",
      workId,
    );
    return;
  }
  const scope = scopeForVisibility(work.visibility);
  if (scope === null) {
    await deleteSearchDocument(writer, "work", workId);
    return;
  }
  const bodyPlain = searchBodyText(textValue(work.content_html));
  await upsertSearchDocument(
    writer,
    {
      docType: "work",
      entityId: work.id,
      relatedWorkId: null,
      visibilityScope: scope,
      isSpoilerZone: false,
      titleText: `${textValue(work.title)} ${textValue(work.subtitle_hook)}`,
      bodyPlain,
      nowIso,
    },
    "work",
    workId,
  );
}

interface WorkChapterRow {
  readonly id: string;
  readonly title: string;
  readonly content_html: string | null;
  readonly visibility: string;
  readonly work_id: string | null;
  readonly work_title: string | null;
  readonly work_visibility: string | null;
  readonly stage_alias: string | null;
}

/**
 * Rebuilds one `work_chapter` document. Chapters follow their parent work: a
 * withdrawn/drafted work owns no chapter docs, a members-only chapter narrows to
 * `members_only`, and a sealed work keeps only the shared stage alias (spec 01 §R7).
 */
export async function rebuildWorkChapterSearchDocument(
  writer: SearchDocumentWriter,
  chapterId: string,
  nowIso: string,
): Promise<void> {
  const result = await writer.execute({
    sql: `SELECT c.id, c.title, c.content_html, c.visibility,
                 w.id AS work_id, w.title AS work_title, w.visibility AS work_visibility,
                 (SELECT stage_alias_code FROM work_authors
                   WHERE work_id = w.id AND stage_alias_code IS NOT NULL
                     AND stage_alias_code <> ''
                   ORDER BY sort_order ASC, id ASC LIMIT 1) AS stage_alias
            FROM work_chapters c
            JOIN works w ON w.id = c.work_id AND w.structure_mode = 'multi_chapter'
           WHERE c.id = ?
           LIMIT 1`,
    args: [chapterId],
  });
  const row = result.rows[0];
  if (row === undefined) {
    await deleteSearchDocument(writer, "work_chapter", chapterId);
    return;
  }
  const chapter = row as unknown as WorkChapterRow;
  if (chapter.work_id === null) {
    await deleteSearchDocument(writer, "work_chapter", chapterId);
    return;
  }
  const workVisibility = textValue(chapter.work_visibility);
  if (workVisibility === "submitted_sealed") {
    const alias = textValue(chapter.stage_alias);
    if (alias.length === 0 || chapter.visibility === "draft") {
      await deleteSearchDocument(writer, "work_chapter", chapterId);
      return;
    }
    await upsertSearchDocument(
      writer,
      {
        docType: "work_chapter",
        entityId: chapter.id,
        relatedWorkId: chapter.work_id,
        visibilityScope: "public",
        isSpoilerZone: false,
        titleText: alias,
        bodyPlain: "",
        nowIso,
      },
      "work_chapter",
      chapterId,
    );
    return;
  }
  const scope = scopeForVisibility(chapter.visibility);
  if (scope === null || scopeForVisibility(workVisibility) === null) {
    await deleteSearchDocument(writer, "work_chapter", chapterId);
    return;
  }
  await upsertSearchDocument(
    writer,
    {
      docType: "work_chapter",
      entityId: chapter.id,
      relatedWorkId: chapter.work_id,
      visibilityScope: workVisibility === "members_only" ? "members_only" : scope,
      isSpoilerZone: false,
      titleText: `${textValue(chapter.work_title)} ${textValue(chapter.title)}`,
      bodyPlain: searchBodyText(textValue(chapter.content_html)),
      nowIso,
    },
    "work_chapter",
    chapterId,
  );
}

interface ReviewRow {
  readonly id: string;
  readonly body_markdown: string | null;
  readonly judge_display_name: string | null;
  readonly deleted_at: string | null;
  readonly work_id: string | null;
  readonly work_title: string | null;
  readonly work_visibility: string | null;
}

/**
 * Rebuilds one `review` document. Historical rows may have no submission;
 * they stay public. A review of a non-readable work is not searchable.
 */
export async function rebuildReviewSearchDocument(
  writer: SearchDocumentWriter,
  reviewId: string,
  nowIso: string,
): Promise<void> {
  const result = await writer.execute({
    sql: `SELECT r.id, r.body_markdown, r.judge_display_name, r.deleted_at,
                 w.id AS work_id, w.title AS work_title, w.visibility AS work_visibility
            FROM reviews r
            LEFT JOIN event_submissions s ON s.id = r.submission_id
            LEFT JOIN works w ON w.id = s.work_id
           WHERE r.id = ?
           LIMIT 1`,
    args: [reviewId],
  });
  const row = result.rows[0];
  if (row === undefined) {
    await deleteSearchDocument(writer, "review", reviewId);
    return;
  }
  const review = row as unknown as ReviewRow;
  if (review.deleted_at !== null && review.deleted_at !== "") {
    await deleteSearchDocument(writer, "review", reviewId);
    return;
  }
  const workVisibility = textValue(review.work_visibility);
  if (review.work_id !== null && workVisibility === "submitted_sealed") {
    // Spec 01 §R7: while sealed the review document carries only the stage alias;
    // `reveal.ts` rebuilds it with the real title once credits are revealed.
    const alias = await loadStageAlias(writer, review.work_id);
    if (alias.length === 0) {
      await deleteSearchDocument(writer, "review", reviewId);
      return;
    }
    await upsertSearchDocument(
      writer,
      {
        docType: "review",
        entityId: review.id,
        relatedWorkId: review.work_id,
        visibilityScope: "public",
        isSpoilerZone: false,
        titleText: alias,
        bodyPlain: searchBodyText(textValue(review.body_markdown)),
        nowIso,
      },
      "review",
      reviewId,
    );
    return;
  }
  const scope: SearchVisibilityScope | null =
    review.work_id === null ? "public" : scopeForVisibility(workVisibility);
  if (scope === null) {
    await deleteSearchDocument(writer, "review", reviewId);
    return;
  }
  await upsertSearchDocument(
    writer,
    {
      docType: "review",
      entityId: review.id,
      relatedWorkId: review.work_id,
      visibilityScope: scope,
      isSpoilerZone: false,
      titleText: `${textValue(review.work_title)} ${textValue(review.judge_display_name)}`,
      bodyPlain: searchBodyText(textValue(review.body_markdown)),
      nowIso,
    },
    "review",
    reviewId,
  );
}

interface EssayRow {
  readonly id: string;
  readonly title: string | null;
  readonly content_html: string | null;
  readonly visibility: string | null;
  readonly has_spoiler_warning: number | null;
  readonly max_spoiler_chapter_index: number | null;
  readonly book_id: string | null;
  readonly book_title: string | null;
  readonly book_status: string | null;
  readonly book_taken_down_at: string | null;
}

/** Rebuilds one reading-room `essay` document (gated to signed-in readers). */
export async function rebuildEssaySearchDocument(
  writer: SearchDocumentWriter,
  essayId: string,
  nowIso: string,
): Promise<void> {
  const result = await writer.execute({
    sql: `SELECT e.id, e.title, e.content_html, e.visibility, e.has_spoiler_warning,
                 e.max_spoiler_chapter_index,
                 b.id AS book_id, b.title AS book_title, b.status AS book_status,
                 b.taken_down_at AS book_taken_down_at
            FROM reading_essays e
            LEFT JOIN reading_books b ON b.id = e.book_id
           WHERE e.id = ?
           LIMIT 1`,
    args: [essayId],
  });
  const row = result.rows[0];
  if (row === undefined) {
    await deleteSearchDocument(writer, "essay", essayId);
    return;
  }
  const essay = row as unknown as EssayRow;
  if (essay.book_status === "taken_down" || essay.book_taken_down_at !== null) {
    await deleteSearchDocument(writer, "essay", essayId);
    return;
  }
  const scope = essay.visibility === "members_only" ? "members_only" : "public";
  await upsertSearchDocument(
    writer,
    {
      docType: "essay",
      entityId: essay.id,
      relatedWorkId: null,
      visibilityScope: scope,
      // Keep permanent warning separate from dynamic chapter-progress spoiler lock (`P2-3`).
      isSpoilerZone: numberValue(essay.has_spoiler_warning) === 1,
      titleText: `${textValue(essay.book_title)} ${textValue(essay.title)}`,
      bodyPlain: searchBodyText(textValue(essay.content_html)),
      nowIso,
    },
    "essay",
    essayId,
  );
}

interface BookChapterRow {
  readonly id: string;
  readonly title: string | null;
  readonly sanitized_html: string | null;
  readonly book_id: string | null;
  readonly book_title: string | null;
  readonly book_status: string | null;
  readonly book_taken_down_at: string | null;
}

/** Rebuilds one `book_chapter` document; taken-down books own none. */
export async function rebuildBookChapterSearchDocument(
  writer: SearchDocumentWriter,
  chapterId: string,
  nowIso: string,
): Promise<void> {
  const result = await writer.execute({
    sql: `SELECT c.id, c.title, c.sanitized_html, b.id AS book_id, b.title AS book_title,
                 b.status AS book_status, b.taken_down_at AS book_taken_down_at
            FROM reading_chapters c
            LEFT JOIN reading_books b ON b.id = c.book_id
           WHERE c.id = ?
           LIMIT 1`,
    args: [chapterId],
  });
  const row = result.rows[0];
  if (row === undefined) {
    await deleteSearchDocument(writer, "book_chapter", chapterId);
    return;
  }
  const chapter = row as unknown as BookChapterRow;
  if (
    chapter.book_status === "taken_down" ||
    chapter.book_taken_down_at !== null ||
    chapter.book_id === null
  ) {
    await deleteSearchDocument(writer, "book_chapter", chapterId);
    return;
  }
  await upsertSearchDocument(
    writer,
    {
      docType: "book_chapter",
      entityId: chapter.id,
      relatedWorkId: null,
      visibilityScope: "members_only",
      isSpoilerZone: false,
      titleText: `${textValue(chapter.book_title)} ${textValue(chapter.title)}`,
      bodyPlain: searchBodyText(textValue(chapter.sanitized_html)),
      nowIso,
    },
    "book_chapter",
    chapterId,
  );
}

interface SalonPostRow {
  readonly id: string;
  readonly title: string | null;
  readonly body_markdown: string | null;
  readonly visibility: string | null;
  readonly deleted_at: string | null;
}

/**
 * Rebuilds one `salon` document. P6 (外部 salon 团队) calls this from the salon
 * write path; this module is the only implementation, so search stays canonical.
 */
export async function rebuildSalonPostSearchDocument(
  writer: SearchDocumentWriter,
  postId: string,
  nowIso: string,
): Promise<void> {
  const result = await writer.execute({
    sql: `SELECT id, title, body_markdown, visibility, deleted_at FROM salon_posts WHERE id = ? LIMIT 1`,
    args: [postId],
  });
  const row = result.rows[0];
  if (row === undefined) {
    await deleteSearchDocument(writer, "salon", postId);
    return;
  }
  const post = row as unknown as SalonPostRow;
  if (post.deleted_at !== null && post.deleted_at !== "") {
    await deleteSearchDocument(writer, "salon", postId);
    return;
  }
  await upsertSearchDocument(
    writer,
    {
      docType: "salon",
      entityId: post.id,
      relatedWorkId: null,
      visibilityScope: post.visibility === "members_only" ? "members_only" : "public",
      isSpoilerZone: false,
      titleText: textValue(post.title),
      bodyPlain: searchBodyText(textValue(post.body_markdown)),
      nowIso,
    },
    "salon",
    postId,
  );
}
