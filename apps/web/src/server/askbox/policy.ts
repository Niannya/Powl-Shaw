import type { AskboxItemRow, BoxOperation } from "@powlshaw/contracts";
import type { LibsqlClient } from "../db/index.ts";

export type Reader = Pick<LibsqlClient, "execute">;
export const ACTIVE = "u.status='active' AND u.is_active=1";
export const REVEALED =
  "NOT EXISTS (SELECT 1 FROM work_authors hidden WHERE hidden.work_id=w.id AND hidden.is_revealed<>1)";
export const TEAM =
  "(i.scope_type='event_talk' AND i.target_work_id IS NULL AND i.target_author_id IS NULL)";

// SQL fragments take fixed column expressions, never request values.
export function teamMember(event: string) {
  return `(u.role='admin' OR EXISTS(SELECT 1 FROM user_grants g WHERE g.user_id=u.id AND g.grant_key='events') OR EXISTS(
 SELECT 1 FROM event_judges j WHERE j.event_id=${event} AND j.user_id=u.id AND j.judge_persona_alias<>''))`;
}
export function recipient(viewer: string) {
  return `(i.recipient_user_id=${viewer} OR (${TEAM} AND i.sender_user_id<>${viewer} AND EXISTS(
 SELECT 1 FROM users u WHERE u.id=${viewer} AND ${ACTIVE} AND ${teamMember("i.target_event_id")})))`;
}
export const UNMUTED = `NOT EXISTS(SELECT 1 FROM askbox_mutes m WHERE m.muted_user_id=i.sender_user_id
 AND (m.owner_user_id=i.recipient_user_id OR (m.owner_user_id IS NULL AND m.author_id=i.target_author_id)))`;

export function readable(member: boolean) {
  return `(i.target_event_id IS NULL OR EXISTS(SELECT 1 FROM events live WHERE live.id=i.target_event_id AND live.taken_down_at IS NULL))
 AND (i.scope_type<>'event_talk' OR i.target_event_id IS NOT NULL)
 AND (i.target_work_id IS NULL OR EXISTS(SELECT 1 FROM works w WHERE w.id=i.target_work_id
 AND w.visibility IN (${member ? "'published','members_only'" : "'published'"}) AND ${REVEALED}
 AND (i.target_event_id IS NULL OR EXISTS(SELECT 1 FROM event_submissions es WHERE es.event_id=i.target_event_id AND es.work_id=w.id AND es.advancement_status<>'withdrawn'))))`;
}

export function published(member: boolean) {
  return `i.status='answered_public' AND i.answer_html IS NOT NULL AND ${UNMUTED} AND ${readable(member)}`;
}

export function notificationAccess() {
  return `(n.target_type<>'askbox' OR EXISTS(SELECT 1 FROM askbox_items i WHERE i.id=n.target_id AND ${readable(true)} AND i.status NOT IN ('reported','withdrawn','archived_hidden') AND
 ((n.recipient_user_id=i.sender_user_id AND n.type<>'askbox_question') OR (${recipient("n.recipient_user_id")} AND ${UNMUTED}))))`;
}
export const VIEWER = "(SELECT id FROM viewer)";
export const VIEWER_CTE = "viewer AS (SELECT id FROM users u WHERE id=? AND " + ACTIVE + ")";
export const PENDING = "i.archived_at IS NULL AND i.status='pending_private'";
export async function pendingCount(db: Reader, actor: string) {
  const result = await db.execute({
    sql: `WITH ${VIEWER_CTE} SELECT COUNT(*) AS total FROM askbox_items i WHERE ${PENDING} AND ${recipient(VIEWER)} AND ${UNMUTED} AND ${readable(true)}`,
    args: [actor],
  });
  return Number(result.rows[0]?.["total"] ?? 0);
}

export interface DeliveryRow extends AskboxItemRow {
  is_recipient: number;
  is_sender: number;
  is_team: number;
  work_slug: string | null;
  work_title: string | null;
  work_visibility: string | null;
  event_slug: string | null;
  event_title: string | null;
}
export const FROM_ITEMS = `FROM askbox_items i LEFT JOIN works w ON w.id=i.target_work_id LEFT JOIN events e ON e.id=i.target_event_id`;
export const FIELDS = `i.*, w.slug AS work_slug,w.title AS work_title,w.visibility AS work_visibility,e.slug AS event_slug,e.title AS event_title,
 (${recipient(VIEWER)} AND ${UNMUTED}) AS is_recipient, (i.sender_user_id=${VIEWER} AND i.group_ref IS NOT NULL) AS is_sender,${TEAM} AS is_team`;

// One authorization decision for rendering controls and changing a row inside a write transaction.
export function operations(item: DeliveryRow, viewer: string | null): BoxOperation[] {
  const result: BoxOperation[] = [];
  if (!viewer || ["reported", "withdrawn", "archived_hidden"].includes(item.status)) return result;
  const pending = item.status === "pending_private",
    live = item.status === "answered_public";
  if (item.is_recipient) {
    result.push(item.archived_at ? "restore" : "archive");
    if (!item.is_team && item.sender_user_id !== viewer) result.push("mute");
    if (pending || item.answered_by_id === viewer) {
      result.push("reply");
      if (live && !item.group_ref && !item.is_listed) result.push("list");
      if (item.group_ref && item.status === "answered_private" && item.request_version == null)
        result.push("request");
    }
  }
  if (item.is_sender) {
    if (pending) result.push("withdraw");
    if (item.status === "answered_private" && item.request_version === item.version)
      result.push("approve", "reject");
  }
  if (live && (item.is_sender || (item.is_recipient && item.answered_by_id === viewer)))
    result.push("unpublish");
  return result;
}
