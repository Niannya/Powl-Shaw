/** D94 separates public discovery, body access and member interaction. */
import type { ReadingBookRow, ReadingChapterRow, ReadingEnrollmentRow } from "@powlshaw/contracts";

import type { LibsqlClient } from "../db/index.ts";

type Reader = Pick<LibsqlClient, "execute">;

// Static aliases: b = book, enr = viewer enrollment, viewer = users row.
// Join viewer and enr by the authenticated account, never by a request body id.
export const readingLiveSql = `(b.status IN ('recruiting','active','concluded')
  AND b.taken_down_at IS NULL AND COALESCE(b.deleted_from_status,'') <> 'taken_down')`;
const activeSql = "(COALESCE(viewer.status='active' AND viewer.is_active=1,0))";
export const readingPublicSql = () => `(${readingLiveSql} AND b.deleted_at IS NULL)`;
export const readingInteractionSql = () =>
  `(${activeSql} AND enr.id IS NOT NULL AND ${readingLiveSql})`;
export const readingOverviewSql = () => `(${readingPublicSql()} OR ${readingInteractionSql()})`;
export const readingEnrollmentSql = () => `(${activeSql} AND ${readingPublicSql()})`;
const concludedReadSql = "(b.status='concluded' AND b.access_mode='concluded_members_readonly')";
const authenticatedBodySql = `(${readingLiveSql} AND (enr.id IS NOT NULL OR
  (b.deleted_at IS NULL AND ${concludedReadSql})))`;
export const readingBodySql = () => `(${activeSql} AND ${authenticatedBodySql})`;

// For callers that have already authenticated the viewer.
export const READING_GATE_SQL = authenticatedBodySql;

// n = notification, mb = target bubble. On soft deletion only enrollment survives.
// The historical author exception never overrides a takedown.
export const readingNotificationSql = () => `EXISTS (
  SELECT 1 FROM reading_chapters ch
  JOIN reading_books b ON b.id=ch.book_id
  LEFT JOIN reading_enrollments enr ON enr.book_id=b.id AND enr.user_id=n.recipient_user_id
  WHERE ch.id=mb.target_id AND ${readingLiveSql}
    AND (enr.id IS NOT NULL OR (b.deleted_at IS NULL AND
      (${concludedReadSql} OR mb.user_id=n.recipient_user_id)))
)`;

export function readingLive(book: ReadingBookRow) {
  return (
    ["recruiting", "active", "concluded"].includes(book.status) &&
    book.taken_down_at === null &&
    book.deleted_from_status !== "taken_down"
  );
}
export function readingPredicates(book: ReadingBookRow, active: boolean, enrolled: boolean) {
  const live = readingLive(book);
  const visible = live && book.deleted_at == null;
  const interaction = active && enrolled && live;
  return {
    public: visible,
    overview: visible || interaction,
    body:
      interaction ||
      (active &&
        visible &&
        book.status === "concluded" &&
        book.access_mode === "concluded_members_readonly"),
    enrollment: active && visible,
    interaction,
  };
}

export type ReadingDenial =
  "not_found" | "taken_down" | "login_required" | "not_enrolled" | "forbidden";

export type ReadingLookup<T> = ({ ok: true } & T) | { ok: false; reason: ReadingDenial };

function s(value: unknown): string {
  return typeof value === "string" ? value : String(value ?? "");
}

function n(value: unknown): number {
  return typeof value === "number" ? value : Number(value ?? 0);
}

function quantity(value: unknown): 0 | 1 {
  return n(value) === 1 ? 1 : 0;
}

export function parseCompletedIndices(json: string): number[] {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  const seen = new Set<number>();
  for (const entry of value) {
    if (typeof entry === "number" && Number.isInteger(entry) && entry >= 1) seen.add(entry);
  }
  return [...seen].sort((left, right) => left - right);
}

/** Union merge, capped to the book's chapter count so a bad client payload cannot grow the row. */
export function mergeCompletedIndices(
  existing: readonly number[],
  incoming: readonly number[],
  totalChapters: number,
): number[] {
  const merged = new Set<number>();
  for (const value of existing) {
    if (Number.isInteger(value) && value >= 1 && (totalChapters <= 0 || value <= totalChapters)) {
      merged.add(value);
    }
  }
  for (const value of incoming) {
    if (Number.isInteger(value) && value >= 1 && (totalChapters <= 0 || value <= totalChapters)) {
      merged.add(value);
    }
  }
  return [...merged].sort((left, right) => left - right);
}

