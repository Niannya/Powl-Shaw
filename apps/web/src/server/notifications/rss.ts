import { published, notificationAccess } from "../askbox/policy";
/**
 * P5.4 — private, bearer-authenticated inbox RSS. The XML itself contains no
 * account IDs, and withdrawn/member-only/held targets are filtered in SQL before
 * they can reach a feed reader. Unknown or expired tokens resolve to null.
 */
import { createHash } from "node:crypto";

import type { LibsqlClient } from "../db/index.ts";
import { resolveSiteOrigin } from "../seo/sitemap.ts";
import { WITHDRAWN_BUBBLE_PLACEHOLDER } from "../reading/drawer.ts";
import { READING_GATE_SQL } from "../reading/permissions.ts";

type Reader = Pick<LibsqlClient, "execute">;

interface RssIdentity {
  readonly userId: string;
  readonly authorId: string | null;
  readonly authorSlug: string | null;
  readonly displayName: string;
}

export function hashInboxRssToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function text(value: unknown): string {
  return typeof value === "string" ? value : String(value ?? "");
}

function xmlEscape(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function safeLink(origin: string, targetUrl: string): string {
  if (/^https?:\/\//i.test(targetUrl)) return targetUrl;
  if (targetUrl.startsWith("/") && !targetUrl.startsWith("//")) return `${origin}${targetUrl}`;
  return `${origin}/inbox`;
}

export async function renderInboxRss(client: Reader, token: string): Promise<string | null> {
  const tokenHash = hashInboxRssToken(token);
  const userRows = await client.execute({
    sql: "SELECT id FROM users WHERE inbox_rss_token_hash = ? AND status = 'active' AND is_active = 1 LIMIT 1",
    args: [tokenHash],
  });
  const accountUserId = userRows.rows[0]?.["id"];
  let identity: RssIdentity | null =
    typeof accountUserId === "string"
      ? { userId: accountUserId, authorId: null, authorSlug: null, displayName: "破晓通知信箱" }
      : null;

  if (!identity) {
    const authorRows = await client.execute({
      sql: `SELECT a.id, a.slug, a.display_name, a.claimed_by_user_id
            FROM authors a JOIN users u ON u.id = a.claimed_by_user_id
           WHERE a.inbox_rss_token_hash = ? AND u.status = 'active' AND u.is_active = 1
           LIMIT 1`,
      args: [tokenHash],
    });
    const row = authorRows.rows[0];
    if (!row) return null;
    identity = {
      userId: text(row["claimed_by_user_id"]),
      authorId: text(row["id"]),
      authorSlug: text(row["slug"]),
      displayName: text(row["display_name"]),
    };
  }

  // Unenrolled readers retain notices on their own historical notes only.
  const result = await client.execute({
    sql: `SELECT n.id,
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
                 n.target_url, n.excerpt, n.created_at
          FROM notifications n
           LEFT JOIN authors recipient ON recipient.id = n.recipient_author_id
         WHERE n.recipient_user_id = ?
           AND ((? IS NULL AND COALESCE(recipient.link_visibility, '') <> 'strictly_isolated')
                 OR n.recipient_author_id = ?)
           AND (
             (n.target_type = 'work' AND EXISTS (
                SELECT 1 FROM works w WHERE w.id = n.target_id AND w.visibility = 'published'
             ))
             OR (n.target_type = 'review' AND EXISTS (
                SELECT 1 FROM reviews r
                JOIN events e ON e.id = r.event_id AND e.taken_down_at IS NULL
                JOIN event_tracks et ON et.id = r.track_id AND et.event_id = r.event_id
                JOIN event_submissions s ON s.id = r.submission_id AND s.event_id = r.event_id AND s.track_id = r.track_id
                JOIN works w ON w.id = s.work_id
               WHERE r.id = n.target_id AND r.deleted_at IS NULL AND w.visibility = 'published'
                 AND s.advancement_status <> 'withdrawn'
             ))
             OR (n.target_type = 'bubble' AND EXISTS (
                 SELECT 1 FROM margin_bubbles mb
                WHERE mb.id = n.target_id AND mb.visibility = 'co_reading_shared'
                  AND mb.note_text <> ?
                  AND (
                    (mb.target_type IN ('work', 'work_chapter') AND EXISTS (
                      SELECT 1 FROM works w
                       WHERE w.id = CASE WHEN mb.target_type = 'work' THEN mb.target_id
                                         ELSE (SELECT c.work_id FROM work_chapters c
                                                WHERE c.id = mb.target_id AND c.visibility = 'published') END
                         AND w.visibility = 'published'
                    ))
                    OR (mb.target_type = 'book_chapter' AND EXISTS (
                      SELECT 1 FROM reading_chapters ch
                      JOIN reading_books b ON b.id = ch.book_id
                      LEFT JOIN reading_enrollments enr ON enr.book_id = b.id AND enr.user_id = n.recipient_user_id
                       WHERE ch.id = mb.target_id AND b.status <> 'taken_down' AND b.deleted_at IS NULL
                         AND (${READING_GATE_SQL}
                              OR (enr.id IS NULL AND mb.user_id = n.recipient_user_id))
                    ))
                  )
              ))
              OR (n.target_type='askbox' AND ${notificationAccess()} AND EXISTS (SELECT 1 FROM askbox_items i WHERE i.id=n.target_id AND ${published(false)}))
             OR (n.target_type = 'comment' AND EXISTS (
                SELECT 1 FROM comments c JOIN works w ON w.id = c.work_id
                 WHERE c.id = n.target_id AND c.deleted_at IS NULL AND w.visibility = 'published'
             ))
             OR (n.target_type = 'salon_post' AND EXISTS (
                SELECT 1 FROM salon_posts p
                 WHERE p.id = n.target_id AND p.deleted_at IS NULL AND p.visibility = 'public'
             ))
             OR n.target_type IN ('claim', 'event')
           )
         ORDER BY n.created_at DESC, n.id DESC
         LIMIT 100`,
    args: [identity.userId, identity.authorId, identity.authorId, WITHDRAWN_BUBBLE_PLACEHOLDER],
  });

  const origin = resolveSiteOrigin().replace(/\/$/, "");
  const items = result.rows.map((row) => {
    const link = xmlEscape(safeLink(origin, text(row["target_url"])));
    const created = new Date(text(row["created_at"]));
    const pubDate = Number.isNaN(created.getTime())
      ? new Date(0).toUTCString()
      : created.toUTCString();
    return `    <item>
      <title>${xmlEscape(text(row["actor_display"]) || identity.displayName)}</title>
      <link>${link}</link>
      <guid isPermaLink="false">${xmlEscape(text(row["id"]))}</guid>
      <pubDate>${pubDate}</pubDate>
      <description>${xmlEscape(text(row["excerpt"]))}</description>
    </item>`;
  });
  const channelTitle =
    identity.authorSlug === null ? "破晓 · 通知信箱" : `${identity.displayName} · 通知信箱`;

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>${xmlEscape(channelTitle)}</title>
    <link>${xmlEscape(origin)}/inbox</link>
    <description>${xmlEscape("来自破晓的私信、气泡、评议与信箱通知")}</description>
${items.join("\n")}
  </channel>
</rss>`;
}
