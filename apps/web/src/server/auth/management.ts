import type { GrantKey } from "@powlshaw/contracts";
import type { LibsqlClient } from "../db/index.ts";
import { recordAdminAuditLog } from "../admin/audit.ts";
import { withWriteTransaction } from "./identity.ts";
type Reader = Pick<LibsqlClient, "execute">;
export async function isActiveAdmin(client: Reader, id: string) {
  return (
    (
      await client.execute({
        sql: "SELECT 1 FROM users WHERE id=? AND role='admin' AND status='active' AND is_active=1",
        args: [id],
      })
    ).rows.length > 0
  );
}
export async function hasGrant(client: Reader, id: string, key: GrantKey) {
  return (
    (
      await client.execute({
        sql: "SELECT 1 FROM users u WHERE u.id=? AND u.status='active' AND u.is_active=1 AND (u.role='admin' OR EXISTS (SELECT 1 FROM user_grants g WHERE g.user_id=u.id AND g.grant_key=?))",
        args: [id, key],
      })
    ).rows.length > 0
  );
}
export const canPlanEvents = (client: Reader, id: string) => hasGrant(client, id, "events");
export const canManageReading = (client: Reader, id: string) => hasGrant(client, id, "reading");
export async function canManageEvent(client: Reader, id: string, eventId: string) {
  return (
    (await canPlanEvents(client, id)) &&
    (await client.execute({ sql: "SELECT 1 FROM events WHERE id=?", args: [eventId] })).rows
      .length > 0
  );
}
export async function listManageableEventIds(client: Reader, id: string) {
  if (!(await canPlanEvents(client, id))) return [];
  return (await client.execute("SELECT id FROM events ORDER BY created_at DESC,id")).rows.map((r) =>
    String(r["id"]),
  );
}
export async function canManageMember(client: Reader, actorId: string, targetId: string) {
  if (await isActiveAdmin(client, actorId)) return true;
  if (!(await hasGrant(client, actorId, "members"))) return false;
  return (
    (
      await client.execute({
        sql: "SELECT 1 FROM users WHERE id=? AND role='member' AND NOT EXISTS(SELECT 1 FROM user_grants WHERE user_id=?)",
        args: [targetId, targetId],
      })
    ).rows.length > 0
  );
}
export async function setGrant(
  client: LibsqlClient,
  actorId: string,
  input: { userId: string; key: GrantKey; enabled: boolean },
) {
  return withWriteTransaction(client, async (tx) => {
    if (!(await isActiveAdmin(tx, actorId))) return false;
    const target = await tx.execute({
      sql: "SELECT 1 FROM users WHERE id=? AND role <> 'admin'",
      args: [input.userId],
    });
    if (!target.rows.length) return false;
    const nowIso = new Date().toISOString();
    if (input.enabled)
      await tx.execute({
        sql: "INSERT INTO user_grants(user_id,grant_key,granted_by_id,created_at) VALUES(?,?,?,?) ON CONFLICT(user_id,grant_key) DO NOTHING",
        args: [input.userId, input.key, actorId, nowIso],
      });
    else
      await tx.execute({
        sql: "DELETE FROM user_grants WHERE user_id=? AND grant_key=?",
        args: [input.userId, input.key],
      });
    await recordAdminAuditLog(tx, {
      actorUserId: actorId,
      action: input.enabled ? "grant_enable" : "grant_revoke",
      targetType: "user",
      targetId: input.userId,
      metadata: { grantKey: input.key },
      createdAt: nowIso,
    });
    return true;
  });
}
