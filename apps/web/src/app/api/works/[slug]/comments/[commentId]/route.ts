import { NextResponse } from "next/server";

import { cacheTag } from "@powlshaw/contracts";

import {
  applySessionCookies,
  authenticateRequest,
} from "../../../../../../server/auth/session-store";
import { getDatabase } from "../../../../../../server/db";
import { privateJsonHeaders } from "../../../../../../server/http/private-response";
import { deleteWorkComment } from "../../../../../../server/works/comments";
import { revalidateWorkTags } from "../../../../../../server/works/write-cache";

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

/**
 * DELETE /api/works/[slug]/comments/[commentId] — owner or admin only.
 * Replies keep a soft-deleted floor; leaf comments are removed outright.
 */
export async function DELETE(
  request: Request,
  context: { params: Promise<{ slug: string; commentId: string }> },
): Promise<Response> {
  const { slug, commentId } = await context.params;
  const handle = await getDatabase();
  const { token, actor, sessionExpiresAt } = await authenticateRequest(handle.client, request);
  if (actor === null) return respond({ error: "unauthorized" }, 401, null, null);

  const outcome = await deleteWorkComment(handle.client, {
    actor,
    workSlug: slug,
    commentId,
    now: new Date(),
  });
  if (!outcome.ok) return respond({ error: outcome.code }, outcome.status, token, sessionExpiresAt);

  // A hard delete removes the floor from the reading page; a soft delete blanks
  // it in place. Guest FOLIOS echoes change too. Both are already committed, so
  // only this success path refreshes them.
  await revalidateWorkTags([cacheTag.work(slug), cacheTag.salon("folios"), cacheTag.home()]);

  return respond({ ok: true, mode: outcome.mode }, 200, token, sessionExpiresAt);
}
