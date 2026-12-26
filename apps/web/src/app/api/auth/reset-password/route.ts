/**
 * POST /api/auth/reset-password — redeem a 15-minute one-time code (03 §4 R1).
 *
 * Redeeming revokes every existing session for the account, so the response
 * clears both session cookies; the user signs in again with the new password.
 */
import { NextResponse } from "next/server";
import { getDatabase } from "../../../../server/db";
import { resetPassword } from "../../../../server/auth/identity";
import { clearSessionCookies } from "../../../../server/auth/session-store";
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
  const result = await resetPassword(handle.client, body, {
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
  clearSessionCookies(response);
  return response;
}
