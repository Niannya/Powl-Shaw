import "server-only";

import { cacheLife, cacheTag } from "next/cache";
import {
  CACHE_TAGS,
  isCacheTag,
  type ReadingBookOverviewDto,
  type ReadingProgressMatrixPrivateDto,
} from "@powlshaw/contracts";
import { getDatabase } from "@/server/db";
import {
  loadRecentBookBubbles,
  type RecentReadingBubblePreviewDto,
} from "@/server/reading/bubble-queries";
import {
  listPublicReadingBooks,
  loadReadingBookOverview,
  loadViewerReadingOverview,
  loadReadingProgressMatrix,
  type PublicReadingBookListItemDto,
} from "@/server/reading/queries";
import { getOptionalServerActor } from "../desk/_data";
import { findReadingBookBySlug, readingLive, readingLiveSql } from "@/server/reading/permissions";
import { opaqueAccountScope, type SessionActor } from "@/server/auth/session";

export interface ViewerAuthorOption {
  readonly slug: string;
  readonly displayName: string;
  readonly linkVisibility: "public_grouped" | "strictly_isolated";
}

export interface ReadingBookPrivateContext {
  readonly isLoggedIn: boolean;
  readonly actorUsername: string | null;
  readonly actorAccountScope?: string | null;
  readonly ownAuthors: readonly ViewerAuthorOption[];
  readonly myEnrolledAuthorSlug: string | null;
  readonly matrix: ReadingProgressMatrixPrivateDto | null;
  readonly recentBubbles: readonly RecentReadingBubblePreviewDto[] | null;
}

export interface ReadingHallPrivateContext {
  readonly isLoggedIn: boolean;
  readonly actorUsername: string | null;
  readonly actorAccountScope?: string | null;
  readonly ownAuthors: readonly ViewerAuthorOption[];
  readonly enrolledBySlug: Readonly<
    Record<
      string,
      {
        readonly lastChapterIndex: number;
        readonly currentChapterIndex: number;
        readonly lastReadAt: string;
        readonly spoilerLockEnabled: boolean;
      }
    >
  >;
}

async function loadReadingBookOverviewCached(
  bookSlug: string,
): Promise<ReadingBookOverviewDto | null> {
  "use cache";
  cacheLife("hours");
  try {
    cacheTag(CACHE_TAGS.reading(bookSlug));
  } catch {
    return null;
  }
  const handle = await getDatabase();
  return loadReadingBookOverview(handle.client, bookSlug);
}

/**
 * 07 §4 R2 / state-core guard: check live `taken_down` status BEFORE entering the
 * cached overview so an emergency copyright takedown blocks at second zero.
 */
export async function loadReadingBookOverviewSafe(bookSlug: string): Promise<{
  readonly overview: ReadingBookOverviewDto;
  readonly accessMode: "enrolled_only" | "concluded_members_readonly";
} | null> {
  if (!isCacheTag(`reading:${bookSlug}`)) {
    return null;
  }
  const handle = await getDatabase();
  const liveBook = await findReadingBookBySlug(handle.client, bookSlug);
  if (!liveBook || !readingLive(liveBook)) {
    return null;
  }
  // A soft-deleted book is visible only to existing members, outside the public cache.
  const viewer = liveBook.deleted_at == null ? null : await getOptionalServerActor();
  const overview =
    liveBook.deleted_at == null
      ? await loadReadingBookOverviewCached(bookSlug)
      : viewer && (await loadViewerReadingOverview(handle.client, viewer.id, bookSlug));
  if (!overview) return null;
  return {
    overview,
    accessMode: liveBook.access_mode,
  };
}

export async function loadReadingCatalogLive(): Promise<readonly PublicReadingBookListItemDto[]> {
  const handle = await getDatabase();
  return listPublicReadingBooks(handle.client);
}

export async function loadViewerAuthors(actorId: string): Promise<readonly ViewerAuthorOption[]> {
  const handle = await getDatabase();
  const result = await handle.client.execute({
    sql: `SELECT slug, display_name, link_visibility
            FROM authors
           WHERE claimed_by_user_id = ?
           ORDER BY created_at ASC, id ASC`,
    args: [actorId],
  });
  return result.rows.map((row) => ({
    slug: String(row["slug"] ?? ""),
    displayName: String(row["display_name"] ?? ""),
    linkVisibility:
      String(row["link_visibility"] ?? "") === "strictly_isolated"
        ? "strictly_isolated"
        : "public_grouped",
  }));
}

