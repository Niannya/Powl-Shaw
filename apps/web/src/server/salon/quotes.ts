/**
 * P6 · 08 §4 R1 / §1.4 — salon quote visibility gate (`D48`, `D53`, `D75`).
 *
 * One resolver turns a client-supplied quote target into the frozen
 * `source_work_id` + `source_ref_json` snapshot. It never throws: the caller
 * maps `status`/`code` onto the structured action result.
 *
 * Hard rules encoded here:
 * - Public posts require published works and chapters. Members-only sources
 *   may only appear in members-only posts and have no public projection.
 * - `book_chapter` quotes are never public (the contract schema blocks them
 *   first; a direct call must still 403) and stay behind the co-reading gate:
 *   `reading_enrollments` row + not `taken_down`. `taken_down`
 *   wins over every other answer (404 for both visibilities, matching `07`), and
 *   the snapshot carries the book identity, so `source_work_id` is always `null`.
 * - Non-published works (draft / pending_review / submitted_sealed) are a flat
 *   404 for both post visibilities: a sealed submission must be as absent as
 *   an unknown slug.
 *
 * Chapter indexing (`work_chapters` has no `chapter_index` column): a
 * `work_chapter` target is addressed by its 1-based position among non-draft
 * chapters ordered by `sort_order ASC, slug ASC, id ASC` — the same order the
 * reading TOC uses once drafts are filtered out. Draft chapters therefore never
 * occupy a slot and can never be quoted. An omitted index means the opening
 * chapter; a malformed or out-of-range index is `chapter_not_found`.
 */
import type { CreateSalonPostInput, PublicSalonQuoteSource } from "@powlshaw/contracts";

import type { SessionActor } from "../auth/session.ts";
import type { LibsqlClient } from "../db/index.ts";
import { findEnrollment, findReadingBookBySlug, readingLive } from "../reading/permissions.ts";
import { loadWorkCreditsByWorkIds } from "../works/credits.ts";
import { isPublicWorkSlug } from "../works/ids.ts";

export type SalonQuoteErrorCode =
  | "quote_source_not_found"
  | "blind_work_public_quote_blocked"
  | "reading_book_public_quote_blocked"
  | "book_chapter_not_enrolled"
  | "chapter_not_found";

export interface ResolvedSalonQuote {
  /** Publicly displayable projection, or `null` when the source stays members-only. */
  readonly source: PublicSalonQuoteSource | null;
  /** `works.id` for `work` / `work_chapter`; always `null` for `book_chapter`. */
  readonly sourceWorkId: string | null;
  /** Serialized §1.3 snapshot persisted to `salon_posts.source_ref_json`. */
  readonly sourceRefJson: string;
  readonly displayNameOverride: string | null;
  /** Verbatim client text; persistence is handled by the caller. */
  readonly quoteText: string;
}

export type SalonQuoteResolution =
  | { readonly ok: true; readonly value: ResolvedSalonQuote }
  | { readonly ok: false; readonly status: 400 | 403 | 404; readonly code: SalonQuoteErrorCode };

export const SALON_QUOTE_ANONYMOUS_BYLINE = "匿名";
/** §MT-P6-02 — claimed authors are joined with this separator (micro-card parity). */
export const SALON_QUOTE_BYLINE_SEPARATOR = " · ";

type Reader = Pick<LibsqlClient, "execute">;

const text = (value: unknown): string => (typeof value === "string" ? value : "");

const fail = (
  status: 400 | 403 | 404,
  code: SalonQuoteErrorCode,
): {
  readonly ok: false;
  readonly status: 400 | 403 | 404;
  readonly code: SalonQuoteErrorCode;
} => ({
  ok: false,
  status,
  code,
});

interface WorkProbe {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly visibility: string;
}

interface ChapterProbe {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly visibility: string;
}

