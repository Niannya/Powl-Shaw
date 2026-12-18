/**
 * POST /api/auth/change-password — authenticated self-service password change
 * (03 §4 R1).
 *
 * The session is verified against the database (`authenticateRequest`, never
 * `x-ps-internal-user`). On success every *other* session is revoked, so the
 * current browser keeps working and the cookie is re-issued with the fresh
 * expiry returned by the session store; a missing expiry falls back to the
 * 30-day contract.
 */
import { NextResponse } from "next/server";
import { changePasswordInputSchema } from "@powlshaw/contracts";
import { getDatabase } from "../../../../server/db";
import { changePassword } from "../../../../server/auth/identity";
import {
  authenticateRequest,
  applySessionCookies,
  clearSessionCookies,
  SESSION_TTL_MS,
} from "../../../../server/auth/session-store";
import { clientIpFromHeaders, hashIp } from "../../../../server/auth/tokens";
import { privateJson, withPrivateNoStore } from "../../../../server/http/private-response";

export async function POST(request: Request): Promise<Response> {
  const handle = await getDatabase();
  const auth = await authenticateRequest(handle.client, request);
  if (!auth.actor || !auth.token) {
    const response = NextResponse.json(
      { error: "unauthorized" },
      { status: 401, headers: withPrivateNoStore() },
    );
    if (auth.token) clearSessionCookies(response);
    return response;
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return privateJson({ error: "invalid_json" }, 400);
  }
  const parsed = changePasswordInputSchema.safeParse(body);
  if (!parsed.success) return privateJson({ error: "invalid_input" }, 400);

  const result = await changePassword(handle.client, parsed.data, {
    userId: auth.actor.id,
    currentToken: auth.token,
    currentPassword: parsed.data.currentPassword,
    newPassword: parsed.data.newPassword,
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

  const response = NextResponse.json({ ok: true }, { status: 200, headers: withPrivateNoStore() });
  applySessionCookies(
    response,
    result.session.token,
    result.session.expiresAt ?? new Date(Date.now() + SESSION_TTL_MS),
  );
  return response;
}
