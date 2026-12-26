import { hasGrant } from "../../../../../../server/auth/management";
import { NextResponse } from "next/server";

import { enforceNamedAction } from "../../../../../../server/auth/rate-limit";
import {
  applySessionCookies,
  authenticateRequest,
} from "../../../../../../server/auth/session-store";
import { privateJsonHeaders } from "../../../../../../server/http/private-response";
import { getDatabase } from "../../../../../../server/db";
import { isUlidLike } from "../../../../../../server/works/ids";
import { takeDownWork } from "../../../../../../server/works/takedown";
import { PendingTagsCapacityError } from "../../../../../../server/cache/pending-tags";
import { schedulePendingTagDrain } from "../../../../../../server/cache/drain";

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
  context: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const { slug } = await context.params;
  const handle = await getDatabase();
  const { token, actor, sessionExpiresAt } = await authenticateRequest(handle.client, request);
  if (actor === null) return respond({ error: "unauthorized" }, 401, null, null);
  if (isUlidLike(slug)) return respond({ error: "invalid_input" }, 400, token, sessionExpiresAt);

  if (!(await hasGrant(handle.client, actor.id, "moderation"))) {
    return respond({ error: "forbidden" }, 403, token, sessionExpiresAt);
  }
  const limit = await enforceNamedAction(handle.client, "work_takedown", actor.id);
  if (!limit.allowed) {
    return respond(
      { error: "rate_limited", retryAfterSeconds: limit.retryAfterSeconds },
      429,
      token,
      sessionExpiresAt,
    );
  }

  let outcome: Awaited<ReturnType<typeof takeDownWork>>;
  try {
    outcome = await takeDownWork(handle.client, { actorId: actor.id, workSlug: slug });
  } catch (error) {
    const code =
      error instanceof PendingTagsCapacityError ? "pending_tags_capacity" : "works_write_failed";
    return respond({ error: code }, 503, token, sessionExpiresAt);
  }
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
      workSlug: outcome.workSlug,
      excluded: outcome.excluded,
      affected: outcome.affected,
      cacheTags: [...outcome.cacheTags],
    },
    200,
    token,
    sessionExpiresAt,
  );
}
