import { randomUUID } from "node:crypto";
import type { LibsqlClient } from "../../../../../packages/db/src/client";

type SqlExecutor = Pick<LibsqlClient, "execute">;

export interface AdminAuditEntryInput {
  readonly actorUserId: string | null;
  readonly action: string;
  readonly targetType: string;
  readonly targetId: string;
  readonly metadata?: Record<string, unknown>;
  readonly createdAt?: string;
}

/**
 * Append-only governance audit log entry (`admin_audit_logs`).
 * Call inside the same write transaction as the privileged mutation whenever possible.
 * Never store passwords, reset tokens, session tokens, or private email/contact PII in `metadata`.
 */
export async function recordAdminAuditLog(
  executor: SqlExecutor,
  entry: AdminAuditEntryInput,
): Promise<string> {
  const id = randomUUID();
  const createdAt = entry.createdAt ?? new Date().toISOString();
  const metadataJson = JSON.stringify(entry.metadata ?? {});
  await executor.execute({
    sql: `INSERT INTO admin_audit_logs (id, actor_user_id, action, target_type, target_id, metadata_json, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)`,
    args: [
      id,
      entry.actorUserId,
      entry.action,
      entry.targetType,
      entry.targetId,
      metadataJson,
      createdAt,
    ],
  });
  return id;
}