export function bookFromRow(
  row: Record<string, unknown>,
): ReadingBookRow & { content_revision: number } {
  return {
    id: s(row["id"]),
    slug: s(row["slug"]),
    title: s(row["title"]),
    book_author: s(row["book_author"]),
    intro_markdown: s(row["intro_markdown"]),
    schedule_weeks_json: s(row["schedule_weeks_json"]),
    status: s(row["status"]) as ReadingBookRow["status"],
    access_mode: s(row["access_mode"]) as ReadingBookRow["access_mode"],
    copyright_basis: s(row["copyright_basis"]) as ReadingBookRow["copyright_basis"],
    copyright_note: s(row["copyright_note"]),
    content_revision: n(row["content_revision"]) || 1,
    deleted_at: row["deleted_at"] == null ? null : s(row["deleted_at"]),
    deleted_from_status:
      row["deleted_from_status"] == null
        ? null
        : (s(row["deleted_from_status"]) as ReadingBookRow["status"]),
    taken_down_at: row["taken_down_at"] == null ? null : s(row["taken_down_at"]),
    total_chapters: n(row["total_chapters"]),
    uploaded_by_id: s(row["uploaded_by_id"]),
    created_at: s(row["created_at"]),
  };
}

export function enrollmentFromRow(row: Record<string, unknown>): ReadingEnrollmentRow {
  const lastChapter = Math.max(1, n(row["last_chapter_index"]) || 1);
  const lastParagraph = Math.max(0, n(row["last_scroll_paragraph"]));
  const rawCurrentChapter =
    row["current_chapter_index"] === null || row["current_chapter_index"] === undefined
      ? lastChapter
      : Math.max(1, n(row["current_chapter_index"]) || lastChapter);
  const rawCurrentParagraph =
    row["current_scroll_paragraph"] === null || row["current_scroll_paragraph"] === undefined
      ? lastParagraph
      : Math.max(0, n(row["current_scroll_paragraph"]));
  const rawCurrentRatio =
    row["current_scroll_ratio"] === null || row["current_scroll_ratio"] === undefined
      ? 0
      : Math.min(1, Math.max(0, n(row["current_scroll_ratio"])));
  const rawLastReadAt =
    typeof row["last_read_at"] === "string"
      ? row["last_read_at"] || s(row["enrolled_at"])
      : s(row["updated_at"]);
  return {
    id: s(row["id"]),
    book_id: s(row["book_id"]),
    user_id: s(row["user_id"]),
    author_id: row["author_id"] === null ? null : s(row["author_id"]),
    last_chapter_index: lastChapter,
    reading_seconds: Math.max(0, n(row["reading_seconds"]) || 0),
    reading_time_through: Math.max(0, n(row["reading_time_through"]) || 0),
    last_scroll_paragraph: lastParagraph,
    current_chapter_index: rawCurrentChapter,
    current_scroll_paragraph: rawCurrentParagraph,
    current_scroll_ratio: Number.isFinite(rawCurrentRatio) ? rawCurrentRatio : 0,
    last_read_at: rawLastReadAt,
    completed_chapters_json: s(row["completed_chapters_json"]),
    spoiler_lock_enabled: quantity(row["spoiler_lock_enabled"]),
    enrolled_at: s(row["enrolled_at"]),
    updated_at: s(row["updated_at"]),
  };
}

export function chapterFromRow(row: Record<string, unknown>): ReadingChapterRow {
  return {
    id: s(row["id"]),
    book_id: s(row["book_id"]),
    chapter_index: n(row["chapter_index"]),
    title: s(row["title"]),
    sanitized_html: s(row["sanitized_html"]),
    word_count: n(row["word_count"]),
  };
}

export async function findReadingBookBySlug(
  client: Reader,
  slug: string,
): Promise<ReadingBookRow | null> {
  const result = await client.execute({
    sql: "SELECT * FROM reading_books WHERE slug = ? LIMIT 1",
    args: [slug],
  });
  const row = result.rows[0];
  return row ? bookFromRow(row) : null;
}

export async function findReadingBookById(
  client: Reader,
  bookId: string,
): Promise<ReadingBookRow | null> {
  const result = await client.execute({
    sql: "SELECT * FROM reading_books WHERE id = ? LIMIT 1",
    args: [bookId],
  });
  const row = result.rows[0];
  return row ? bookFromRow(row) : null;
}

