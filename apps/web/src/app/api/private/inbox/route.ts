/** P5.4 — private notification inbox with unread and owned-author filters. */
import { authenticateRequest } from "../../../../server/auth/session-store";
import { getDatabase } from "../../../../server/db";
import { privateJson } from "../../../../server/http/private-response";
import { loadInboxPage } from "../../../../server/notifications/inbox";

export async function GET(request: Request): Promise<Response> {
  const handle = await getDatabase();
  const { actor } = await authenticateRequest(handle.client, request);
  if (!actor) return privateJson({ error: "unauthorized" }, 401);
  const params = new URL(request.url).searchParams;
  const rawFilter = params.get("filter");
  const filter =
    rawFilter === null || rawFilter === "all" ? "all" : rawFilter === "unread" ? "unread" : null;
  if (filter === null) return privateJson({ error: "invalid_filter" }, 400);
  const authorSlug = params.get("author")?.trim() || null;

  const result = await loadInboxPage(handle.client, actor.id, { filter, authorSlug });
  if (!result.ok) return privateJson({ error: result.code }, result.status);
  return privateJson(result);
}
