/**
 * 03 §3.2 / §6 — on-demand private ownership check for the author profile drawer.
 *
 * The public profile is cache-safe and never reads cookies; only a logged-in
 * client calls this route to decide whether the lock button is rendered.
 */
import { getDatabase } from "../../../../../server/db";
import { authenticateRequest } from "../../../../../server/auth/session-store";
import { loadAuthorOwnership } from "../../../../../server/auth/author-profile";
import { privateJson } from "../../../../../server/http/private-response";

export async function GET(
  request: Request,
  context: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const { slug } = await context.params;
  const handle = await getDatabase();
  const { actor } = await authenticateRequest(handle.client, request);
  if (!actor) return privateJson({ error: "unauthorized" }, 401);

  const ownership = await loadAuthorOwnership(handle.client, actor, slug);
  if (!ownership) return privateJson({ error: "not_found" }, 404);
  return privateJson(ownership, 200);
}