export async function findEnrollment(
  client: Reader,
  bookId: string,
  userId: string,
): Promise<ReadingEnrollmentRow | null> {
  const result = await client.execute({
    sql: "SELECT e.* FROM reading_enrollments e JOIN users u ON u.id=e.user_id WHERE e.book_id = ? AND e.user_id = ? AND u.status='active' AND u.is_active=1 LIMIT 1",
    args: [bookId, userId],
  });
  const row = result.rows[0];
  return row ? enrollmentFromRow(row) : null;
}

export interface ReadingAccess {
  readonly book: ReadingBookRow;
  readonly enrollment: ReadingEnrollmentRow | null;
  readonly isEnrolled: boolean;
  readonly spoilerLockEnabled: boolean;
  readonly lastChapterIndex: number;
  readonly completedChapterIndices: readonly number[];
  /** Only enrolled members may write bubbles; concluded read-only viewers read. */
  readonly canWriteBubbles: boolean;
  readonly canReadBody: boolean;
}

export function accessFor(
  book: ReadingBookRow,
  enrollment: ReadingEnrollmentRow | null,
  active = enrollment !== null,
): ReadingAccess {
  const permission = readingPredicates(book, active, enrollment !== null);
  return {
    book,
    enrollment,
    isEnrolled: enrollment !== null,
    spoilerLockEnabled: false,
    lastChapterIndex: enrollment?.last_chapter_index ?? 0,
    completedChapterIndices: enrollment
      ? parseCompletedIndices(enrollment.completed_chapters_json)
      : [],
    canWriteBubbles: permission.interaction,
    canReadBody: permission.body,
  };
}

/** Chapter position never limits access to a book the viewer may read. */
export function isChapterUnlocked(access: ReadingAccess, chapterIndex: number): boolean {
  return access.canReadBody && Number.isInteger(chapterIndex) && chapterIndex >= 1;
}

/** Resolve the current actor's body and annotation access in the same live lookup. */
export async function findReaderBook(client: Reader, slug: string, userId: string) {
  const result = await client.execute({
    sql: `SELECT b.id, b.slug, b.total_chapters, ${readingBodySql()} AS can_read,
                 ${readingInteractionSql()} AS can_interact
            FROM reading_books b
            JOIN users viewer ON viewer.id = ? AND viewer.status='active' AND viewer.is_active=1
            LEFT JOIN reading_enrollments enr ON enr.book_id=b.id AND enr.user_id=viewer.id
           WHERE b.slug = ? AND ${readingOverviewSql()} LIMIT 1`,
    args: [userId, slug],
  });
  const row = result.rows[0];
  return row
    ? {
        id: s(row["id"]),
        slug: s(row["slug"]),
        totalChapters: n(row["total_chapters"]),
        canRead: n(row["can_read"]) === 1,
        canInteract: n(row["can_interact"]) === 1,
      }
    : null;
}

export async function loadReadingAccess(
  client: Reader,
  bookId: string,
  userId: string | null,
): Promise<ReadingAccess | null> {
  const book = await findReadingBookById(client, bookId);
  if (!book) return null;
  const enrollment = userId === null ? null : await findEnrollment(client, bookId, userId);
  const active =
    enrollment !== null ||
    (userId !== null &&
      (
        await client.execute({
          sql: "SELECT 1 FROM users WHERE id=? AND status='active' AND is_active=1",
          args: [userId],
        })
      ).rows.length > 0);
  return accessFor(book, enrollment, active);
}

/** Loads book + enrollment + one chapter and applies the shared gate in one place. */
export async function loadChapterAccess(
  client: Reader,
  bookId: string,
  userId: string | null,
  chapterIndex: number,
): Promise<ReadingLookup<{ access: ReadingAccess; chapter: ReadingChapterRow }>> {
  const access = await loadReadingAccess(client, bookId, userId);
  if (!access) return { ok: false, reason: "not_found" };
  if (!readingLive(access.book)) return { ok: false, reason: "taken_down" };
  if (userId === null) return { ok: false, reason: "login_required" };
  if (!isChapterUnlocked(access, chapterIndex)) {
    return { ok: false, reason: "not_enrolled" };
  }
  const result = await client.execute({
    sql: `SELECT ch.* FROM reading_chapters ch
            JOIN reading_books b ON b.id = ch.book_id
            JOIN users viewer ON viewer.id=?
            LEFT JOIN reading_enrollments enr ON enr.book_id = b.id AND enr.user_id = viewer.id
           WHERE b.id = ? AND ch.chapter_index = ? AND ${readingBodySql()}
           LIMIT 1`,
    args: [userId, bookId, chapterIndex],
  });
  const row = result.rows[0];
  if (!row) return { ok: false, reason: "not_found" };
  return { ok: true, access, chapter: chapterFromRow(row) };
}

