import type { LibsqlClient } from "../db/index.ts";

type Executor = Pick<LibsqlClient, "execute">;

// Direct event and parent only. These are internal SQL fragments; IDs are bound below.
// Normal, signed submissions never prevent planners from managing an event.
// Eligibility only narrows access to surviving sealed or anonymous material.
const LEGACY_PROTECTED = `(w.visibility = 'submitted_sealed' OR EXISTS (
  SELECT 1 FROM work_authors wa WHERE wa.work_id = w.id AND wa.is_revealed <> 1
))`;
const EVENT_SCOPE = `SELECT e.id, e.parent_event_id FROM events e WHERE e.id = ? AND EXISTS (
  SELECT 1 FROM event_submissions es JOIN works w ON w.id = es.work_id
  WHERE es.event_id = e.id AND ${LEGACY_PROTECTED}
)`;
const WORK_SCOPE = `SELECT e.id, e.parent_event_id FROM event_submissions es
                     JOIN events e ON e.id = es.event_id
                     JOIN works w ON w.id = es.work_id
                    WHERE es.work_id = ? AND ${LEGACY_PROTECTED}`;

function engagedUsers(scope: typeof EVENT_SCOPE | typeof WORK_SCOPE): string {
  return `WITH scope(event_id, parent_id) AS (${scope}), event_ids(id) AS (
            SELECT event_id FROM scope UNION SELECT parent_id FROM scope WHERE parent_id IS NOT NULL
          ), engaged(user_id) AS (
            -- Alias-less event_judges rows (the review_seconds FK sentinel written
            -- by reviewers/seconders) count on purpose: taking part is engagement.
            SELECT ej.user_id FROM event_judges ej WHERE ej.event_id IN (SELECT id FROM event_ids)
            UNION ALL
            SELECT a.claimed_by_user_id FROM event_submissions es
              JOIN work_authors wa ON wa.work_id = es.work_id
              JOIN authors a ON a.id = wa.author_id
             WHERE es.event_id IN (SELECT id FROM event_ids)
               AND es.advancement_status <> 'withdrawn'
            UNION ALL
            SELECT r.reviewer_user_id FROM reviews r
             WHERE r.event_id IN (SELECT id FROM event_ids) AND r.deleted_at IS NULL
          )`;
}

export async function isAdminEngagedWithEvent(
  tx: Executor,
  eventId: string,
  userId: string,
): Promise<boolean> {
  const result = await tx.execute({
    sql: `${engagedUsers(EVENT_SCOPE)} SELECT 1 FROM engaged WHERE user_id = ? LIMIT 1`,
    args: [eventId, userId],
  });
  return result.rows.length > 0;
}

export async function isAdminEngagedWithWork(
  tx: Executor,
  workId: string,
  userId: string,
): Promise<boolean> {
  const result = await tx.execute({
    sql: `${engagedUsers(WORK_SCOPE)} SELECT 1 FROM engaged WHERE user_id = ? LIMIT 1`,
    args: [workId, userId],
  });
  return result.rows.length > 0;
}

/** Batch equivalent of the direct-event and parent check above. */
export async function conflictedWorkIds(tx: Executor, workIds: readonly string[], userId: string) {
  if (!workIds.length) return new Set<string>();
  const rows = await tx.execute({
    sql: `WITH engaged(id) AS (
SELECT event_id FROM event_judges WHERE user_id=?
UNION SELECT es.event_id FROM event_submissions es JOIN work_authors wa ON wa.work_id=es.work_id JOIN authors a ON a.id=wa.author_id WHERE a.claimed_by_user_id=? AND es.advancement_status<>'withdrawn'
UNION SELECT event_id FROM reviews WHERE reviewer_user_id=? AND deleted_at IS NULL
)
SELECT DISTINCT w.id FROM works w JOIN event_submissions es ON es.work_id=w.id JOIN events e ON e.id=es.event_id
WHERE w.id IN (SELECT value FROM json_each(?)) AND ${LEGACY_PROTECTED}
AND (e.id IN (SELECT id FROM engaged) OR e.parent_event_id IN (SELECT id FROM engaged))`,
    args: [userId, userId, userId, JSON.stringify(workIds)],
  });
  return new Set(rows.rows.map((row) => String(row["id"])));
}

export async function hasNeutralTrustee(tx: Executor, eventId: string): Promise<boolean> {
  const result = await tx.execute({
    sql: `${engagedUsers(EVENT_SCOPE)}
          SELECT 1 FROM users u
           WHERE (u.role = 'admin' OR EXISTS (
             SELECT 1 FROM user_grants ug WHERE ug.user_id = u.id AND ug.grant_key = 'events'
           )) AND u.status = 'active' AND u.is_active = 1
             AND NOT EXISTS (SELECT 1 FROM engaged WHERE user_id = u.id)
           LIMIT 1`,
    args: [eventId],
  });
  return result.rows.length > 0;
}
