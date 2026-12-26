/**
 * P5.2 — `GET /api/reading/[slug]/matrix` (`07 §3.2`).
 *
 * Private per-viewer progress matrix: `no-store`, login required, and no row
 * ever carries a `user_id`.
 *
 * 07 §3.2: the roster is enrolled-members-only. A logged-in account that has not
 * enrolled receives the redacted aggregate (head-count + completion rate) and an
 * empty roster, never the progress of other members.
 */
import { getDatabase } from "../../../../../server/db";
import { authenticateRequest } from "../../../../../server/auth/session-store";
import { privateJson } from "../../../../../server/http/private-response";
import { loadReadingProgressMatrixView } from "../../../../../server/reading/queries";

export async function GET(
  request: Request,
  context: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const { slug } = await context.params;
  const handle = await getDatabase();
  const { actor } = await authenticateRequest(handle.client, request);
  if (!actor) return privateJson({ error: "unauthorized" }, 401);

  const view = await loadReadingProgressMatrixView(handle.client, actor.id, slug);
  if (!view) return privateJson({ error: "not_found" }, 404);
  if (view.kind === "aggregate") {
    return privateJson(
      { myEnrollment: null, memberProgressRows: [], aggregate: view.aggregate },
      200,
    );
  }
  return privateJson(view.matrix, 200);
}
