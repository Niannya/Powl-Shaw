import { hasGrant } from "../../../../server/auth/management";
/**
 * POST /api/admin/invites — admin-only invite issuance (03 §4 R1).
 *
 * Only `admin` may mint codes; the response is private no-store because the
 * code is a registration credential. The generated `PS-XXXX-XXXX-XXXX` string
 * is the only value an operator needs to hand to a prospective member.
 */
import { NextResponse } from "next/server";
import { adminIssueInviteInputSchema } from "@powlshaw/contracts";
import { getDatabase } from "../../../../server/db";
import { issueInviteCode } from "../../../../server/auth/admin";
import { authenticateRequest } from "../../../../server/auth/session-store";
import { privateJson, withPrivateNoStore } from "../../../../server/http/private-response";

export async function POST(request: Request): Promise<Response> {
  const handle = await getDatabase();
  const auth = await authenticateRequest(handle.client, request);
  if (!auth.actor) return privateJson({ error: "unauthorized" }, 401);
  if (!(await hasGrant(handle.client, auth.actor.id, "members")))
    return privateJson({ error: "forbidden" }, 403);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return privateJson({ error: "invalid_json" }, 400);
  }
  const parsed = adminIssueInviteInputSchema.safeParse(body);
  if (!parsed.success) return privateJson({ error: "invalid_input" }, 400);

  const invite = await issueInviteCode(handle.client, {
    actorId: auth.actor.id,
    batchLabel: parsed.data.batchLabel,
    maxUses: parsed.data.maxUses,
    expiresAt: parsed.data.expiresAt,
  });

  return NextResponse.json(
    { code: invite.code, id: invite.id, maxUses: invite.maxUses, expiresAt: invite.expiresAt },
    { status: 201, headers: withPrivateNoStore() },
  );
}
