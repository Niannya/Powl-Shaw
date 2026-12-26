/**
 * P6 — 08 §4 R1 / 03 §5.6 `salon_replied` notification.
 *
 * The recipient decision and the write happen in one `INSERT … SELECT`: the
 * reply author, a suspended/deactivated owner and a missing post all produce
 * zero rows instead of a separate read-then-write race. The caller may pass a
 * write-transaction handle so a reply, its counter bump and this notification
 * commit or roll back together.
 */
import { randomUUID } from "node:crypto";

import type { LibsqlClient } from "../db/index.ts";
import { plainText } from "../works/adjacent.ts";

/** 03 §5.6 — inbox excerpts stay short; the DTO later slices to 50. */
export const SALON_NOTIFICATION_EXCERPT_MAX = 100;

export interface InsertSalonReplyNotificationInput {
  readonly postId: string;
  readonly parentReplyId?: string | null;
  readonly replyUserId: string;
  readonly replyDisplayName: string;
  readonly replyHtml: string;
  readonly now?: Date;
}

/** HTML → one-line plain text, counted in code points so a 100-字 excerpt never splits a glyph. */
function excerptOf(html: string): string {
  const text = plainText(html);
  const chars = Array.from(text);
  if (chars.length <= SALON_NOTIFICATION_EXCERPT_MAX) return text;
  return chars.slice(0, SALON_NOTIFICATION_EXCERPT_MAX).join("");
}

/**
 * Notifies the post owner about a reply (`salon_replied`, `target_type='salon_post'`).
 * Returns `true` only when a notification row was inserted: self-replies and
 * disabled recipients deliberately return `false` without throwing.
 */
export async function insertSalonReplyNotification(
  client: LibsqlClient,
  input: InsertSalonReplyNotificationInput,
): Promise<boolean> {
  const nowIso = (input.now ?? new Date()).toISOString();
  const excerpt = excerptOf(input.replyHtml);
  const result = await client.execute({
    sql: `INSERT INTO notifications
            (id, recipient_user_id, recipient_author_id, type, actor_display, target_type,
             target_id, target_url, excerpt, created_at, read_at)
          SELECT ?, p.user_id, p.author_id, 'salon_replied', ?, 'salon_post',
                 p.id, '/salon/threads/' || p.id, ?, ?, NULL
            FROM salon_posts p
            JOIN users u ON u.id = p.user_id
           WHERE p.id = ?
             AND p.deleted_at IS NULL
             AND p.user_id <> ?
             AND u.status = 'active'
             AND u.is_active = 1`,
    args: [randomUUID(), input.replyDisplayName, excerpt, nowIso, input.postId, input.replyUserId],
  });
  let notified = result.rowsAffected === 1;
  if (input.parentReplyId) {
    const parentResult = await client.execute({
      sql: `INSERT INTO notifications
              (id, recipient_user_id, recipient_author_id, type, actor_display, target_type,
               target_id, target_url, excerpt, created_at, read_at)
            SELECT ?, pr.user_id, pr.author_id, 'salon_replied', ?, 'salon_post',
                   p.id, '/salon/threads/' || p.id, ?, ?, NULL
              FROM salon_replies pr
              JOIN salon_posts p ON p.id = pr.post_id
              JOIN users u ON u.id = pr.user_id
             WHERE pr.id = ?
               AND pr.post_id = ?
               AND p.deleted_at IS NULL
               AND pr.user_id <> ?
               AND pr.user_id <> p.user_id
               AND u.status = 'active'
               AND u.is_active = 1`,
      args: [
        randomUUID(),
        input.replyDisplayName,
        excerpt,
        nowIso,
        input.parentReplyId,
        input.postId,
        input.replyUserId,
      ],
    });
    notified = notified || parentResult.rowsAffected === 1;
  }
  return notified;
}
