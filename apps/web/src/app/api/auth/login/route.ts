/**
 * POST /api/auth/login — username/password sign-in (03 §4 R1).
 *
 * The domain layer owns the two-layer `auth_rate_limits` decision; this route
 * only maps `rate_limited` to a 429 with `Retry-After`. Every failure path is
 * cookie-free so a captured response can never mint a session.
 */
import { NextResponse } from "next/server";
import { getDatabase } from "../../../../server/db";
import { login } from "../../../../server/auth/identity";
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
  const result = await login(handle.client, body, {
    ipHash: hashIp(clientIpFromHeaders(request.headers)),
  });
  if (!result.ok) {
    const retryAfterSeconds = result.retryAfterSeconds;
    return retryAfterSeconds === undefined
      ? privateJson({ error: result.code }, result.status)
      : privateJson({ error: result.code }, result.status, {
          "retry-after": String(retryAfterSeconds),
        });
  }

  const response = NextResponse.json(
    { ok: true, accountScope: opaqueAccountScope(result.actor.id) },
    { status: 200, headers: withPrivateNoStore() },
  );
  applySessionCookies(response, result.session.token, result.session.expiresAt);
  return response;
}
