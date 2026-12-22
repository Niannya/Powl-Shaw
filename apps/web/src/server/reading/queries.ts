/**
 * P5.2 — 07 §3.2/§3.3 read side for the co-reading overview, the private
 * progress matrix and the spoiler-masked table of contents.
 *
 * Everything here is either public-cache-safe (overview) or explicitly
 * per-viewer (`matrix`, `toc`) and must be served with `no-store` by its route.
 */
import {
  formatVisibleDisplayName,
  maskSpoilerChapterDensity,
  toPublicReadingEssayDto,
  type PublicAuthorLinkDto,
  type PublicReadingBookDto,
  type ReadingBookOverviewDto,
  type ReadingBookRow,
  type ReadingEssayRow,
  type ReadingProgressMatrixPrivateDto,
  type ReadingScheduleWeekDto,
  type ReadingTocChapterDto,
  type ReadingEnrollmentRow,
} from "@powlshaw/contracts";

import type { LibsqlClient } from "../db/index.ts";
import { loadPenProfileSlugs, withProfileLinks } from "../auth/profile-links.ts";
import { sanitizeReadingEssayHtml } from "./essays.ts";
import {
  enrollmentFromRow,
  findEnrollment,
  findReadingBookBySlug,
  parseCompletedIndices,
} from "./permissions.ts";

type Reader = Pick<LibsqlClient, "execute">;

function s(value: unknown): string {
  return typeof value === "string" ? value : String(value ?? "");
}

function n(value: unknown): number {
  return typeof value === "number" ? value : Number(value ?? 0);
}

function asBook(row: Record<string, unknown>): ReadingBookRow {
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
    taken_down_at: row["taken_down_at"] === null ? null : s(row["taken_down_at"]),
    total_chapters: n(row["total_chapters"]),
    uploaded_by_id: s(row["uploaded_by_id"]),
    created_at: s(row["created_at"]),
  };
}

export function parseScheduleWeeks(json: string): ReadingScheduleWeekDto[] {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  const weeks: ReadingScheduleWeekDto[] = [];
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    const seeded = record["weekNumber"] === undefined && record["week"] !== undefined;
    const weekNumber = n(record["weekNumber"] ?? record["week"]);
    const targetChapterIndex = n(record["targetChapterIndex"] ?? (seeded ? weekNumber : 0));
    if (!Number.isInteger(weekNumber) || !Number.isInteger(targetChapterIndex)) continue;
    const dto: ReadingScheduleWeekDto = {
      weekNumber,
      label: s(record["label"] ?? record["title"]),
      targetChapterIndex,
    };
    if (typeof record["dueAt"] === "string") dto.dueAt = record["dueAt"];
    weeks.push(dto);
  }
  return weeks;
}

export interface PublicReadingBookListItemDto {
  readonly slug: string;
  readonly title: string;
  readonly bookAuthor: string;
  readonly introMarkdown: string;
  readonly scheduleWeeks: readonly ReadingScheduleWeekDto[];
  readonly status: PublicReadingBookDto["status"];
  readonly accessMode: "enrolled_only" | "concluded_members_readonly";
  readonly totalChapters: number;
  readonly enrolledMemberCount: number;
  readonly totalSharedBubblesCount: number;
  readonly totalEssaysCount: number;
  readonly createdDateLabel: string;
}

const READING_BOOK_LIST_SELECT = `SELECT b.*,
  (SELECT COUNT(*) FROM reading_enrollments e WHERE e.book_id = b.id) AS enrolled_member_count,
  (SELECT COUNT(*) FROM margin_bubbles m
    WHERE m.target_type = 'book_chapter' AND m.visibility = 'co_reading_shared'
      AND m.note_text <> '[批注已撤回]'
      AND m.target_id IN (SELECT id FROM reading_chapters WHERE book_id = b.id)) AS shared_bubbles_count,
  (SELECT COUNT(*) FROM reading_essays e
    WHERE e.book_id = b.id AND e.visibility = 'public') AS essays_count`;

