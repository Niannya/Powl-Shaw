/** P5.3 — private essay upsert; all responses are user-specific and no-store. */
import { upsertReadingEssayInputSchema } from "@powlshaw/contracts";

import { authenticateRequest } from "../../../../../server/auth/session-store";
import { getDatabase } from "../../../../../server/db";
import { privateJson } from "../../../../../server/http/private-response";
import {
  loadExpandedReadingEssay,
  loadMyBookEssayWorkspace,
  upsertReadingEssay,
} from "../../../../../server/reading/essays";
import { schedulePendingTagDrain } from "../../../../../server/cache/drain";

export async function GET(
  request: Request,
  context: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const handle = await getDatabase();
  const { actor } = await authenticateRequest(handle.client, request);
  const { slug } = await context.params;
  const essayRef = new URL(request.url).searchParams.get("essayRef");
  if (essayRef !== null) {
    const essay = await loadExpandedReadingEssay(handle.client, actor?.id ?? null, slug, essayRef);
    if (!essay)
      return privateJson({ error: actor ? "not_found" : "unauthorized" }, actor ? 404 : 401);
    return privateJson(essay);
  }
  if (!actor) return privateJson({ error: "unauthorized" }, 401);
  const workspace = await loadMyBookEssayWorkspace(handle.client, actor.id, slug);
  if (!workspace.ok) return privateJson({ error: workspace.code }, workspace.status);
  return privateJson(workspace);
}

export async function POST(
  request: Request,
  context: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const handle = await getDatabase();
  const { actor } = await authenticateRequest(handle.client, request);
  if (!actor) return privateJson({ error: "unauthorized" }, 401);
  const { slug } = await context.params;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return privateJson({ error: "invalid_json" }, 400);
  }
  const parsed = upsertReadingEssayInputSchema.safeParse(body);
  if (!parsed.success) {
    return privateJson({ error: "invalid_input", issues: parsed.error.issues }, 400);
  }
  const input = { ...parsed.data, bookSlug: slug };
  const result = await upsertReadingEssay(handle.client, actor.id, input);
  if (!result.ok) {
    return privateJson(
      { error: result.code, retryAfterSeconds: result.retryAfterSeconds ?? null },
      result.status,
      result.retryAfterSeconds === undefined
        ? undefined
        : { "retry-after": String(result.retryAfterSeconds) },
    );
  }
  schedulePendingTagDrain();
  return privateJson(result);
}