async function findQuotableWork(client: Reader, slug: string): Promise<WorkProbe | null> {
  const result = await client.execute({
    sql: "SELECT id, slug, title, visibility FROM works WHERE slug = ? LIMIT 1",
    args: [slug],
  });
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: text(row["id"]),
    slug: text(row["slug"]),
    title: text(row["title"]),
    visibility: text(row["visibility"]),
  };
}

async function loadQuoteByline(client: Reader, workId: string): Promise<string> {
  const result = await client.execute({
    sql: `SELECT a.display_name FROM work_authors wa
            JOIN authors a ON a.id = wa.author_id
           WHERE wa.work_id = ? AND a.claimed_by_user_id IS NOT NULL
           ORDER BY wa.sort_order, wa.author_id`,
    args: [workId],
  });
  return result.rows
    .map((row) => text(row["display_name"]).trim())
    .filter(Boolean)
    .join(SALON_QUOTE_BYLINE_SEPARATOR);
}

async function loadQuotableChapters(client: Reader, workId: string): Promise<ChapterProbe[]> {
  const result = await client.execute({
    sql: `SELECT id, slug, title, visibility
            FROM work_chapters
           WHERE work_id = ? AND visibility IN ('published', 'members_only')
           ORDER BY sort_order ASC, slug ASC, id ASC`,
    args: [workId],
  });
  return result.rows.map((row) => ({
    id: text(row["id"]),
    slug: text(row["slug"]),
    title: text(row["title"]),
    visibility: text(row["visibility"]),
  }));
}

async function findBookChapter(
  client: Reader,
  bookId: string,
  chapterIndex: number,
): Promise<{ readonly id: string; readonly title: string } | null> {
  const result = await client.execute({
    sql: "SELECT id, title FROM reading_chapters WHERE book_id = ? AND chapter_index = ? LIMIT 1",
    args: [bookId, chapterIndex],
  });
  const row = result.rows[0];
  if (!row) return null;
  return { id: text(row["id"]), title: text(row["title"]) };
}

const chapterIndexFrom = (value: number | undefined): number | null =>
  typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : null;

function publicWorkSource(
  work: WorkProbe,
  byline: string,
  quoteText: string,
  chapterIndex: number | null,
): PublicSalonQuoteSource {
  const base: PublicSalonQuoteSource = {
    slug: work.slug,
    title: work.title,
    quoteText,
    authorDisplayName: byline,
    workId: work.id,
    visibility: "published",
    isRevealed: true,
  };
  return chapterIndex === null ? base : { ...base, chapterIndex };
}

function resolveWorkQuote(
  work: WorkProbe,
  byline: string,
  quoteText: string,
): SalonQuoteResolution {
  const publiclyDisplayable = work.visibility === "published";
  return {
    ok: true,
    value: {
      source: publiclyDisplayable ? publicWorkSource(work, byline, quoteText, null) : null,
      sourceWorkId: work.id,
      sourceRefJson: JSON.stringify({
        targetType: "work",
        workId: work.id,
        slug: work.slug,
        chapterIndex: null,
        quoteText,
      }),
      displayNameOverride: null,
      quoteText,
    },
  };
}

async function resolveWorkChapterQuote(
  client: Reader,
  work: WorkProbe,
  byline: string,
  quoteSource: NonNullable<CreateSalonPostInput["quoteSource"]>,
  visibility: "public" | "members_only",
  retainedSlug?: string,
): Promise<SalonQuoteResolution> {
  // An omitted `chapterIndex` means "the work's opening chapter": the contract
  // leaves the field optional, and the chapter gate must still answer without an
  // index. An explicitly malformed index is a hard 404 instead of being coerced.
  const chapterIndex =
    quoteSource.chapterIndex === undefined ? 1 : chapterIndexFrom(quoteSource.chapterIndex);
  if (chapterIndex === null) return fail(404, "chapter_not_found");
  const chapters = await loadQuotableChapters(client, work.id);
  const chapter =
    retainedSlug === undefined
      ? chapters[chapterIndex - 1]
      : chapters.find((c) => c.slug === retainedSlug);
  if (!chapter) return fail(404, "chapter_not_found");
  if (visibility === "public" && chapter.visibility !== "published") {
    return fail(403, "blind_work_public_quote_blocked");
  }
  const quoteText = quoteSource.quoteText;
  const publiclyDisplayable = work.visibility === "published" && chapter.visibility === "published";
  return {
    ok: true,
    value: {
      source: publiclyDisplayable ? publicWorkSource(work, byline, quoteText, chapterIndex) : null,
      sourceWorkId: work.id,
      sourceRefJson: JSON.stringify({
        targetType: "work_chapter",
        chapterSlug: chapter.slug,
        workId: work.id,
        slug: work.slug,
        chapterIndex,
        quoteText,
      }),
      displayNameOverride: null,
      quoteText,
    },
  };
}