function readingBookListItem(row: Record<string, unknown>): PublicReadingBookListItemDto {
  return {
    slug: s(row["slug"]),
    title: s(row["title"]),
    bookAuthor: s(row["book_author"]),
    introMarkdown: s(row["intro_markdown"]),
    scheduleWeeks: parseScheduleWeeks(s(row["schedule_weeks_json"])),
    status: s(row["status"]) as PublicReadingBookDto["status"],
    accessMode: s(row["access_mode"]) as PublicReadingBookListItemDto["accessMode"],
    totalChapters: n(row["total_chapters"]),
    enrolledMemberCount: n(row["enrolled_member_count"]),
    totalSharedBubblesCount: n(row["shared_bubbles_count"]),
    totalEssaysCount: n(row["essays_count"]),
    createdDateLabel: s(row["created_at"]).slice(0, 10),
  };
}

export async function listPublicReadingBooks(
  client: Reader,
): Promise<PublicReadingBookListItemDto[]> {
  const result = await client.execute({
    // An ordinary suspension hides the program from the public index only; the
    // shared spoiler/taken_down gate is untouched so enrolled readers keep it.
    sql: `${READING_BOOK_LIST_SELECT} FROM reading_books b
           WHERE b.status <> 'taken_down' AND b.deleted_at IS NULL
           ORDER BY b.created_at DESC, b.id DESC`,
  });
  return result.rows.map(readingBookListItem);
}

function asEssay(row: Record<string, unknown>): ReadingEssayRow {
  return {
    id: s(row["id"]),
    book_id: s(row["book_id"]),
    author_id: s(row["author_id"]),
    title: s(row["title"]),
    content_html: sanitizeReadingEssayHtml(s(row["content_html"])),
    content_doc_json: s(row["content_doc_json"]),
    has_spoiler_warning: n(row["has_spoiler_warning"]) === 1 ? 1 : 0,
    max_spoiler_chapter_index:
      row["max_spoiler_chapter_index"] === null ? null : n(row["max_spoiler_chapter_index"]),
    likes_count: n(row["likes_count"]),
    visibility: s(row["visibility"]) as ReadingEssayRow["visibility"],
    created_at: s(row["created_at"]),
    updated_at: s(row["updated_at"]),
  };
}

async function countValue(client: Reader, sql: string, args: readonly string[]): Promise<number> {
  const result = await client.execute({ sql, args: [...args] });
  return n(result.rows[0]?.["total"]);
}

/**
 * 07 §3.2 — public cached overview. Member names never enter this payload; the
 * matrix is a separate per-viewer DTO behind `<Suspense>`.
 */
export async function loadReadingBookOverview(
  client: LibsqlClient,
  bookSlug: string,
): Promise<ReadingBookOverviewDto | null> {
  const book = await findReadingBookBySlug(client, bookSlug);
  if (!book || book.status === "taken_down") return null;

  const [enrolledMemberCount, totalSharedBubblesCount, totalEssaysCount, essayRows] =
    await Promise.all([
      countValue(client, "SELECT COUNT(*) AS total FROM reading_enrollments WHERE book_id = ?", [
        book.id,
      ]),
      countValue(
        client,
        `SELECT COUNT(*) AS total FROM margin_bubbles
          WHERE target_type = 'book_chapter'
            AND visibility = 'co_reading_shared'
            AND note_text <> '[批注已撤回]'
            AND target_id IN (SELECT id FROM reading_chapters WHERE book_id = ?)`,
        [book.id],
      ),
      countValue(
        client,
        "SELECT COUNT(*) AS total FROM reading_essays WHERE book_id = ? AND visibility = 'public'",
        [book.id],
      ),
      client.execute({
        sql: `SELECT e.*, a.slug AS author_slug, a.display_name AS author_display_name
                FROM reading_essays e JOIN authors a ON a.id = e.author_id
               WHERE e.book_id = ? AND e.visibility = 'public'
               ORDER BY e.created_at DESC LIMIT 20`,
        args: [book.id],
      }),
    ]);

  const essayEntries: ReadingBookOverviewDto["essays"][number][] = [];
  for (const row of essayRows.rows) {
    const essay = toPublicReadingEssayDto(asEssay(row), book);
    if (!essay) continue;
    const author: PublicAuthorLinkDto = {
      slug: s(row["author_slug"]),
      displayName: s(row["author_display_name"]),
    };
    essayEntries.push({
      essayRef: s(row["id"]),
      author,
      essay,
      publishedDateLabel: s(row["created_at"]).slice(0, 10),
    });
  }
  // One lookup for the whole page: only an explicitly public pen of an active
  // account gets a homepage link; every other name stays plain text.
  const essayLinks = await loadPenProfileSlugs(
    client,
    essayEntries.map((entry) => entry.author.slug),
  );
  const essays = essayEntries.map((entry) => ({
    ...entry,
    author: withProfileLinks([entry.author], essayLinks)[0] ?? entry.author,
  }));

  return {
    book: {
      slug: book.slug,
      title: book.title,
      bookAuthor: book.book_author,
      introMarkdown: book.intro_markdown,
      scheduleWeeks: parseScheduleWeeks(book.schedule_weeks_json),
      status: book.status as PublicReadingBookDto["status"],
    },
    issueLabel: null,
    totalChapters: book.total_chapters,
    enrolledMemberCount,
    totalSharedBubblesCount,
    totalEssaysCount,
    essays,
  };
}

