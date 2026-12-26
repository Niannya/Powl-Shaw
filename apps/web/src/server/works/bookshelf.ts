/**
 * Per-account private bookshelf (renewal task-4).
 *
 * Ownership is `work_marks.user_id`, never `author_id`: the public 点格子 wall
 * remains author-scoped (`author-profile.ts`), while this shelf is the reader's
 * own list across every pen name. `is_public` is deliberately ignored here —
 * making a mark private only removes it from the public wall, not from its
 * owner's shelf.
 *
 * Target visibility reuses the existing read policies:
 * - works follow `audienceCanSee` (`works/adjacent.ts`): published for everyone,
 *   `members_only` only for an active account; draft / pending / sealed never.
 * - reading books follow the co-reading gate: a `taken_down` book is not listed.
 *
 * The query is scoped to the acting `user_id` and selects only that account's
 * `short_memo`/tags; it never joins another user's row or exposes an account id.
 */
import type { WorkMarkRow } from "@powlshaw/contracts";
import {
  WORK_MARK_MAX_MEMO_LENGTH,
  WORK_MARK_MAX_TAG_LENGTH,
  WORK_MARK_MAX_TAGS,
} from "@powlshaw/contracts";

import type { LibsqlClient } from "../db/index.ts";
import { readNumber, readString } from "./adjacent.ts";

type RowRecord = Record<string, unknown>;

export type BookshelfReadStatus = NonNullable<WorkMarkRow["read_status"]>;
export type BookshelfFilter = "all" | BookshelfReadStatus | "liked";

export interface BookshelfViewer {
  readonly id: string;
  /** `users.status`; only `active` may see `members_only` works. */
  readonly status: string;
}

export interface BookshelfItem {
  readonly id: string;
  readonly targetType: "work" | "reading_book";
  readonly slug: string;
  readonly title: string;
  readonly readStatus: BookshelfReadStatus | null;
  readonly liked: boolean;
  readonly tags: readonly string[];
  readonly shortMemo: string;
  readonly updatedAt: string;
}

export interface BookshelfCounts {
  readonly all: number;
  readonly wish: number;
  readonly reading: number;
  readonly done: number;
  readonly liked: number;
}

export interface BookshelfView {
  readonly items: readonly BookshelfItem[];
  readonly counts: BookshelfCounts;
}

function parseTags(raw: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const tags: string[] = [];
  for (const value of parsed) {
    if (typeof value !== "string") continue;
    const tag = value.trim();
    if (tag.length === 0 || tag.length > WORK_MARK_MAX_TAG_LENGTH) continue;
    tags.push(tag);
    if (tags.length >= WORK_MARK_MAX_TAGS) break;
  }
  return tags;
}

function normalizedReadStatus(raw: string): BookshelfReadStatus | null {
  return raw === "wish" || raw === "reading" || raw === "done" ? raw : null;
}

/** Mirrors `audienceCanSee` without materializing a full `WorkRow`. */
function workVisibleTo(visibility: string, viewer: BookshelfViewer): boolean {
  if (visibility === "published") return true;
  return visibility === "members_only" && viewer.status === "active";
}

export async function loadBookshelf(
  client: Pick<LibsqlClient, "execute">,
  viewer: BookshelfViewer,
): Promise<BookshelfView> {
  const result = await client.execute({
    sql: `SELECT m.id AS id,
                 m.target_type AS target_type,
                 m.liked AS liked,
                 m.read_status AS read_status,
                 m.tags_json AS tags_json,
                 m.short_memo AS short_memo,
                 m.updated_at AS updated_at,
                 w.slug AS work_slug,
                 w.title AS work_title,
                 w.visibility AS work_visibility,
                 b.slug AS book_slug,
                 b.title AS book_title,
                 b.status AS book_status
            FROM work_marks m
            LEFT JOIN works w ON m.target_type = 'work' AND w.id = m.target_id
            LEFT JOIN reading_books b ON m.target_type = 'reading_book' AND b.id = m.target_id AND b.deleted_at IS NULL
           WHERE m.user_id = ?
           ORDER BY m.updated_at DESC, m.id DESC`,
    args: [viewer.id],
  });

  const items: BookshelfItem[] = [];
  for (const row of result.rows as readonly RowRecord[]) {
    const targetType = readString(row, "target_type");
    if (targetType !== "work" && targetType !== "reading_book") continue;

    let slug: string;
    let title: string;
    if (targetType === "work") {
      const visibility = readString(row, "work_visibility");
      if (!workVisibleTo(visibility, viewer)) continue;
      slug = readString(row, "work_slug");
      title = readString(row, "work_title");
    } else {
      const status = readString(row, "book_status");
      if (status.length === 0 || status === "taken_down") continue;
      slug = readString(row, "book_slug");
      title = readString(row, "book_title");
    }
    if (slug.length === 0 || title.length === 0) continue;

    const memo = readString(row, "short_memo");
    items.push({
      id: readString(row, "id"),
      targetType,
      slug,
      title,
      readStatus: normalizedReadStatus(readString(row, "read_status")),
      liked: readNumber(row, "liked") === 1,
      tags: parseTags(readString(row, "tags_json")),
      shortMemo:
        memo.length <= WORK_MARK_MAX_MEMO_LENGTH ? memo : memo.slice(0, WORK_MARK_MAX_MEMO_LENGTH),
      updatedAt: readString(row, "updated_at"),
    });
  }

  return {
    items,
    counts: {
      all: items.length,
      wish: items.filter((item) => item.readStatus === "wish").length,
      reading: items.filter((item) => item.readStatus === "reading").length,
      done: items.filter((item) => item.readStatus === "done").length,
      liked: items.filter((item) => item.liked).length,
    },
  };
}

export function filterBookshelfItems(
  items: readonly BookshelfItem[],
  filter: BookshelfFilter,
): readonly BookshelfItem[] {
  if (filter === "all") return items;
  if (filter === "liked") return items.filter((item) => item.liked);
  return items.filter((item) => item.readStatus === filter);
}
