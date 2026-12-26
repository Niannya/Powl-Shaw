import { authenticateRequest } from "../../../../../server/auth/session-store";
import { getDatabase } from "../../../../../server/db";
import { privateJson } from "../../../../../server/http/private-response";
import { loadWorkPreview } from "../../../../../server/works/preview";

/**
 * `GET /api/works/[slug]/preview` — public hover preview (01 §3 route table).
 *
 * Session is optional. Every denial (ULID, draft, pending review, sealed,
 * members-only guest, unknown slug) returns the same `404 {error:"not_found"}`
 * body with `private, no-store` headers so the endpoint cannot be used as an
 * existence oracle. No writes and no rate-limit state here.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const { slug } = await context.params;
  const handle = await getDatabase();

  let viewer: { id: string; status: "active" } | null = null;
  try {
    const { actor } = await authenticateRequest(handle.client, request);
    if (actor !== null && actor.status === "active") {
      viewer = { id: actor.id, status: "active" };
    }
  } catch {
    // An unreadable session is treated exactly like a guest session.
    viewer = null;
  }

  const result = await loadWorkPreview(handle.client, { slug, viewer });
  if (result === null) return privateJson({ error: "not_found" }, 404);
  return privateJson({ preview: result.preview });
}
