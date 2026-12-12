import { hasGrant } from "../../../../../../server/auth/management";
import { authenticateRequest } from "../../../../../../server/auth/session-store";
import { schedulePendingTagDrain } from "../../../../../../server/cache/drain";
import { getDatabase } from "../../../../../../server/db";
import { privateJson } from "../../../../../../server/http/private-response";
import { takeDownReadingBook } from "../../../../../../server/reading/admin";

export async function POST(
  request: Request,
  context: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const handle = await getDatabase();
  const { actor } = await authenticateRequest(handle.client, request);
  if (!actor) return privateJson({ error: "unauthorized" }, 401);
  if (!(await hasGrant(handle.client, actor.id, "reading")))
    return privateJson({ error: "forbidden" }, 403);
  const { slug } = await context.params;
  const result = await takeDownReadingBook(handle.client, actor.id, slug);
  if (!result.ok) return privateJson({ error: result.code }, result.status);
  schedulePendingTagDrain();
  return privateJson(result);
}