async function resolveBookChapterQuote(
  client: Reader,
  actor: SessionActor,
  quoteSource: NonNullable<CreateSalonPostInput["quoteSource"]>,
  visibility: "public" | "members_only",
  retainedBookChapterId?: string,
): Promise<SalonQuoteResolution> {
  const book = await findReadingBookBySlug(client, quoteSource.slug);
  // §1.4 last row + `07` §4 R2: a withdrawn book is 404 for both visibilities
  // and indistinguishable from one that never existed. This is checked before
  // the public wall so `taken_down` wins over the generic public 403.
  if (!book || !readingLive(book)) return fail(404, "quote_source_not_found");
  // §1.4 — public posts can never carry a co-reading chapter (the contract
  // schema blocks the 400 path first; a direct call still lands on the 403 wall).
  if (visibility === "public") return fail(403, "reading_book_public_quote_blocked");
  const chapterIndex = chapterIndexFrom(quoteSource.chapterIndex);
  if (chapterIndex === null) return fail(404, "chapter_not_found");
  const enrollment = await findEnrollment(client, book.id, actor.id);
  if (!enrollment) return fail(403, "book_chapter_not_enrolled");
  const chapter = await findBookChapter(client, book.id, chapterIndex);
  if (!chapter || (retainedBookChapterId !== undefined && retainedBookChapterId !== chapter.id))
    return fail(404, "chapter_not_found");
  const quoteText = quoteSource.quoteText;
  return {
    ok: true,
    value: {
      source: null,
      sourceWorkId: null,
      sourceRefJson: JSON.stringify({
        targetType: "book_chapter",
        bookId: book.id,
        bookSlug: book.slug,
        chapterIndex,
        quoteText,
      }),
      displayNameOverride: null,
      quoteText,
    },
  };
}

/**
 * §1.4 quote gate. Resolves one quote target into the persisted snapshot or a
 * structured failure; never queries with an unsafe / ULID-shaped work slug.
 */
export async function resolveSalonQuoteSource(
  client: Reader,
  actor: SessionActor,
  quoteSource: NonNullable<CreateSalonPostInput["quoteSource"]>,
  visibility: "public" | "members_only",
  retainedSlug?: string,
  retainedBookChapterId?: string,
): Promise<SalonQuoteResolution> {
  if (quoteSource.targetType === "book_chapter") {
    return resolveBookChapterQuote(client, actor, quoteSource, visibility, retainedBookChapterId);
  }
  const { slug } = quoteSource;
  if (!isPublicWorkSlug(slug)) return fail(404, "quote_source_not_found");
  const work = await findQuotableWork(client, slug);
  if (!work || (work.visibility !== "published" && work.visibility !== "members_only")) {
    return fail(404, "quote_source_not_found");
  }
  if (visibility === "public" && work.visibility !== "published") {
    return fail(403, "blind_work_public_quote_blocked");
  }
  const byline = work.visibility === "published" ? await loadQuoteByline(client, work.id) : "";
  return quoteSource.targetType === "work"
    ? resolveWorkQuote(work, byline, quoteSource.quoteText)
    : resolveWorkChapterQuote(client, work, byline, quoteSource, visibility, retainedSlug);
}