export async function loadReadingHallPrivateContext(
  actor: SessionActor | null,
): Promise<ReadingHallPrivateContext> {
  if (!actor) {
    return {
      isLoggedIn: false,
      actorUsername: null,
      actorAccountScope: null,
      ownAuthors: [],
      enrolledBySlug: {},
    };
  }
  const handle = await getDatabase();
  const [ownAuthors, enrollRows] = await Promise.all([
    loadViewerAuthors(actor.id),
    handle.client.execute({
      sql: `SELECT b.slug, b.total_chapters,
                   enr.last_chapter_index, enr.current_chapter_index,
                   enr.last_read_at, enr.updated_at
              FROM reading_enrollments enr
              JOIN reading_books b ON b.id = enr.book_id
             WHERE enr.user_id = ? AND ${readingLiveSql}`,
      args: [actor.id],
    }),
  ]);
  const enrolledBySlug: Record<
    string,
    {
      readonly lastChapterIndex: number;
      readonly currentChapterIndex: number;
      readonly lastReadAt: string;
      readonly spoilerLockEnabled: boolean;
    }
  > = {};
  for (const row of enrollRows.rows) {
    const slug = String(row["slug"] ?? "");
    if (!slug) continue;
    const totalChapters = Number(row["total_chapters"] ?? 0);
    const rawLast = Math.max(1, Number(row["last_chapter_index"] ?? 1));
    const rawCurrent = Math.max(1, Number(row["current_chapter_index"] ?? rawLast));
    const clamp = (val: number) => (totalChapters > 0 ? Math.min(val, totalChapters) : val);
    const lastChapterIndex = clamp(rawLast);
    const currentChapterIndex = clamp(rawCurrent);
    const lastReadAt =
      typeof row["last_read_at"] === "string" && row["last_read_at"].length > 0
        ? row["last_read_at"]
        : String(row["updated_at"] ?? "");
    enrolledBySlug[slug] = {
      lastChapterIndex,
      currentChapterIndex,
      lastReadAt,
      spoilerLockEnabled: false,
    };
  }
  return {
    isLoggedIn: true,
    actorUsername: actor.username,
    actorAccountScope: opaqueAccountScope(actor.id),
    ownAuthors,
    enrolledBySlug,
  };
}

export async function loadMyEnrolledAuthorSlug(
  actorId: string,
  bookSlug: string,
): Promise<string | null> {
  const handle = await getDatabase();
  const res = await handle.client.execute({
    sql: `SELECT a.slug AS author_slug
            FROM reading_enrollments enr
            JOIN reading_books b ON b.id = enr.book_id
            LEFT JOIN authors a ON a.id = enr.author_id
           WHERE b.slug = ? AND enr.user_id = ? AND ${readingLiveSql}
           LIMIT 1`,
    args: [bookSlug, actorId],
  });
  const rawSlug = res.rows[0]?.["author_slug"];
  return typeof rawSlug === "string" && rawSlug.length > 0 ? rawSlug : null;
}

export async function loadReadingBookPrivateContext(
  actor: SessionActor | null,
  bookSlug: string,
): Promise<ReadingBookPrivateContext> {
  if (!actor) {
    return {
      isLoggedIn: false,
      actorUsername: null,
      actorAccountScope: null,
      ownAuthors: [],
      myEnrolledAuthorSlug: null,
      matrix: null,
      recentBubbles: null,
    };
  }
  const handle = await getDatabase();
  const [ownAuthors, matrix, recentBubbles, myAuthorRes] = await Promise.all([
    loadViewerAuthors(actor.id),
    loadReadingProgressMatrix(handle.client, actor.id, bookSlug),
    loadRecentBookBubbles(handle.client, actor.id, bookSlug, 8),
    handle.client.execute({
      sql: `SELECT a.slug AS author_slug
              FROM reading_enrollments enr
              JOIN reading_books b ON b.id = enr.book_id
              LEFT JOIN authors a ON a.id = enr.author_id
             WHERE b.slug = ? AND enr.user_id = ? AND ${readingLiveSql}
             LIMIT 1`,
      args: [bookSlug, actor.id],
    }),
  ]);
  const rawSlug = myAuthorRes.rows[0]?.["author_slug"];
  return {
    isLoggedIn: true,
    actorUsername: actor.username,
    actorAccountScope: opaqueAccountScope(actor.id),
    ownAuthors,
    myEnrolledAuthorSlug: typeof rawSlug === "string" && rawSlug.length > 0 ? rawSlug : null,
    matrix,
    recentBubbles,
  };
}