/**
 * 07 §3.2 — the redacted aggregate a non-enrolled member may see: head-count and
 * completion rate, never a co-reader name or an individual chapter position.
 */
export interface ReadingProgressMatrixAggregate {
  readonly enrolledMemberCount: number;
  readonly completedMemberCount: number;
  readonly completionRate: number;
}

export type ReadingProgressMatrixView =
  | { readonly kind: "enrolled"; readonly matrix: ReadingProgressMatrixPrivateDto }
  | { readonly kind: "aggregate"; readonly aggregate: ReadingProgressMatrixAggregate };

/**
 * 07 §3.2 — per-viewer matrix. Callers must never wrap this in a public cache:
 * it contains co-reader display names and chapter progress.
 *
 * The private matrix is an enrolled-member view only. A logged-in non-member is
 * handed the redacted aggregate instead of the roster; returning the roster to
 * any authenticated account would leak the reading progress of other members.
 */
export async function loadReadingProgressMatrixView(
  client: LibsqlClient,
  actorId: string,
  bookSlug: string,
): Promise<ReadingProgressMatrixView | null> {
  const book = await findReadingBookBySlug(client, bookSlug);
  if (!book || book.status === "taken_down") return null;

  const mine = await findEnrollment(client, book.id, actorId);
  if (!mine) {
    const counts = await client.execute({
      sql: `SELECT COUNT(*) AS enrolled_count,
                   COALESCE(SUM(CASE WHEN ? > 0 AND last_chapter_index >= ? THEN 1 ELSE 0 END), 0)
                     AS completed_count
              FROM reading_enrollments
             WHERE book_id = ?`,
      args: [book.total_chapters, book.total_chapters, book.id],
    });
    const enrolledMemberCount = n(counts.rows[0]?.["enrolled_count"]);
    const completedMemberCount = n(counts.rows[0]?.["completed_count"]);
    return {
      kind: "aggregate",
      aggregate: {
        enrolledMemberCount,
        completedMemberCount,
        completionRate:
          enrolledMemberCount === 0
            ? 0
            : Math.round((completedMemberCount / enrolledMemberCount) * 10_000) / 10_000,
      },
    };
  }

  const rows = await client.execute({
    sql: `SELECT enr.*, u.profile_nickname AS profile_nickname,
                 a.slug AS author_slug, a.display_name AS author_display_name
            FROM reading_enrollments enr
            JOIN users u ON u.id = enr.user_id
            LEFT JOIN authors a ON a.id = enr.author_id
           WHERE enr.book_id = ?
           ORDER BY (enr.user_id = ?) DESC, enr.last_chapter_index DESC, enr.enrolled_at ASC
           LIMIT 200`,
    args: [book.id, actorId],
  });

  type ProgressRow = ReadingProgressMatrixPrivateDto["memberProgressRows"][number] & {
    readonly authorProfileSlug?: string;
  };
  const progressRows: ProgressRow[] = [];
  for (const row of rows.rows) {
    const authorSlug = row["author_slug"] === null ? null : s(row["author_slug"]);
    const authorName = row["author_display_name"] === null ? null : s(row["author_display_name"]);
    const nickname = s(row["profile_nickname"]);
    const enrollment: ReadingEnrollmentRow = enrollmentFromRow(row);
    progressRows.push({
      displayName: formatVisibleDisplayName(authorName ?? nickname, "共读成员"),
      authorSlug,
      isSelf: enrollment.user_id === actorId,
      completedChapterIndices: parseCompletedIndices(enrollment.completed_chapters_json),
      lastChapterIndex: enrollment.last_chapter_index,
      readingSeconds: enrollment.reading_seconds ?? 0,
    });
  }
  // The co-reading strip links a pen to the account homepage only when that
  // account really opted the pen in; everyone else keeps a plain name.
  const enrollmentLinks = await loadPenProfileSlugs(
    client,
    progressRows.map((entry) => entry.authorSlug).filter((slug): slug is string => slug !== null),
  );
  const memberProgressRows: ReadingProgressMatrixPrivateDto["memberProgressRows"][number][] =
    progressRows.map((entry) => {
      const profileSlug =
        entry.authorSlug === null ? undefined : enrollmentLinks.get(entry.authorSlug);
      return profileSlug === undefined ? entry : { ...entry, authorProfileSlug: profileSlug };
    });

  const myEnrollment: ReadingProgressMatrixPrivateDto["myEnrollment"] = {
    lastChapterIndex: mine.last_chapter_index,
    readingSeconds: mine.reading_seconds ?? 0,
    lastScrollParagraph: mine.last_scroll_paragraph,
    currentChapterIndex: mine.current_chapter_index ?? mine.last_chapter_index,
    currentScrollParagraph: mine.current_scroll_paragraph ?? mine.last_scroll_paragraph,
    currentScrollRatio: mine.current_scroll_ratio ?? 0,
    lastReadAt: mine.last_read_at ?? mine.updated_at,
    completedChapterIndices: parseCompletedIndices(mine.completed_chapters_json),
    spoilerLockEnabled: mine.spoiler_lock_enabled === 1,
  };

  return { kind: "enrolled", matrix: { myEnrollment, memberProgressRows } };
}

