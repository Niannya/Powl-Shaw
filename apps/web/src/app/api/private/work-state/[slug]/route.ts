/**
 * P2 — `GET /api/private/work-state/[slug]` (04 §3.2 / P0-06).
 *
 * Strictly keyed by the immutable public slug (ULIDs are rejected as not found).
 * The response is always private/no-store and requires a database-verified
 * session; a session cookie alone is not trusted.
 */
import { authenticateRequest } from "../../../../../server/auth/session-store";
import { getDatabase } from "../../../../../server/db";
import { privateJson } from "../../../../../server/http/private-response";
import { loadPrivateWorkViewerState } from "../../../../../server/works/viewer-state";

export const GET = async (
  request: Request,
  context: { params: Promise<{ slug: string }> },
): Promise<Response> => {
  const handle = await getDatabase();
  let auth;
  try {
    auth = await authenticateRequest(handle.client, request);
  } catch {
    return privateJson({ error: "unauthorized" }, 401);
  }
  if (auth.actor === null) return privateJson({ error: "unauthorized" }, 401);

  const { slug } = await context.params;
  const chapterSlug = new URL(request.url).searchParams.get("chapterSlug");
  const state = await loadPrivateWorkViewerState(handle.client, {
    slug,
    chapterSlug,
    viewer: { id: auth.actor.id, status: auth.actor.status },
  });
  if (state === null) return privateJson({ error: "not_found" }, 404);
  return privateJson(state);
};
