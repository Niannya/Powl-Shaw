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
  return (await manuscriptAccessForWorks(client, [workId], actorId)).get(workId) ?? null;
}

export async function manuscriptAccessForWorks(
  client: Executor,
  workIds: readonly string[],
  actorId: string,
) {
  const access = new Map<string, "owner" | "editor">();
  if (!workIds.length) return access;
  const result = await client.execute({
    sql: `SELECT w.id,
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
         FROM users u JOIN works w ON w.id IN (SELECT value FROM json_each(?))
         WHERE u.id = ? AND u.status = 'active' AND u.is_active = 1`,
    args: [JSON.stringify(workIds), actorId],
  });
  const candidates = result.rows.filter((r) => !r["owned"] && r["editable_public"]);
  const moderate = candidates.length > 0 && (await hasGrant(client, actorId, "moderation"));
  const plan =
    !moderate && candidates.some((r) => r["submitted"]) && (await canPlanEvents(client, actorId));
  for (const row of result.rows) {
    if (row["owned"]) access.set(String(row["id"]), "owner");
    else if (row["editable_public"] && (moderate || (plan && row["submitted"])))
      access.set(String(row["id"]), "editor");
  }
  return access;
}

export async function canEditManuscript(client: Executor, workId: string, actorId: string) {
  return (await manuscriptAccess(client, workId, actorId)) !== null;
}
