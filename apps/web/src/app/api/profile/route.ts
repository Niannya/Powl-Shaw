/**
 * The signed-in account's own public profile. Writes never touch pen names,
 * bylines, legacy comments or the site-wide role.
 */
import {
  getOwnerAccountProfile,
  parseAccountProfileInput,
  updateOwnerAccountProfile,
} from "../../../server/auth/account-profile";
import { authenticateRequest } from "../../../server/auth/session-store";
import { enforceNamedAction } from "../../../server/auth/rate-limit";
import { getDatabase } from "../../../server/db";
import { privateJson } from "../../../server/http/private-response";

export async function GET(request: Request): Promise<Response> {
  const handle = await getDatabase();
  const { actor } = await authenticateRequest(handle.client, request);
  if (!actor) return privateJson({ error: "unauthorized" }, 401);
  const query = new URL(request.url).searchParams;
  if (query.has("preferences")) {
    const account = await handle.client.execute({
      sql: "SELECT default_mark_public FROM users WHERE id=?",
      args: [actor.id],
    });
    return privateJson({ defaultMarkPublic: account.rows[0]?.["default_mark_public"] === 1 });
  }
  return privateJson(await getOwnerAccountProfile(handle.client, actor.id));
}

export async function PATCH(request: Request): Promise<Response> {
  const handle = await getDatabase();
  const { actor } = await authenticateRequest(handle.client, request);
  if (!actor) return privateJson({ error: "unauthorized" }, 401);
  const limited = await enforceNamedAction(handle.client, "author_profile_update", actor.id);
  if (!limited.allowed) {
    return privateJson(
      { error: "rate_limited", retryAfterSeconds: limited.retryAfterSeconds },
      429,
      { "retry-after": String(limited.retryAfterSeconds) },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return privateJson({ error: "invalid_json" }, 400);
  }
  const parsed = parseAccountProfileInput(body);
  if (!parsed) return privateJson({ error: "invalid_input" }, 400);

  const result = await updateOwnerAccountProfile(handle.client, actor.id, parsed);
  if (!result.ok) {
    const error =
      result.code === "version_conflict"
        ? "version_conflict"
        : result.code === "inactive"
          ? "forbidden"
          : result.code;
    return privateJson({ error }, result.status);
  }
  return privateJson({ ok: true, profile: result.profile, version: result.version });
}