export type ViewerSalonQuoteSource = Omit<PublicSalonQuoteSource, "visibility"> & {
  visibility: "published" | "members_only";
};

/**
 * List/detail batch projection for this viewer only. Like the audience row in
 * prepareProjection, normalize after authorization. Never cache across viewers.
 * One works query plus one credits query regardless of how many posts point at
 * the same work — callers must not fall back to N+1.
 *
 * `quoteText` is a placeholder (`""`) and `chapterIndex` is omitted because
 * the loader does not see the post: callers overlay the stored
 * `source_ref_json.quoteText` / `.chapterIndex` onto the returned source
 * before projecting `PublicSalonPostDto`.
 */
export async function loadSalonQuoteSourcesByWorkIds(
  client: LibsqlClient,
  workIds: readonly string[],
): Promise<Map<string, PublicSalonQuoteSource>>;
export async function loadSalonQuoteSourcesByWorkIds(
  client: LibsqlClient,
  workIds: readonly string[],
  viewer: SessionActor | null,
): Promise<Map<string, ViewerSalonQuoteSource>>;
export async function loadSalonQuoteSourcesByWorkIds(
  client: LibsqlClient,
  workIds: readonly string[],
  viewer: SessionActor | null = null,
): Promise<Map<string, ViewerSalonQuoteSource>> {
  const map = new Map<string, ViewerSalonQuoteSource>();
  const unique = [...new Set(workIds.filter((id) => typeof id === "string" && id.length > 0))];
  if (unique.length === 0) return map;
  const placeholders = unique.map(() => "?").join(",");
  const result = await client.execute({
    sql: `SELECT w.id AS id, w.slug AS slug, w.title AS title, w.visibility
            FROM works w
           WHERE w.id IN (${placeholders})
             AND (w.visibility = 'published' OR (? = 1 AND w.visibility = 'members_only'))`,
    args: [...unique, viewer?.status === "active" ? 1 : 0],
  });
  const rows = result.rows
    .map((row) => ({
      id: text(row["id"]),
      slug: text(row["slug"]),
      title: text(row["title"]),
      visibility: row["visibility"],
    }))
    .filter((row) => row.id.length > 0 && isPublicWorkSlug(row.slug));
  if (rows.length === 0) return map;
  const credits = await loadWorkCreditsByWorkIds(
    client,
    rows.map((row) => row.id),
  );
  for (const row of rows) {
    const byline = (credits.get(row.id) ?? [])
      .filter((credit) => credit.author.claimed_by_user_id !== null)
      .map((credit) => credit.author.display_name.trim())
      .filter((name) => name.length > 0)
      .join(SALON_QUOTE_BYLINE_SEPARATOR);
    map.set(row.id, {
      slug: row.slug,
      title: row.title,
      quoteText: "",
      authorDisplayName: byline,
      workId: row.id,
      visibility: row.visibility === "members_only" ? "members_only" : "published",
      isRevealed: true,
    });
  }
  return map;
}

/** Validate the parent even for whole-work quotes. Never fall back to a chapter ordinal. */
export function salonChapterSlug(
  raw: unknown,
  workId: unknown,
  workSlug?: unknown,
): string | null | false {
  if (raw == null) return null;
  if (typeof raw !== "string") return false;
  try {
    const ref = JSON.parse(raw);
    const isChapter = ref.targetType === "work_chapter" || ref.chapterSlug != null;
    if (ref.targetType !== "work" && !isChapter) return null;
    if (typeof workId !== "string" || ("workId" in ref && ref.workId !== workId)) return false;
    if (!("workId" in ref) && workSlug !== undefined && "slug" in ref && ref.slug !== workSlug)
      return false;
    if (!isChapter) return null;
    return typeof ref.chapterSlug === "string" && ref.chapterSlug.length > 0
      ? ref.chapterSlug
      : false;
  } catch {
    return false;
  }
}
