/**
 * POST /api/auth/logout — always idempotent (03 §4 R1).
 *
 * A missing, malformed or already-revoked session still returns 204 and clears
 * both cookies, so the visible chrome cannot get stuck in a logged-in state.
 */
import { NextResponse } from "next/server";
import { getDatabase } from "../../../../server/db";
import { logout } from "../../../../server/auth/identity";
import { readSessionToken } from "../../../../server/auth/session";
import { clearSessionCookies } from "../../../../server/auth/session-store";
import { withPrivateNoStore } from "../../../../server/http/private-response";

export async function POST(request: Request): Promise<Response> {
  const handle = await getDatabase();
  await logout(handle.client, readSessionToken(request));

  const response = new NextResponse(null, { status: 204, headers: withPrivateNoStore() });
  clearSessionCookies(response);
  return response;
}
