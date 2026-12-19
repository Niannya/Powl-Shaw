import { notificationAccess } from "../askbox/policy";
import { WITHDRAWN_BUBBLE_PLACEHOLDER } from "../reading/bubbles.ts";
import { READING_GATE_SQL } from "../reading/permissions.ts";
/**
 * P5.4 — 03 §3.3/§4 R4 private inbox and per-author RSS token management.
 *
 * All read models are scoped by recipient_user_id in SQL. Ownership columns and
 * internal author/user IDs never enter the DTOs; tokens are returned exactly once
 * and only their SHA-256 digest is persisted.
 */
import { createHash } from "node:crypto";
import { generateInboxRssToken } from "../auth/tokens.ts";

import type { InboxPageViewDto, InboxSummaryDto, NotificationRow } from "@powlshaw/contracts";

import type { LibsqlClient } from "../db/index.ts";

const INBOX_BUBBLE_ACCESS_SQL = `(
  n.target_type <> 'bubble'
  OR EXISTS (
    SELECT 1 FROM margin_bubbles mb
     WHERE mb.id = n.target_id
       AND mb.note_text <> '${WITHDRAWN_BUBBLE_PLACEHOLDER}'
       AND (
         mb.target_type <> 'book_chapter'
         OR EXISTS (
           SELECT 1 FROM reading_chapters ch
           JOIN reading_books b ON b.id = ch.book_id
           LEFT JOIN reading_enrollments enr
             ON enr.book_id = b.id AND enr.user_id = n.recipient_user_id
          WHERE ch.id = mb.target_id
            AND b.status <> 'taken_down'
            AND b.deleted_at IS NULL
            AND (${READING_GATE_SQL} OR (enr.id IS NULL AND mb.user_id = n.recipient_user_id))
         )
       )
  )
)`;

type Reader = Pick<LibsqlClient, "execute">;

export type InboxPageResult =
  | ({ readonly ok: true } & InboxPageViewDto)
  | { readonly ok: false; readonly code: "author_invalid"; readonly status: 403 };

export type SetInboxRssTokenResult =
  | { readonly ok: true; readonly token: string }
  | { readonly ok: false; readonly code: "author_invalid"; readonly status: 403 };

function stringValue(value: unknown): string {
  return typeof value === "string" ? value : String(value ?? "");
}

function numberValue(value: unknown): number {
  return Number(value ?? 0);
}

export async function loadInboxSummary(client: Reader, actorId: string): Promise<InboxSummaryDto> {
  const result = await client.execute({
    sql: `SELECT COUNT(*) AS total FROM notifications n
           WHERE ${notificationAccess()} AND ${INBOX_BUBBLE_ACCESS_SQL} AND recipient_user_id = ? AND read_at IS NULL`,
    args: [actorId],
  });
  return { unreadCount: numberValue(result.rows[0]?.["total"]) };
}