export interface BubbleTarget {
  readonly targetType: "work" | "work_chapter" | "book_chapter";
  readonly targetId: string;
  /** Present for `book_chapter` only; the reading room resolves a chapter by id. */
  readonly book?: { readonly id: string; readonly slug: string; readonly status: string };
  readonly chapter?: {
    readonly id: string;
    readonly bookId: string;
    readonly chapterIndex: number;
    readonly isEnrolled: boolean;
    readonly enrollmentAuthorId: string | null;
  };
}

/**
 * Resolves a public-facing bubble target ref into the polymorphic `target_id`.
 * `work` -> works.id, `work_chapter` -> work_chapters.id, `book_chapter` ->
 * reading_chapters.id. 07 §4 R2/R3 requires active enrollment on a live book.
 */
export async function resolveBubbleTarget(
  client: Reader,
  actorId: string,
  targetType: BubbleTarget["targetType"],
  targetRef: string,
): Promise<ReadingLookup<{ target: BubbleTarget }>> {
  if (targetType === "work") {
    const result = await client.execute({
      sql: "SELECT id, visibility FROM works WHERE id = ? OR slug = ? LIMIT 1",
      args: [targetRef, targetRef],
    });
    const row = result.rows[0];
    if (!row) return { ok: false, reason: "not_found" };
    const visibility = s(row["visibility"]);
    if (visibility !== "published" && visibility !== "members_only") {
      return { ok: false, reason: "forbidden" };
    }
    return { ok: true, target: { targetType, targetId: s(row["id"]) } };
  }

  if (targetType === "work_chapter") {
    const separator = targetRef.indexOf(":");
    const slugPair =
      separator > 0 && separator < targetRef.length - 1
        ? { workSlug: targetRef.slice(0, separator), chapterSlug: targetRef.slice(separator + 1) }
        : null;
    const result = await client.execute({
      sql: `SELECT c.id AS id, c.visibility AS chapter_visibility,
                   w.id AS work_id, w.visibility AS work_visibility
              FROM work_chapters c JOIN works w ON w.id = c.work_id
             WHERE c.id = ? OR (w.slug = ? AND c.slug = ?) LIMIT 1`,
      args: [targetRef, slugPair?.workSlug ?? "", slugPair?.chapterSlug ?? ""],
    });
    const row = result.rows[0];
    if (!row) return { ok: false, reason: "not_found" };
    const workVisibility = s(row["work_visibility"]);
    if (workVisibility !== "published" && workVisibility !== "members_only") {
      return { ok: false, reason: "forbidden" };
    }
    const chapterVisibility = s(row["chapter_visibility"]);
    if (chapterVisibility !== "published" && chapterVisibility !== "members_only") {
      return { ok: false, reason: "forbidden" };
    }
    return { ok: true, target: { targetType, targetId: s(row["id"]) } };
  }

  const result = await client.execute({
    sql: `SELECT c.id AS id, c.book_id AS book_id, c.chapter_index AS chapter_index,
                 b.id AS book_id_ref, b.slug AS book_slug, b.status AS book_status
            FROM reading_chapters c JOIN reading_books b ON b.id = c.book_id
           WHERE c.id = ? LIMIT 1`,
    args: [targetRef],
  });
  const row = result.rows[0];
  if (!row) return { ok: false, reason: "not_found" };
  if (s(row["book_status"]) === "taken_down") return { ok: false, reason: "taken_down" };
  const bookId = s(row["book_id_ref"]);
  const chapterIndex = n(row["chapter_index"]);
  const lookup = await loadChapterAccess(client, bookId, actorId, chapterIndex);
  if (!lookup.ok) return lookup;
  if (!lookup.access.canWriteBubbles) return { ok: false, reason: "not_enrolled" };
  return {
    ok: true,
    target: {
      targetType,
      targetId: s(row["id"]),
      book: { id: bookId, slug: s(row["book_slug"]), status: s(row["book_status"]) },
      chapter: {
        id: s(row["id"]),
        bookId,
        chapterIndex,
        isEnrolled: lookup.access.isEnrolled,
        enrollmentAuthorId: lookup.access.enrollment?.author_id ?? null,
      },
    },
  };
}
