import type { LibsqlClient } from "../db/index.ts";
import { canPlanEvents, hasGrant } from "../auth/management.ts";

type Executor = Pick<LibsqlClient, "execute">;

/** Only the author can edit a private draft. Administrators and `moderation`
 * grantees may revise any revealed published/members-only work; event planners
 * may also revise revealed works submitted to an active event. */
export async function manuscriptAccess(
  client: Executor,
  workId: string,
  actorId: string,
): Promise<"owner" | "editor" | null> {
  const result = await client.execute({
    sql: `SELECT
         ((w.visibility = 'draft' AND w.draft_owner_user_id = u.id)
          OR EXISTS (SELECT 1 FROM work_authors wa JOIN authors a ON a.id = wa.author_id
                      WHERE wa.work_id = w.id AND wa.role = 'owner' AND a.claimed_by_user_id = u.id)) AS owned,
         (w.visibility IN ('published', 'members_only')
          AND NOT EXISTS (SELECT 1 FROM work_authors wa WHERE wa.work_id = w.id AND wa.is_revealed = 0)) AS editable_public,
         (w.visibility IN ('published', 'members_only')
          AND NOT EXISTS (SELECT 1 FROM work_authors wa WHERE wa.work_id = w.id AND wa.is_revealed = 0)
          AND EXISTS (SELECT 1 FROM event_submissions es JOIN events e ON e.id = es.event_id
                  WHERE es.work_id = w.id AND es.advancement_status <> 'withdrawn'
                    AND e.taken_down_at IS NULL)) AS submitted
         FROM users u JOIN works w ON w.id = ?
         WHERE u.id = ? AND u.status = 'active' AND u.is_active = 1`,
    args: [workId, actorId],
  });
  const row = result.rows[0];
  if (row?.["owned"]) return "owner";
  if (row?.["editable_public"] && (await hasGrant(client, actorId, "moderation"))) return "editor";
  if (row?.["submitted"] && (await canPlanEvents(client, actorId))) return "editor";
  return null;
}

export async function canEditManuscript(client: Executor, workId: string, actorId: string) {
  return (await manuscriptAccess(client, workId, actorId)) !== null;
}
