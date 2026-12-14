/**
 * P4 — 06 §5 askbox read models (I-06).
 *
 * The mute check is part of every SQL statement, not a post-filter: a
 * shadowbanned question cannot appear in the drawer, owner inbox, author
 * profile or RSS even if a handler forgets the status filter.
 */
import { toAskboxItemDto, type AskboxItemDto, type AskboxItemRow } from "@powlshaw/contracts";

import { loadPublicBadgesForRows, type PublicAccountBadge } from "../auth/public-badges";
import { published, UNMUTED, readable } from "./policy";
import type { LibsqlClient } from "../db/index.ts";

/** Bind the recipient's author ID three times; use `i` for the askbox_items alias. */
export const VISIBLE_TO_ASKBOX_RECIPIENT = `(
  i.target_author_id = ? OR (
    i.scope_type = 'event_talk' AND i.target_author_id IS NULL AND EXISTS (
      SELECT 1 FROM work_authors wa WHERE wa.work_id = i.target_work_id AND wa.author_id = ?
    )
  )
) AND NOT EXISTS (
  SELECT 1 FROM askbox_mutes m WHERE m.author_id = ? AND m.muted_user_id = i.sender_user_id
) AND (i.scope_type='author_room' OR EXISTS(SELECT 1 FROM events e WHERE e.id=i.target_event_id AND e.taken_down_at IS NULL))`;

export async function loadAskboxBadges(
  client: LibsqlClient,
  rows: readonly Record<string, unknown>[],
) {
  return loadPublicBadgesForRows(
    client,
    rows.map((row) => ({
      key: s(row["id"]),
      userId: nullable(row["sender_user_id"]),
      authorId: nullable(row["sender_author_id"]),
      anonymous: n(row["is_anonymous"]) !== 0,
    })),
  );
}

function s(value: unknown): string {
  return typeof value === "string" ? value : String(value ?? "");
}

