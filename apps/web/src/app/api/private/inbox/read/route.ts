/** P5.4 — mark all unread notifications or a selected set read. */
import { authenticateRequest } from "../../../../../server/auth/session-store";
import { getDatabase } from "../../../../../server/db";
import { privateJson } from "../../../../../server/http/private-response";
import { markInboxRead } from "../../../../../server/notifications/inbox";

function isNotificationIds(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= 500 &&
    value.every((id) => typeof id === "string" && id.length > 0 && id.length <= 200)
  );
}

export async function POST(request: Request): Promise<Response> {
  const handle = await getDatabase();
  const { actor } = await authenticateRequest(handle.client, request);
  if (!actor) return privateJson({ error: "unauthorized" }, 401);
  const raw = await request.text();
  let body: unknown = {};
  if (raw.trim().length > 0) {
    try {
      body = JSON.parse(raw) as unknown;
    } catch {
      return privateJson({ error: "invalid_json" }, 400);
    }
  }
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return privateJson({ error: "invalid_input" }, 400);
  }
  const ids = "ids" in body ? body.ids : undefined;
  if (ids !== undefined && !isNotificationIds(ids)) {
    return privateJson({ error: "invalid_input" }, 400);
  }

  await markInboxRead(handle.client, actor.id, ids);
  return privateJson({ ok: true });
}
