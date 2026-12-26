import { NextResponse } from "next/server";

import { enforceNamedAction } from "../../../../../../server/auth/rate-limit";
import {
  applySessionCookies,
  authenticateRequest,
} from "../../../../../../server/auth/session-store";
import { privateJsonHeaders } from "../../../../../../server/http/private-response";
import { getDatabase } from "../../../../../../server/db";
import { schedulePendingTagDrain } from "../../../../../../server/cache/drain";
import { withdrawWork } from "../../../../../../server/works/withdraw";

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

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await context.params;
  const handle = await getDatabase();
  const { token, actor, sessionExpiresAt } = await authenticateRequest(handle.client, request);
  if (actor === null) return respond({ error: "unauthorized" }, 401, null, null);

  const limit = await enforceNamedAction(handle.client, "work_withdraw", actor.id);
  if (!limit.allowed) {
    return respond(
      { error: "rate_limited", retryAfterSeconds: limit.retryAfterSeconds },
      429,
      token,
      sessionExpiresAt,
    );
  }

  const outcome = await withdrawWork(handle.client, { actorId: actor.id, workId: id });
  if (!outcome.ok) {
    return respond(
      {
        error: outcome.code,
        ...(outcome.currentVersion === null ? {} : { currentVersion: outcome.currentVersion }),
      },
      outcome.status,
      token,
      sessionExpiresAt,
    );
  }
  schedulePendingTagDrain();
  return respond(
    {
      ok: true,
      visibility: outcome.visibility,
      workId: outcome.workId,
      workSlug: outcome.workSlug,
      version: outcome.version,
      cacheTags: [...outcome.cacheTags],
    },
    200,
    token,
    sessionExpiresAt,
  );
}
