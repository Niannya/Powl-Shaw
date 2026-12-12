import { hasGrant } from "../../../../server/auth/management";
import { authenticateRequest } from "../../../../server/auth/session-store";
import { schedulePendingTagDrain } from "../../../../server/cache/drain";
import { getDatabase } from "../../../../server/db";
import { privateJson } from "../../../../server/http/private-response";
import {
  listAdminReadingBooks,
  setReadingDeleted,
  upsertReadingBook,
} from "../../../../server/reading/admin";

export async function GET(request: Request): Promise<Response> {
  const handle = await getDatabase();
  const { actor } = await authenticateRequest(handle.client, request);
  if (!actor) return privateJson({ error: "unauthorized" }, 401);
  if (!(await hasGrant(handle.client, actor.id, "reading")))
    return privateJson({ error: "forbidden" }, 403);
  return privateJson(await listAdminReadingBooks(handle.client));
}

export async function POST(request: Request): Promise<Response> {
  const handle = await getDatabase();
  const { actor } = await authenticateRequest(handle.client, request);
  if (!actor) return privateJson({ error: "unauthorized" }, 401);
  if (!(await hasGrant(handle.client, actor.id, "reading")))
    return privateJson({ error: "forbidden" }, 403);
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return privateJson({ error: "invalid_json" }, 400);
  }
  const result =
    body &&
    typeof body === "object" &&
    "deleted" in body &&
    typeof body.deleted === "boolean" &&
    "slug" in body &&
    typeof body.slug === "string"
      ? await setReadingDeleted(handle.client, actor.id, body.slug, body.deleted)
      : await upsertReadingBook(
          handle.client,
          actor.id,
          body as Parameters<typeof upsertReadingBook>[2],
        );
  if (!result.ok) return privateJson({ error: result.code }, result.status);
  schedulePendingTagDrain();
  return privateJson(result);
}
