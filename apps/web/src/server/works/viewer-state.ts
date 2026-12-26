/**
 * P2 — 04 §3.2 / P0-06: private viewer state keyed by the immutable `works.slug`.
 *
 * The endpoint is only reachable for an authenticated session. It never exposes
 * a work that the caller cannot already read: non-authors get `null` for drafts
 * and sealed works, and the private pen-name links
 * are only populated for an actual credited work author.
 *
 * Margin bubbles belong to module 07; until that module lands the field is an
 * empty list rather than a half-leaking cross-module query.
 */
import {
  type MarginBubbleViewDto,
  type PrivateWorkViewerStateDto,
  type PublicAuthorLinkDto,
  type WorkMarkRow,
} from "@powlshaw/contracts";

import type { LibsqlClient } from "../db/index.ts";
import { loadWorkBySlug } from "./adjacent.ts";
import { loadWorkCredits, type WorkCredit } from "./credits.ts";
import { readNumber, readString } from "./drafts.ts";
import { isPublicWorkSlug, isUlidLike } from "./ids.ts";
import { canSelfWithdrawWork } from "./withdraw.ts";
import { listWorkMarginBubbles } from "../reading/bubble-queries.ts";

export interface WorkViewer {
  readonly id: string;
  /** A session actor's `users.status`; only `active` counts as a member. */
  readonly status: string;
}

export interface ViewerStateParams {
  readonly slug: string;
  readonly viewer: WorkViewer;
  readonly now?: Date;
  readonly chapterSlug?: string | null;
}

function visibleTo(viewer: WorkViewer, work: { visibility: string }, isAuthor: boolean): boolean {
  if (isAuthor) return true;
  if (viewer.status !== "active") return false;
  return work.visibility === "published" || work.visibility === "members_only";
}

function ownAuthors(credits: readonly WorkCredit[], userId: string): PublicAuthorLinkDto[] {
  const seen = new Set<string>();
  const authors: PublicAuthorLinkDto[] = [];
  for (const credit of credits) {
    if (credit.author.claimed_by_user_id !== userId) continue;
    if (seen.has(credit.author.id)) continue;
    seen.add(credit.author.id);
    authors.push({ slug: credit.author.slug, displayName: credit.author.display_name });
  }
  return authors;
}

function parseTags(raw: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((tag): tag is string => typeof tag === "string").slice(0, 5);
}

interface MarkRow {
  readonly liked: boolean;
  readonly readStatus: WorkMarkRow["read_status"];
  readonly tags: string[];
  readonly shortMemo: string;
  readonly isPublic: boolean;
  readonly authorSlug: string | null;
}

async function loadPrivateMark(
  client: LibsqlClient,
  workId: string,
  userId: string,
): Promise<MarkRow | null> {
  const result = await client.execute({
    sql: `SELECT m.liked, m.read_status, m.tags_json, m.short_memo, m.is_public, a.slug AS author_slug
            FROM work_marks m
            LEFT JOIN authors a ON a.id = m.author_id
           WHERE m.user_id = ? AND m.target_type = 'work' AND m.target_id = ?
           LIMIT 1`,
    args: [userId, workId],
  });
  const row = result.rows[0];
  if (!row) return null;
  const readStatus = row["read_status"];
  return {
    liked: readNumber(row["liked"]) === 1,
    readStatus:
      readStatus === "wish" || readStatus === "reading" || readStatus === "done"
        ? readStatus
        : null,
    tags: parseTags(readString(row["tags_json"])),
    shortMemo: readString(row["short_memo"]),
    isPublic: readNumber(row["is_public"]) === 1,
    authorSlug: row["author_slug"] === null ? null : readString(row["author_slug"]),
  };
}

/**
 * Loads the private state or `null` when the slug is unusable or the caller
 * cannot see the work. Callers translate `null` to a uniform 404.
 */
export async function loadPrivateWorkViewerState(
  client: LibsqlClient,
  params: ViewerStateParams,
): Promise<PrivateWorkViewerStateDto | null> {
  if (!isPublicWorkSlug(params.slug) || isUlidLike(params.slug)) return null;
  const work = await loadWorkBySlug(client, params.slug);
  if (work === null) return null;

  const credits = await loadWorkCredits(client, work.id);
  const mine = ownAuthors(credits, params.viewer.id);
  const isWorkAuthor = mine.length > 0;
  if (!visibleTo(params.viewer, work, isWorkAuthor)) return null;

  const [mark, canWithdraw] = await Promise.all([
    loadPrivateMark(client, work.id, params.viewer.id),
    isWorkAuthor
      ? canSelfWithdrawWork(client, work.id, params.viewer.id, params.now ?? new Date())
      : Promise.resolve(false),
  ]);

  let bubbles: MarginBubbleViewDto[] = [];
  if (work.visibility === "published" || work.visibility === "members_only") {
    let chapterId = work.id;
    let targetType: "work" | "work_chapter" = "work";
    if (params.chapterSlug) {
      const chapter = await client.execute({
        sql: `SELECT id FROM work_chapters
               WHERE work_id = ? AND slug = ? AND visibility IN ('published', 'members_only')
               LIMIT 1`,
        args: [work.id, params.chapterSlug],
      });
      chapterId = chapter.rows[0]?.["id"] === undefined ? "" : String(chapter.rows[0]["id"]);
      targetType = "work_chapter";
    }
    bubbles =
      chapterId === ""
        ? []
        : await listWorkMarginBubbles(client, params.viewer.id, targetType, chapterId);
  }

  return {
    workSlug: work.slug,
    isWorkAuthor,
    canSelfWithdrawToDraft: canWithdraw,
    blindStageAliasCode: null,
    ownAuthors: mine,
    myMark: mark,
    bubbles,
  };
}
