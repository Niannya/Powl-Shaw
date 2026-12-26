/**
 * POST /api/auth/register — invite-only account creation (03 §3.1 / §4 R1).
 *
 * Success issues the 30-day `ps_session` + `ps_logged_in=1` pair exactly like
 * login. `nextPath` in the body is intentionally ignored: the client decides
 * where to navigate after the 201, the server never echoes a redirect target.
 */
import { NextResponse } from "next/server";
import { getDatabase } from "../../../../server/db";
import { registerWithInvite } from "../../../../server/auth/identity";
import { applySessionCookies } from "../../../../server/auth/session-store";
import { opaqueAccountScope } from "../../../../server/auth/session";
import { clientIpFromHeaders, hashIp } from "../../../../server/auth/tokens";
import { privateJson, withPrivateNoStore } from "../../../../server/http/private-response";

export async function POST(request: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return privateJson({ error: "invalid_json" }, 400);
  }

  const handle = await getDatabase();
  const result = await registerWithInvite(handle.client, body, {
    ipHash: hashIp(clientIpFromHeaders(request.headers)),
  });
  if (!result.ok) {
    if (result.retryAfterSeconds !== undefined) {
      return privateJson(
        { error: result.code, retryAfterSeconds: result.retryAfterSeconds },
        result.status,
        { "retry-after": String(result.retryAfterSeconds) },
      );
    }
    return privateJson({ error: result.code }, result.status);
  }

  const response = NextResponse.json(
    { ok: true, accountScope: opaqueAccountScope(result.userId) },
    { status: 201, headers: withPrivateNoStore() },
  );
  applySessionCookies(response, result.session.token, result.session.expiresAt);
  return response;
}