function nullable(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function n(value: unknown): number {
  return typeof value === "number" ? value : Number(value ?? 0);
}

export interface AskboxInboxItem {
  readonly itemRef: string;
  readonly scopeType: "event_talk" | "author_room";
  readonly targetEventSlug: string | null;
  readonly targetWorkSlug: string | null;
  readonly senderDisplayName: string | null;
  readonly publicProfile?: PublicAccountBadge;
  readonly isAnonymous: boolean;
  readonly questionText: string;
  readonly answerMarkdown: string | null;
  readonly answerHtml: string | null;
  readonly status: string;
  readonly version: number;
  readonly createdAt: string;
  readonly answeredAt: string | null;
}

export interface AskboxInboxView {
  readonly authorSlug: string;
  readonly items: readonly AskboxInboxItem[];
}

export type AskboxInboxResult =
  | { readonly ok: true; readonly view: AskboxInboxView }
  | { readonly ok: false; readonly code: "not_found" | "forbidden" };

interface AuthorRow {
  readonly id: string;
  readonly slug: string;
  readonly claimed_by_user_id: string | null;
  readonly askbox_enabled: number;
}

async function loadAuthor(client: LibsqlClient, slug: string): Promise<AuthorRow | null> {
  const result = await client.execute({
    sql: "SELECT id, slug, claimed_by_user_id, askbox_enabled FROM authors WHERE slug = ? LIMIT 1",
    args: [slug],
  });
  const row = result.rows[0];
  return row ? (row as unknown as AuthorRow) : null;
}

/** Owner inbox: pending, held and public questions, never muted rows. */
export async function getAskboxInbox(
  client: LibsqlClient,
  options: { authorSlug: string; actorId: string },
): Promise<AskboxInboxResult> {
  const author = await loadAuthor(client, options.authorSlug);
  if (author === null) return { ok: false, code: "not_found" };
  if (author.claimed_by_user_id !== options.actorId) return { ok: false, code: "forbidden" };
  const result = await client.execute({
    sql: `SELECT i.*, e.slug AS event_slug, w.slug AS work_slug
            FROM askbox_items i
            LEFT JOIN events e ON e.id = i.target_event_id
            LEFT JOIN works w ON w.id = i.target_work_id
           WHERE ${VISIBLE_TO_ASKBOX_RECIPIENT} AND i.group_ref IS NULL AND (i.recipient_user_id IS NULL OR i.recipient_user_id=?) AND ${UNMUTED} AND ${readable(true)}
             AND i.status IN ('pending_private', 'answered_held', 'answered_public')
           ORDER BY i.created_at DESC, i.id DESC
           LIMIT 200`,
    args: [author.id, author.id, author.id, options.actorId],
  });
  const badges = await loadAskboxBadges(client, result.rows);
  const items: AskboxInboxItem[] = result.rows.map((row) => {
    const badge = badges.get(s(row["id"]));
    return {
      itemRef: s(row["id"]),
      scopeType: s(row["scope_type"]) as "event_talk" | "author_room",
      targetEventSlug: nullable(row["event_slug"]),
      targetWorkSlug: nullable(row["work_slug"]),
      senderDisplayName:
        n(row["is_anonymous"]) === 1
          ? null
          : badge && !row["sender_author_id"]
            ? badge.nickname
            : nullable(row["sender_display_name"]),
      ...(badge ? { publicProfile: badge } : {}),
      isAnonymous: n(row["is_anonymous"]) === 1,
      questionText: s(row["question_text"]),
      answerMarkdown: nullable(row["answer_markdown"]),
      answerHtml: nullable(row["answer_html"]),
      status: s(row["status"]),
      version: n(row["version"]),
      createdAt: s(row["created_at"]),
      answeredAt: nullable(row["answered_at"]),
    };
  });
  return { ok: true, view: { authorSlug: author.slug, items } };
}

export interface AskboxPublicItem extends AskboxItemDto {
  readonly publicProfile?: PublicAccountBadge;
  readonly itemRef: string;
  readonly answeredAt: string | null;
}

/**
 * Public drawer / RSS items: answered-and-public, not muted, work still
 * readable and unrevealed credits hidden. Pass `audience` to tighten for
 * guests (members-only works disappear).
 */
export async function listAskboxPublicItems(
  client: LibsqlClient,
  options: {
    authorSlug: string;
    audience: "guest" | "member";
    limit?: number;
  },
): Promise<readonly AskboxPublicItem[]> {
  const author = await loadAuthor(client, options.authorSlug);
  if (author === null) return [];
  return publicItems(
    client,
    options.audience,
    "(i.recipient_user_id=? OR (i.group_ref IS NULL AND i.recipient_user_id IS NULL AND (" +
      VISIBLE_TO_ASKBOX_RECIPIENT +
      ")))",
    [author.claimed_by_user_id, author.id, author.id, author.id],
    options.limit ?? 50,
  );
}
export async function listEventAskboxPublicItems(
  client: LibsqlClient,
  eventSlug: string,
  audience: "guest" | "member",
): Promise<readonly AskboxPublicItem[]> {
  return publicItems(
    client,
    audience,
    "i.target_event_id=(SELECT id FROM events WHERE slug=?)",
    [eventSlug],
    50,
  );
}

async function publicItems(
  client: LibsqlClient,
  audience: "guest" | "member",
  filter: string,
  args: (string | null)[],
  limit: number,
) {
  const result = await client.execute({
    sql: `SELECT i.*, w.visibility AS work_visibility FROM askbox_items i LEFT JOIN works w ON w.id = i.target_work_id
   WHERE ${filter} AND ${published(audience === "member")}
   ORDER BY COALESCE(i.answered_at,i.created_at) DESC,i.id DESC LIMIT ?`,
    args: [...args, limit],
  });
  const badges = await loadAskboxBadges(client, result.rows);
  const items: AskboxPublicItem[] = [];
  for (const row of result.rows) {
    const record = row as unknown as AskboxItemRow;
    let work: { visibility: "published" | "members_only"; isRevealed: boolean } | null = null;
    if (record.target_work_id !== null) {
      const visibility = s(row["work_visibility"]);
      if (visibility !== "published" && visibility !== "members_only") continue;
      if (audience === "guest" && visibility !== "published") continue;
      work = { visibility: visibility as "published" | "members_only", isRevealed: true };
    }
    const dto = toAskboxItemDto(record, work, audience);
    if (dto === null) continue;
    const badge = badges.get(record.id);
    items.push({
      ...dto,
      ...(badge
        ? {
            publicProfile: badge,
            senderDisplayName: row["sender_author_id"] ? dto.senderDisplayName : badge.nickname,
          }
        : {}),
      itemRef: record.id,
      answeredAt: record.answered_at,
    });
  }
  return items;
}

/** RSS wrapper: the same mute-filtered public list, trimmed for feed use. */
export async function getAskboxRssItems(
  client: LibsqlClient,
  options: { authorSlug: string; limit?: number },
): Promise<readonly AskboxPublicItem[]> {
  return listAskboxPublicItems(client, {
    authorSlug: options.authorSlug,
    audience: "guest",
    limit: options.limit ?? 20,
  });
}
