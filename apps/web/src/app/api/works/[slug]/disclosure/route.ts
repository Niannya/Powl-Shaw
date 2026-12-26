import { NextResponse } from "next/server";

import { applySessionCookies, authenticateRequest } from "../../../../../server/auth/session-store";
import { getDatabase } from "../../../../../server/db";
import { privateJsonHeaders } from "../../../../../server/http/private-response";
import {
  setWorkDisclosure,
  WORK_DISCLOSURE_ACTIONS,
  type WorkDisclosureAction,
} from "../../../../../server/works/disclosure";

function respond(
  payload: unknown,
  status: number,
  token: string | null,
  sessionExpiresAt: Date | null,
): Response {
  const headers = privateJsonHeaders({ "content-type": "application/json" });
  const response = new NextResponse(JSON.stringify(payload), { status, headers });
  if (token !== null && sessionExpiresAt !== null) {
    applySessionCookies(response, token, sessionExpiresAt);
  }
  return response;
}

function isAction(value: unknown): value is WorkDisclosureAction {
  return (
    typeof value === "string" && (WORK_DISCLOSURE_ACTIONS as readonly string[]).includes(value)
  );
}

/**
 * POST /api/works/[slug]/disclosure — explicit publication of a sealed body or
 * of the byline identities. The route re-reads the session from the database
 * (never trusting `x-ps-internal-user`), ignores any slug in the body, and
 * performs one action per request so the two disclosures cannot chain.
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
  const action = record?.["action"];
  const expectedVersion = record?.["expectedVersion"];
  if (!isAction(action) || typeof expectedVersion !== "number") {
    return respond({ error: "invalid_input" }, 400, token, sessionExpiresAt);
  }

  const outcome = await setWorkDisclosure(handle.client, {
    actorId: actor.id,
    workSlug: slug,
    action,
    expectedVersion,
    now: new Date(),
  });
  if (!outcome.ok) {
    return respond(
      outcome.currentVersion === null
        ? { error: outcome.code }
        : { error: outcome.code, currentVersion: outcome.currentVersion },
      outcome.status,
      token,
      sessionExpiresAt,
    );
  }
  return respond(
    {
      ok: true,
      action: outcome.action,
      workSlug: outcome.workSlug,
      visibility: outcome.visibility,
      version: outcome.version,
    },
    200,
    token,
    sessionExpiresAt,
  );
}
