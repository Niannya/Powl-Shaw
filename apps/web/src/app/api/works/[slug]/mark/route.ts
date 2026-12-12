import { NextResponse } from "next/server";

import { cacheTag } from "@powlshaw/contracts";

import { applySessionCookies, authenticateRequest } from "../../../../../server/auth/session-store";
import { getDatabase } from "../../../../../server/db";
import { privateJsonHeaders } from "../../../../../server/http/private-response";
import { upsertWorkMark } from "../../../../../server/works/marks";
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
 * POST /api/works/[slug]/mark — authenticated upsert of the current reader's
 * mark. The path slug is authoritative: any `targetSlug` in the body is ignored.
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
  const rawInput = record === null ? raw : { ...record, targetSlug: slug };

  const outcome = await upsertWorkMark(handle.client, { actor, rawInput, now: new Date() });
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

  // The reading page's own mark widget and the guest FOLIOS read-status counts
  // both changed at commit time; a failed mark above never reaches this line.
  await revalidateWorkTags([cacheTag.work(slug), cacheTag.salon("folios")]);

  return respond(
    {
      ok: true,
      isPublicMark: outcome.isPublicMark,
      ...(outcome.isPublicMark ? { mark: outcome.mark } : {}),
      privateMark: outcome.privateMark,
    },
    200,
    token,
    sessionExpiresAt,
  );
}
