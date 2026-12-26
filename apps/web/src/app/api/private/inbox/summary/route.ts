/** P5.4 — cheap badge count for the actor's unread notifications. */
import { authenticateRequest } from "../../../../../server/auth/session-store";
import { getDatabase } from "../../../../../server/db";
import { privateJson } from "../../../../../server/http/private-response";
import { loadInboxSummary } from "../../../../../server/notifications/inbox";

export async function GET(request: Request): Promise<Response> {
  const handle = await getDatabase();
  const { actor } = await authenticateRequest(handle.client, request);
  if (!actor) return privateJson({ error: "unauthorized" }, 401);
  return privateJson(await loadInboxSummary(handle.client, actor.id));
}
