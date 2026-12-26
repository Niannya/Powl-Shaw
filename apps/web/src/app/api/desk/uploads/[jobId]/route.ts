import { getDatabase } from "../../../../../server/db";
import { privateJson } from "../../../../../server/http/private-response";
import { resolveActor } from "../../../../../server/auth/session";

export async function GET(
  request: Request,
  context: { params: Promise<{ jobId: string }> },
): Promise<Response> {
  const { jobId } = await context.params;
  const handle = await getDatabase();
  const actor = await resolveActor(handle.client, request);
  if (!actor) return privateJson({ error: "unauthorized" }, 401);

  const result = await handle.client.execute({
    sql: "SELECT * FROM upload_jobs WHERE id = ? LIMIT 1",
    args: [jobId],
  });
  const row = result.rows[0];
  if (!row) return privateJson({ error: "not_found" }, 404);
  if (String(row["uploader_user_id"] ?? "") !== actor.id && actor.role !== "admin") {
    return privateJson({ error: "forbidden" }, 403);
  }
  let payload: unknown = null;
  if (typeof row["result_json"] === "string") {
    try {
      payload = JSON.parse(row["result_json"] as string);
    } catch {
      payload = null;
    }
  }
  let progress: unknown = null;
  if (typeof row["progress_json"] === "string") {
    try {
      progress = JSON.parse(row["progress_json"] as string);
    } catch {
      progress = null;
    }
  }
  return privateJson({
    jobId,
    status: row["status"],
    attemptCount: Number(row["attempt_count"]),
    progress,
    result: payload,
    error: row["error_message"],
    expiresAt: row["expires_at"],
  });
}
