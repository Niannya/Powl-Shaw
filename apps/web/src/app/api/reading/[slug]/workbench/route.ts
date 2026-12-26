/**
 * P5.2/P5.3 — `GET /api/reading/[slug]/workbench?chapter=N` (`07 §3.3`).
 *
 * One authenticated, `no-store` payload for the single-column reading room:
 * spoiler-masked TOC, current chapter, viewer enrollment and the visible bubbles.
 */
import { NextResponse } from "next/server";
import { getDatabase } from "../../../../../server/db";
import { applySessionCookies, authenticateRequest } from "../../../../../server/auth/session-store";
import { privateJsonHeaders } from "../../../../../server/http/private-response";
import { loadReadingWorkbench } from "../../../../../server/reading/workbench";

const STATUS_BY_REASON: Record<string, number> = {
  not_found: 404,
  login_required: 401,
  not_enrolled: 403,
  invalid_input: 400,
};

function respond(
  payload: unknown,
  status: number,
  token: string | null,
  sessionExpiresAt: Date | null,
): Response {
  const response = new NextResponse(JSON.stringify(payload), {
    status,
    headers: privateJsonHeaders({ "content-type": "application/json" }),
  });
  if (token !== null && sessionExpiresAt !== null) {
    applySessionCookies(response, token, sessionExpiresAt);
  }
  return response;
}

export async function GET(
  request: Request,
  context: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const { slug } = await context.params;
  const handle = await getDatabase();
  const { token, actor, sessionExpiresAt } = await authenticateRequest(handle.client, request);
  if (!actor) return respond({ error: "unauthorized" }, 401, null, null);

  const rawChapter = new URL(request.url).searchParams.get("chapter");
  let chapterIndex: number | null = null;
  if (rawChapter !== null) {
    const value = Number(rawChapter);
    if (!Number.isInteger(value) || value < 1)
      return respond({ error: "invalid_input" }, 400, token, sessionExpiresAt);
    chapterIndex = value;
  }

  const result = await loadReadingWorkbench(handle.client, actor.id, slug, chapterIndex);
  if (!result.ok) {
    return respond(
      { error: result.reason },
      STATUS_BY_REASON[result.reason] ?? 400,
      token,
      sessionExpiresAt,
    );
  }
  return respond(result.workbench, 200, token, sessionExpiresAt);
}
