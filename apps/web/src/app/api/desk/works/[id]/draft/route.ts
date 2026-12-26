import { NextResponse } from "next/server";

import { saveWorkDraftInputSchema } from "@powlshaw/contracts";

import { enforceNamedAction } from "../../../../../../server/auth/rate-limit";
import {
  applySessionCookies,
  authenticateRequest,
} from "../../../../../../server/auth/session-store";
import { privateJsonHeaders } from "../../../../../../server/http/private-response";
import { getDatabase } from "../../../../../../server/db";
import { saveWorkDraft } from "../../../../../../server/works/drafts";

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
  const record = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : null;
  const candidate = record === null ? raw : { ...record, workId: record["workId"] ?? id };
  const parsed = saveWorkDraftInputSchema.safeParse(candidate);
  if (!parsed.success) return respond({ error: "invalid_input" }, 400, token, sessionExpiresAt);
  if (parsed.data.workId !== id) {
    return respond({ error: "invalid_input" }, 400, token, sessionExpiresAt);
  }

  const limit = await enforceNamedAction(handle.client, "work_save", actor.id);
  if (!limit.allowed) {
    return respond(
      { error: "rate_limited", retryAfterSeconds: limit.retryAfterSeconds },
      429,
      token,
      sessionExpiresAt,
    );
  }

  const outcome = await saveWorkDraft(handle.client, {
    actorId: actor.id,
    workId: parsed.data.workId,
    chapterId: parsed.data.chapterId,
    baseVersion: parsed.data.baseVersion,
    draftTitle: parsed.data.draftTitle,
    draftDocJson: parsed.data.draftDocJson,
    draftRawCss: parsed.data.draftRawCss,
    draftSidenotesJson: parsed.data.draftSidenotesJson,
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
  return respond(
    {
      ok: true,
      draftId: outcome.draftId,
      baseVersion: outcome.baseVersion,
      updatedAt: outcome.updatedAt,
    },
    200,
    token,
    sessionExpiresAt,
  );
}