/** The page-level view: an enrolled member gets the roster, everyone else an empty shell. */
export async function loadReadingProgressMatrix(
  client: LibsqlClient,
  actorId: string,
  bookSlug: string,
): Promise<ReadingProgressMatrixPrivateDto | null> {
  const view = await loadReadingProgressMatrixView(client, actorId, bookSlug);
  if (!view) return null;
  return view.kind === "enrolled" ? view.matrix : { myEnrollment: null, memberProgressRows: [] };
}

export interface ReadingChapterShell {
  readonly chapterIndex: number;
  readonly title: string;
  readonly wordCount: number;
}

export async function listReadingChapterShells(
  client: LibsqlClient,
  bookId: string,
): Promise<ReadingChapterShell[]> {
  const result = await client.execute({
    sql: "SELECT chapter_index, title, word_count FROM reading_chapters WHERE book_id = ? ORDER BY chapter_index ASC",
    args: [bookId],
  });
  return result.rows.map((row) => ({
    chapterIndex: n(row["chapter_index"]),
    title: s(row["title"]),
    wordCount: n(row["word_count"]),
  }));
}

/**
 * 07 §3.3 — TOC density is masked for every chapter past the spoiler frontier,
 * and the mask is computed from the same enrollment row the gate uses.
 */
export async function loadReadingToc(
  client: LibsqlClient,
  book: Pick<ReadingBookRow, "id">,
  enrollment: ReadingEnrollmentRow | null,
): Promise<ReadingTocChapterDto[]> {
  const result = await client.execute({
    sql: `SELECT c.chapter_index AS chapter_index, c.title AS title, c.word_count AS word_count,
                 COUNT(b.id) AS bubble_count
            FROM reading_chapters c
            LEFT JOIN margin_bubbles b
              ON b.target_type = 'book_chapter'
             AND b.target_id = c.id
             AND b.visibility = 'co_reading_shared'
             AND b.note_text <> '[批注已撤回]'
           WHERE c.book_id = ?
           GROUP BY c.id
           ORDER BY c.chapter_index ASC`,
    args: [book.id],
  });
  const chapters = result.rows.map((row) => ({
    chapterIndex: n(row["chapter_index"]),
    title: s(row["title"]),
    wordCount: n(row["word_count"]),
    bubbleCount: n(row["bubble_count"]),
  }));
  return maskSpoilerChapterDensity(chapters, {
    isEnrolled: enrollment !== null,
    spoilerLockEnabled: enrollment?.spoiler_lock_enabled === 1,
    lastChapterIndex: enrollment?.last_chapter_index ?? 0,
    completedChapterIndices: enrollment
      ? parseCompletedIndices(enrollment.completed_chapters_json)
      : [],
  });
}

export { asBook };
