import { canManageMember } from "../../../../../../server/auth/management";
import { recordAdminAuditLog } from "../../../../../../server/admin/audit";
/**
 * POST /api/admin/users/[id]/reset-code — issue a one-time 12-character
 * password-reset code (03 §3.1 / §4 R1).
 *
 * The code is shown exactly once to the administrator, is valid for 15
 * minutes, and is stored only as a SHA-256 digest by the domain layer.
 */
import { getDatabase } from "../../../../../../server/db";
import { authenticateRequest } from "../../../../../../server/auth/session-store";
import { issuePasswordResetCode } from "../../../../../../server/auth/identity";
import { enforceActionRateLimit } from "../../../../../../server/auth/rate-limit";
import { privateJson } from "../../../../../../server/http/private-response";

const ADMIN_RESET_LIMIT = 10;
const ADMIN_RESET_WINDOW_MS = 10 * 60 * 1000;

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const handle = await getDatabase();
  const auth = await authenticateRequest(handle.client, request);
  if (!auth.actor) return privateJson({ error: "unauthorized" }, 401);
  if (!(await canManageMember(handle.client, auth.actor.id, (await context.params).id)))
    return privateJson({ error: "forbidden" }, 403);

  const limited = await enforceActionRateLimit(handle.client, {
    scopeKey: `admin-reset:${auth.actor.id}`,
    actionType: "admin_reset_code",
    limit: ADMIN_RESET_LIMIT,
    windowMs: ADMIN_RESET_WINDOW_MS,
  });
  if (!limited.allowed) {
    return privateJson({ error: "rate_limited" }, 429, {
      "retry-after": String(limited.retryAfterSeconds),
    });
  }

  const { id } = await context.params;
  const target = await handle.client.execute({
    sql: "SELECT username, role FROM users WHERE id = ? LIMIT 1",
    args: [id],
  });
  const row = target.rows[0];
  const username = typeof row?.["username"] === "string" ? row["username"] : null;
  if (!username) return privateJson({ error: "not_found" }, 404);
  // D78: peer administrators may not take over another administrator's account via reset code.
  if (String(row?.["role"] ?? "") === "admin" && id !== auth.actor.id) {
    return privateJson({ error: "forbidden" }, 403);
  }

  const issued = await issuePasswordResetCode(handle.client, username);
  if (!issued.ok) {
    if (issued.code === "not_found") return privateJson({ error: "not_found" }, 404);
    return privateJson({ error: issued.code }, issued.status);
  }

  await recordAdminAuditLog(handle.client, {
    actorUserId: auth.actor.id,
    action: "user_issue_reset_code",
    targetType: "user",
    targetId: id,
    metadata: { targetUsername: username },
  });

  return privateJson({ ok: true, code: issued.code, expiresAt: issued.expiresAt }, 200);
}
