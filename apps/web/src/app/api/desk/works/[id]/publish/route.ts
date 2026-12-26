import { NextResponse } from "next/server";

import { publishWorkInputSchema } from "@powlshaw/contracts";

import { enforceNamedAction } from "../../../../../../server/auth/rate-limit";
import {
  applySessionCookies,
  authenticateRequest,
} from "../../../../../../server/auth/session-store";
import { privateJsonHeaders } from "../../../../../../server/http/private-response";
import { getDatabase } from "../../../../../../server/db";
import { schedulePendingTagDrain } from "../../../../../../server/cache/drain";
import { publishWork } from "../../../../../../server/works/publish";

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

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return respond({ error: "invalid_json" }, 400, token, sessionExpiresAt);
  }
  const parsed = publishWorkInputSchema.safeParse(raw);
  if (!parsed.success) return respond({ error: "invalid_input" }, 400, token, sessionExpiresAt);
  const payload = parsed.data;

  const limit = await enforceNamedAction(handle.client, "work_publish", actor.id);
  if (!limit.allowed) {
    return respond(
      { error: "rate_limited", retryAfterSeconds: limit.retryAfterSeconds },
      429,
      token,
      sessionExpiresAt,
    );
  }

  let existingWorkId: string | null;
  if (id === "new") {
    if (payload.workId !== undefined) {
      return respond({ error: "invalid_input" }, 400, token, sessionExpiresAt);
    }
    existingWorkId = null;
  } else {
    if (payload.workId !== undefined && payload.workId !== id) {
      return respond({ error: "invalid_input" }, 400, token, sessionExpiresAt);
    }
    // `id !== "new"` always means an edit, never creation. The editor always
    // sends the version it loaded; a missing version could silently overwrite
    // another editor's update (owner, co-author or admin), so reject it before
    // any existence lookup. Creation is the only path without a version.
    if (payload.expectedVersion === undefined) {
      return respond({ error: "expected_version_required" }, 400, token, sessionExpiresAt);
    }
    existingWorkId = id;
  }

  const outcome = await publishWork(handle.client, {
    actorId: actor.id,
    existingWorkId,
    payload,
  });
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
      workId: outcome.workId,
      ...outcome.result,
      // Invalidation is internal. Do not return profile or hidden event identifiers.
      cacheTags: outcome.cacheTags.filter((tag) => !tag.includes(":") || tag === "salon:folios"),
    },
    200,
    token,
    sessionExpiresAt,
  );
}
