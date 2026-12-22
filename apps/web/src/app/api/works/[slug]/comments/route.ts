import { NextResponse } from "next/server";

import { cacheTag } from "@powlshaw/contracts";

import { applySessionCookies, authenticateRequest } from "../../../../../server/auth/session-store";
import { getDatabase } from "../../../../../server/db";
import { privateJsonHeaders } from "../../../../../server/http/private-response";
import { createWorkComment } from "../../../../../server/works/comments";
import { revalidateWorkTags } from "../../../../../server/works/write-cache";

function respond(
  payload: unknown,
  status: number,
  token: string | null,
  sessionExpiresAt: Date | null,
  retryAfterSeconds?: number,
): Response {
  const headers = privateJsonHeaders({ "content-type": "application/json" });
  if (retryAfterSeconds !== undefined) {
    headers.set("retry-after", String(retryAfterSeconds));
  }
  const response = new NextResponse(JSON.stringify(payload), { status, headers });
  if (token !== null && sessionExpiresAt !== null) {
    applySessionCookies(response, token, sessionExpiresAt);
  }
  return response;
}

/**
 * POST /api/works/[slug]/comments — authenticated comment or nested reply.
 * The path slug supplies `workSlug`; an identity is chosen by the server, never
 * by a client-sent display name.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const { slug } = await context.params;
  const handle = await getDatabase();
  const { token, actor, sessionExpiresAt } = await authenticateRequest(handle.client, request);
  if (actor === null) return respond({ error: "unauthorized" }, 401, null, null);

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return respond({ error: "invalid_json" }, 400, token, sessionExpiresAt);
  }
  const record =
    typeof raw === "object" && raw !== null && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : null;
  const rawInput = record === null ? raw : { ...record, workSlug: slug };

  const outcome = await createWorkComment(handle.client, { actor, rawInput, now: new Date() });
  if (!outcome.ok) {
    const retryAfterSeconds = outcome.retryAfterSeconds ?? undefined;
    return respond(
      retryAfterSeconds === undefined
        ? { error: outcome.code }
        : { error: outcome.code, retryAfterSeconds },
      outcome.status,
      token,
      sessionExpiresAt,
      retryAfterSeconds,
    );
  }

  // The reading page renders the new floor and its count; guest FOLIOS echoes
  // derive from the same row. Refresh both only after the comment committed
  // (no failed or rejected identity path reaches this line).
  await revalidateWorkTags([cacheTag.work(slug), cacheTag.salon("folios"), cacheTag.home()]);

  return respond(
    { ok: true, commentRef: outcome.commentRef, comment: outcome.comment },
    200,
    token,
    sessionExpiresAt,
  );
}
