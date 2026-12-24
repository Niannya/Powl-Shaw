import { z } from "@powlshaw/contracts";
import type { LibsqlClient } from "../db";
import { WITHDRAWN_BUBBLE_PLACEHOLDER } from "../reading/bubbles";
import { readingInteractionSql } from "../reading/permissions";

export const circleRefs = z
  .array(z.object({ kind: z.enum(["bubble", "excerpt"]), entityRef: z.string().min(1).max(128) }))
  .max(100);
type Refs = z.infer<typeof circleRefs>;

// Keep the candidate set on the left. Each candidate needs at most one
// indexed lookup per table, including the unique book/user enrollment.
const visible = `SELECT f.*,
 CASE WHEN f.kind='bubble' AND m.target_type='book_chapter'
 AND m.visibility='co_reading_shared' AND m.note_text<>?
 AND (f.root_ref IS NULL OR m.target_id=f.root_ref) AND ${readingInteractionSql()} THEN 1
 WHEN f.kind='excerpt' AND x.visibility IN ('public','members_only')
 AND (f.root_ref IS NULL OR x.share_id=f.root_ref) THEN 1 ELSE 0 END AS allowed,
 COALESCE(m.display_name, u_ex.profile_nickname, '共读成员') AS author_name,
 COALESCE(m.quote_exact, x.quote_text, '') AS quote_text,
 COALESCE(m.note_text, x.note_text, '') AS note_text,
 b.id AS book_id,
 b.slug AS book_slug,
 COALESCE(b.title, s_ex.title, '') AS book_title,
 COALESCE(ch.chapter_index, 1) AS chapter_index
 FROM candidates f
 LEFT JOIN margin_bubbles m ON f.kind='bubble' AND m.id=f.entity_ref
 LEFT JOIN reading_chapters ch ON ch.id=m.target_id
 LEFT JOIN reading_books b ON b.id=ch.book_id
 LEFT JOIN users viewer ON viewer.id=?
 LEFT JOIN reading_enrollments enr ON enr.book_id=b.id AND enr.user_id=viewer.id
 LEFT JOIN local_reading_excerpts x ON f.kind='excerpt' AND x.id=f.entity_ref
 LEFT JOIN local_reading_shares s_ex ON s_ex.id=x.share_id
 LEFT JOIN users u_ex ON u_ex.id=x.user_id
 ORDER BY f.seq DESC`;

export async function circleFeed(client: LibsqlClient, userId: string, cursor: number) {
  const result = await client.execute({
    sql: `WITH candidates AS (
 SELECT seq,kind,entity_ref,root_ref,created_at FROM mobile_circle_feed
 WHERE seq<? ORDER BY seq DESC LIMIT 30
 ) ${visible}`,
    args: [cursor, WITHDRAWN_BUBBLE_PLACEHOLDER, userId],
  });
  const items = result.rows
    .filter((row) => Number(row["allowed"]) === 1)
    .map((row) => ({
      seq: Number(row["seq"]),
      kind: row["kind"],
      entityRef: row["entity_ref"],
      rootRef: row["root_ref"],
      createdAt: row["created_at"],
      author: String(row["author_name"] ?? "共读成员"),
      quote: String(row["quote_text"] ?? ""),
      note: String(row["note_text"] ?? ""),
      bookId: row["book_id"] ? String(row["book_id"]) : null,
      bookSlug: row["book_slug"] ? String(row["book_slug"]) : null,
      bookTitle: String(row["book_title"] ?? ""),
      chapterIndex: Number(row["chapter_index"] ?? 1),
    }));
  const last = result.rows.at(-1);
  return { items, cursor: last ? Number(last["seq"]) : null, hasMore: result.rows.length === 30 };
}

export async function validateCircle(client: LibsqlClient, userId: string, refs: Refs) {
  if (!refs.length) return { valid: [] };
  const result = await client.execute({
    sql: `WITH candidates AS (
 SELECT -CAST(key AS INTEGER) AS seq,json_extract(value,'$.kind') AS kind,
 json_extract(value,'$.entityRef') AS entity_ref,NULL AS root_ref FROM json_each(?)
 ) ${visible}`,
    args: [JSON.stringify(refs), WITHDRAWN_BUBBLE_PLACEHOLDER, userId],
  });
  return {
    valid: result.rows
      .filter((row) => Number(row["allowed"]) === 1)
      .map((row) => refs[-Number(row["seq"])]),
  };
}