export async function loadInboxPage(
  client: Reader,
  actorId: string,
  options: { filter: "all" | "unread"; authorSlug?: string | null },
): Promise<InboxPageResult> {
  const selectedAuthorSlug = options.authorSlug ?? null;
  let selectedAuthorId: string | null = null;
  if (selectedAuthorSlug !== null) {
    const author = await client.execute({
      sql: "SELECT id FROM authors WHERE slug = ? AND claimed_by_user_id = ? LIMIT 1",
      args: [selectedAuthorSlug, actorId],
    });
    const id = author.rows[0]?.["id"];
    if (typeof id !== "string") return { ok: false, code: "author_invalid", status: 403 };
    selectedAuthorId = id;
  }

  const [authorRows, summary, tokenRows, itemRows] = await Promise.all([
    client.execute({
      sql: `SELECT slug, display_name FROM authors
             WHERE claimed_by_user_id = ? ORDER BY display_name ASC, slug ASC`,
      args: [actorId],
    }),
    loadInboxSummary(client, actorId),
    client.execute({
      sql: "SELECT inbox_rss_token_hash FROM users WHERE id = ? LIMIT 1",
      args: [actorId],
    }),
    client.execute({
      sql: `SELECT n.id, n.type,
                   CASE
                     WHEN EXISTS (SELECT 1 FROM users actor_u WHERE actor_u.username = n.actor_display)
                      AND NOT (
                        (n.target_type = 'comment' AND EXISTS (
                          SELECT 1 FROM comments c
                           WHERE c.id = n.target_id AND c.author_id IS NOT NULL AND c.display_name = n.actor_display
                        ))
                        OR (n.target_type = 'review' AND (
                          EXISTS (
                            SELECT 1 FROM reviews r
                             WHERE r.id = n.target_id AND r.judge_display_name = n.actor_display
                          )
                          OR EXISTS (
                            SELECT 1 FROM review_postscripts rp
                             WHERE rp.review_id = n.target_id AND rp.author_id IS NOT NULL AND rp.display_alias = n.actor_display
                          )
                        ))
                        OR (n.target_type = 'salon_post' AND (
                          EXISTS (
                            SELECT 1 FROM salon_posts sp
                             WHERE sp.id = n.target_id AND sp.author_id IS NOT NULL AND sp.display_name = n.actor_display
                          )
                          OR EXISTS (
                            SELECT 1 FROM salon_replies sr
                             WHERE sr.post_id = n.target_id AND sr.author_id IS NOT NULL AND sr.display_name = n.actor_display
                          )
                        ))
                        OR (n.target_type = 'bubble' AND (
                          EXISTS (
                            SELECT 1 FROM margin_bubbles mb
                             WHERE mb.id = n.target_id AND mb.author_id IS NOT NULL AND mb.display_name = n.actor_display
                          )
                          OR EXISTS (
                            SELECT 1 FROM margin_bubble_replies mbr
                             WHERE mbr.bubble_id = n.target_id AND mbr.author_id IS NOT NULL AND mbr.display_name = n.actor_display
                          )
                        ))
                      )
                     THEN '成员'
                     ELSE n.actor_display
                   END AS actor_display,
                   n.target_type, n.target_url, n.excerpt,
                   n.created_at, n.read_at, a.slug AS author_slug, a.display_name AS author_display_name
            FROM notifications n
            LEFT JOIN authors a ON a.id = n.recipient_author_id
           WHERE n.recipient_user_id = ? AND ${notificationAccess()} AND ${INBOX_BUBBLE_ACCESS_SQL}
             AND (? = 'all' OR n.read_at IS NULL)
             AND (? IS NULL OR n.recipient_author_id = ?)
           ORDER BY n.created_at DESC, n.id DESC
           LIMIT 50`,
      args: [actorId, options.filter, selectedAuthorId, selectedAuthorId],
    }),
  ]);

  const tokenHash = tokenRows.rows[0]?.["inbox_rss_token_hash"];
  return {
    ok: true,
    filter: options.filter,
    selectedAuthorSlug,
    ownAuthors: authorRows.rows.map((row) => ({
      slug: stringValue(row["slug"]),
      displayName: stringValue(row["display_name"]),
    })),
    unreadCount: summary.unreadCount,
    hasAccountRssToken: typeof tokenHash === "string" && tokenHash.length > 0,
    items: itemRows.rows.map((row): InboxPageViewDto["items"][number] => ({
      notificationRef: stringValue(row["id"]),
      type: stringValue(row["type"]) as NotificationRow["type"],
      actorDisplay: stringValue(row["actor_display"]),
      targetType: stringValue(row["target_type"]) as NotificationRow["target_type"],
      targetUrl: stringValue(row["target_url"]),
      excerpt50: stringValue(row["excerpt"]).slice(0, 50),
      recipientAuthor:
        typeof row["author_slug"] === "string"
          ? {
              slug: row["author_slug"],
              displayName: stringValue(row["author_display_name"]),
            }
          : null,
      createdAt: stringValue(row["created_at"]),
      isRead: row["read_at"] !== null,
    })),
  };
}

/** Marks every unread row when ids are omitted; foreign IDs are silently ignored. */
export async function markInboxRead(
  client: LibsqlClient,
  actorId: string,
  ids?: readonly string[],
): Promise<void> {
  if (ids !== undefined && ids.length === 0) return;
  if (ids === undefined) {
    await client.execute({
      sql: "UPDATE notifications SET read_at = ? WHERE recipient_user_id = ? AND read_at IS NULL",
      args: [new Date().toISOString(), actorId],
    });
    return;
  }

  const uniqueIds = [...new Set(ids)];
  for (let offset = 0; offset < uniqueIds.length; offset += 500) {
    const batch = uniqueIds.slice(offset, offset + 500);
    const placeholders = batch.map(() => "?").join(", ");
    await client.execute({
      sql: `UPDATE notifications SET read_at = ?
             WHERE recipient_user_id = ? AND read_at IS NULL AND id IN (${placeholders})`,
      args: [new Date().toISOString(), actorId, ...batch],
    });
  }
}

/** Mint a 256-bit random bearer token (or clear when `revoke: true`) and persist only its SHA-256 hex digest. */
export async function setInboxRssToken(
  client: Reader,
  actorId: string,
  authorSlug?: string | null,
  options?: { readonly revoke?: boolean },
): Promise<SetInboxRssTokenResult> {
  const token = options?.revoke ? "" : generateInboxRssToken();
  const tokenHash = options?.revoke ? null : createHash("sha256").update(token).digest("hex");
  if (authorSlug === null || authorSlug === undefined) {
    await client.execute({
      sql: "UPDATE users SET inbox_rss_token_hash = ? WHERE id = ?",
      args: [tokenHash, actorId],
    });
    return { ok: true, token };
  }

  const result = await client.execute({
    sql: "UPDATE authors SET inbox_rss_token_hash = ? WHERE slug = ? AND claimed_by_user_id = ?",
    args: [tokenHash, authorSlug, actorId],
  });
  if (result.rowsAffected === 0) {
    return { ok: false, code: "author_invalid", status: 403 };
  }
  return { ok: true, token };
}
