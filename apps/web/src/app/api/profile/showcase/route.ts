/**
 * The signed-in account's homepage curation (`/people/[slug]`).
 *
 * Both lists are private data: the response is `no-store`, and a hidden work is
 * never echoed back through any other route. Writes never touch pen names,
 * bylines, comments or the site-wide role — unchecking a pen only moves its
 * `link_visibility`, and the work page keeps its original byline.
 */
import {
  getOwnerShowcase,
  parseShowcaseInput,
  updateOwnerShowcase,
} from "../../../../server/auth/account-curation";
import { authenticateRequest } from "../../../../server/auth/session-store";
import { enforceNamedAction } from "../../../../server/auth/rate-limit";
import { getDatabase } from "../../../../server/db";
import { privateJson } from "../../../../server/http/private-response";

export async function GET(request: Request): Promise<Response> {
  const handle = await getDatabase();
  const { actor } = await authenticateRequest(handle.client, request);
  if (!actor) return privateJson({ error: "unauthorized" }, 401);

  const snapshot = await getOwnerShowcase(handle.client, actor.id);
  if (snapshot === null) return privateJson({ error: "forbidden" }, 403);
  return privateJson(snapshot);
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
  const parsed = parseShowcaseInput(body);
  if (!parsed) return privateJson({ error: "invalid_input" }, 400);

  const result = await updateOwnerShowcase(handle.client, actor.id, parsed);
  if (!result.ok) {
    const error =
      result.code === "inactive"
        ? "forbidden"
        : result.code === "invalid_selection"
          ? "invalid_input"
          : result.code;
    return privateJson({ error }, result.status);
  }
  return privateJson({ ok: true, ...result.snapshot });
}
