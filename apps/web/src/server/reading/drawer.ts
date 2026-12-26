import { pendingCount } from "../askbox/policy";
/**
 * P5.4 — 03 §3.3 private drawer. Every caller must use private, no-store HTTP
 * headers; this projection intentionally never includes user IDs or ownership
 * columns. Draft bodies are private even when their book is publicly readable.
 */
import type { LibsqlClient } from "../db/index.ts";

type Reader = Pick<LibsqlClient, "execute">;

export const WITHDRAWN_BUBBLE_PLACEHOLDER = "[批注已撤回]";

export interface PrivateDrawerEssayDraft {
  readonly essayRef: string;
  readonly bookSlug: string;
  readonly bookTitle: string;
  readonly title: string;
  readonly contentHtml: string;
  readonly contentDocJson: string;
  readonly hasSpoilerWarning: boolean;
  readonly maxSpoilerChapterIndex: number | null;
  readonly updatedDateLabel: string;
}

export interface PrivateDrawerBubble {
  readonly bubbleRef: string;
  readonly targetType: "work" | "work_chapter" | "book_chapter";
  readonly noteText: string;
  readonly isWithdrawnPlaceholder: boolean;
  readonly createdDateLabel: string;
  readonly bookSlug: string | null;
  readonly chapterIndex: number | null;
}

export interface PrivateDrawerView {
  readonly drafts: readonly PrivateDrawerEssayDraft[];
  readonly myBubbles: readonly PrivateDrawerBubble[];
  readonly pendingAskboxCount: number;
}

function stringValue(value: unknown): string {
  return typeof value === "string" ? value : String(value ?? "");
}

function numberValue(value: unknown): number {
  return Number(value ?? 0);
}

export async function loadPrivateDrawer(
  client: Reader,
  actorId: string,
): Promise<PrivateDrawerView> {
  const [draftRows, bubbleRows, askboxCount] = await Promise.all([
    client.execute({
      sql: `SELECT e.id, e.title, e.content_html, e.content_doc_json, e.has_spoiler_warning,
                   e.max_spoiler_chapter_index, e.updated_at, b.slug AS book_slug, b.title AS book_title
            FROM reading_essays e
            JOIN authors a ON a.id = e.author_id
            JOIN reading_books b ON b.id = e.book_id
            LEFT JOIN users viewer ON viewer.id = ?
            LEFT JOIN reading_enrollments enr ON enr.book_id = b.id AND enr.user_id = viewer.id
           WHERE a.claimed_by_user_id = ? AND e.visibility = 'members_only'
             AND b.status IN ('recruiting', 'active', 'concluded') AND b.taken_down_at IS NULL
             AND COALESCE(b.deleted_from_status, '') <> 'taken_down'
             AND (b.deleted_at IS NULL OR
               (COALESCE(viewer.status = 'active' AND viewer.is_active = 1, 0) AND enr.id IS NOT NULL))
           ORDER BY e.updated_at DESC, e.id DESC
           LIMIT 50`,
      args: [actorId, actorId],
    }),
    client.execute({
      sql: `SELECT m.id, m.target_type, m.note_text, m.created_at,
                   CASE WHEN rb.status IN ('recruiting', 'active', 'concluded')
                              AND rb.taken_down_at IS NULL
                              AND COALESCE(rb.deleted_from_status, '') <> 'taken_down'
                              AND (rb.deleted_at IS NULL OR
                                (COALESCE(viewer.status = 'active' AND viewer.is_active = 1, 0)
                                  AND enr.id IS NOT NULL))
                        THEN rb.slug END AS book_slug,
                   rc.chapter_index
            FROM margin_bubbles m
            LEFT JOIN reading_chapters rc
              ON m.target_type = 'book_chapter' AND rc.id = m.target_id
             LEFT JOIN users viewer ON viewer.id = ?
             LEFT JOIN reading_enrollments enr
               ON enr.book_id = rc.book_id AND enr.user_id = viewer.id
            LEFT JOIN reading_books rb
               ON rb.id = rc.book_id AND rb.status IN ('recruiting', 'active', 'concluded')
              AND rb.taken_down_at IS NULL
              AND COALESCE(rb.deleted_from_status, '') <> 'taken_down'
              AND (rb.deleted_at IS NULL OR
                (COALESCE(viewer.status = 'active' AND viewer.is_active = 1, 0)
                  AND enr.id IS NOT NULL))
           WHERE m.user_id = ?
           ORDER BY m.created_at DESC, m.id DESC
           LIMIT 50`,
      args: [actorId, actorId],
    }),
    pendingCount(client, actorId),
  ]);

  return {
    drafts: draftRows.rows.map((row) => ({
      essayRef: stringValue(row["id"]),
      bookSlug: stringValue(row["book_slug"]),
      bookTitle: stringValue(row["book_title"]),
      title: stringValue(row["title"]),
      contentHtml: stringValue(row["content_html"]),
      contentDocJson: stringValue(row["content_doc_json"]),
      hasSpoilerWarning: numberValue(row["has_spoiler_warning"]) === 1,
      maxSpoilerChapterIndex:
        row["max_spoiler_chapter_index"] === null
          ? null
          : numberValue(row["max_spoiler_chapter_index"]),
      updatedDateLabel: stringValue(row["updated_at"]).slice(0, 10),
    })),
    myBubbles: bubbleRows.rows.map((row) => {
      const noteText = stringValue(row["note_text"]);
      return {
        bubbleRef: stringValue(row["id"]),
        targetType: stringValue(row["target_type"]) as PrivateDrawerBubble["targetType"],
        noteText,
        isWithdrawnPlaceholder: noteText === WITHDRAWN_BUBBLE_PLACEHOLDER,
        createdDateLabel: stringValue(row["created_at"]).slice(0, 10),
        bookSlug: typeof row["book_slug"] === "string" ? row["book_slug"] : null,
        chapterIndex:
          typeof row["book_slug"] === "string" ? numberValue(row["chapter_index"]) : null,
      };
    }),
    pendingAskboxCount: askboxCount,
  };
}
