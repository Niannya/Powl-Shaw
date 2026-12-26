/** P5.4 — rotate an account or owned-author RSS token; plaintext is returned once. */
import { authenticateRequest } from "../../../../../server/auth/session-store";
import { enforceNamedAction } from "../../../../../server/auth/rate-limit";
import { getDatabase } from "../../../../../server/db";
import { privateJson } from "../../../../../server/http/private-response";
import { setInboxRssToken } from "../../../../../server/notifications/inbox";

function isAuthorSlug(value: unknown): value is string | null | undefined {
  return (
    value === null ||
    value === undefined ||
    (typeof value === "string" && value.trim().length > 0 && value.trim().length <= 120)
  );
}

export async function POST(request: Request): Promise<Response> {
  const handle = await getDatabase();
  const { actor } = await authenticateRequest(handle.client, request);
  if (!actor) return privateJson({ error: "unauthorized" }, 401);
  const limited = await enforceNamedAction(handle.client, "rss_token_rotate", actor.id);
  if (!limited.allowed) {
    return privateJson(
      { error: "rate_limited", retryAfterSeconds: limited.retryAfterSeconds },
      429,
      { "retry-after": String(limited.retryAfterSeconds) },
    );
  }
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
  const authorSlug = "authorSlug" in body ? body.authorSlug : undefined;
  const revoke = "revoke" in body && body.revoke === true;
  if (!isAuthorSlug(authorSlug)) return privateJson({ error: "invalid_input" }, 400);

  const result = await setInboxRssToken(
    handle.client,
    actor.id,
    typeof authorSlug === "string" ? authorSlug.trim() : authorSlug,
    { revoke },
  );
  if (!result.ok) return privateJson({ error: result.code }, result.status);
  return privateJson(result);
}
