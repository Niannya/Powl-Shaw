import { hasGrant } from "../../../../../../server/auth/management";
import { authenticateRequest } from "../../../../../../server/auth/session-store";
import { schedulePendingTagDrain } from "../../../../../../server/cache/drain";
import { getDatabase } from "../../../../../../server/db";
import { privateJson } from "../../../../../../server/http/private-response";
import {
  listAdminReadingChapters,
  mutateAdminReadingChapter,
  type AdminReadingChapterOp,
} from "../../../../../../server/reading/admin";

function parseOp(raw: unknown): AdminReadingChapterOp | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const action = obj["action"];
  const chapterId = typeof obj["chapterId"] === "string" ? obj["chapterId"].trim() : "";
  if (!chapterId) return null;
  if (action === "rename") {
    const title = typeof obj["title"] === "string" ? obj["title"] : "";
    return { action: "rename", chapterId, title };
  }
  if (action === "delete") return { action: "delete", chapterId };
  if (action === "merge_prev") return { action: "merge_prev", chapterId };
  if (action === "move" && (obj["direction"] === "up" || obj["direction"] === "down")) {
    return { action: "move", chapterId, direction: obj["direction"] };
  }
  return null;
}

export async function GET(
  request: Request,
  context: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const { slug } = await context.params;
  const handle = await getDatabase();
  const { actor } = await authenticateRequest(handle.client, request);
  if (!actor) return privateJson({ error: "unauthorized" }, 401);
  if (!(await hasGrant(handle.client, actor.id, "reading"))) {
    return privateJson({ error: "forbidden" }, 403);
  }
  const chapters = await listAdminReadingChapters(handle.client, slug);
  if (!chapters) return privateJson({ error: "not_found" }, 404);
  return privateJson({ chapters });
}

export async function POST(
  request: Request,
  context: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const { slug } = await context.params;
  const handle = await getDatabase();
  const { actor } = await authenticateRequest(handle.client, request);
  if (!actor) return privateJson({ error: "unauthorized" }, 401);
  if (!(await hasGrant(handle.client, actor.id, "reading"))) {
    return privateJson({ error: "forbidden" }, 403);
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return privateJson({ error: "invalid_json" }, 400);
  }
  const op = parseOp(body);
  if (!op) return privateJson({ error: "invalid_input" }, 400);

  const result = await mutateAdminReadingChapter(handle.client, actor.id, slug, op);
  if (!result.ok) return privateJson({ error: result.code }, result.status);
  schedulePendingTagDrain();
  return privateJson(result);
}
