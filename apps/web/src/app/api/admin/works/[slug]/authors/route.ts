/**
 * Staff work-author relationship management (`moderation` grant):
 * POST /api/admin/works/[slug]/authors
 *   - { action: "unbind", creditId, displayName? }
 *   - { action: "rename_unclaimed", creditId, displayName }
 *   - { action: "assign_user", creditId, targetUserId, penName? }
 */
import { NextResponse } from "next/server";
import { hasGrant } from "../../../../../../server/auth/management";
import {
  applySessionCookies,
  authenticateRequest,
} from "../../../../../../server/auth/session-store";
import { privateJsonHeaders } from "../../../../../../server/http/private-response";
import { getDatabase } from "../../../../../../server/db";
import { isUlidLike } from "../../../../../../server/works/ids";
import { tryDecodeURIComponent } from "../../../../../../server/http/percent-decode";
import {
  adminAssignWorkAuthor,
  adminRenameUnclaimedAuthor,
  adminUnbindWorkAuthor,
  type AdminWorkAuthorResult,
} from "../../../../../../server/works/admin-works";
import { PendingTagsCapacityError } from "../../../../../../server/cache/pending-tags";
import { schedulePendingTagDrain } from "../../../../../../server/cache/drain";
import { scheduleSearchReindex } from "../../../../../../server/events/reveal-drain";
import { revalidateWorkTags } from "../../../../../../server/works/write-cache";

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
  context: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const rawSlug = (await context.params).slug;
  const slug = tryDecodeURIComponent(rawSlug);
  const handle = await getDatabase();
  const { token, actor, sessionExpiresAt } = await authenticateRequest(handle.client, request);
  if (actor === null) return respond({ error: "unauthorized" }, 401, null, null);
  if (slug === null || isUlidLike(slug)) {
    return respond({ error: "invalid_input" }, 400, token, sessionExpiresAt);
  }

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return respond({ error: "invalid_json" }, 400, token, sessionExpiresAt);
  }
  if (typeof raw !== "object" || raw === null) {
    return respond({ error: "invalid_input" }, 400, token, sessionExpiresAt);
  }
  const body = raw as Record<string, unknown>;
  const action = body["action"];
  const requiredGrant =
    action === "rename_unclaimed"
      ? "moderation"
      : action === "unbind" || action === "assign_user"
        ? "members"
        : null;
  if (requiredGrant === null) {
    return respond({ error: "invalid_input" }, 400, token, sessionExpiresAt);
  }
  if (!(await hasGrant(handle.client, actor.id, requiredGrant))) {
    return respond({ error: "forbidden" }, 403, token, sessionExpiresAt);
  }
  const creditId = typeof body["creditId"] === "string" ? body["creditId"].trim() : "";
  if (!creditId) return respond({ error: "invalid_input" }, 400, token, sessionExpiresAt);

  let outcome: AdminWorkAuthorResult;
  try {
    if (action === "unbind") {
      const displayName = typeof body["displayName"] === "string" ? body["displayName"] : null;
      outcome = await adminUnbindWorkAuthor(handle.client, {
        actorId: actor.id,
        workSlug: slug,
        creditId,
        displayName,
        now: new Date(),
      });
    } else if (action === "rename_unclaimed") {
      const displayName = typeof body["displayName"] === "string" ? body["displayName"] : "";
      outcome = await adminRenameUnclaimedAuthor(handle.client, {
        actorId: actor.id,
        workSlug: slug,
        creditId,
        displayName,
        now: new Date(),
      });
    } else if (action === "assign_user") {
      const targetUserId =
        typeof body["targetUserId"] === "string" ? body["targetUserId"].trim() : "";
      if (!targetUserId) return respond({ error: "invalid_input" }, 400, token, sessionExpiresAt);
      const penName = typeof body["penName"] === "string" ? body["penName"] : null;
      outcome = await adminAssignWorkAuthor(handle.client, {
        actorId: actor.id,
        workSlug: slug,
        creditId,
        targetUserId,
        penName,
        now: new Date(),
      });
    } else {
      return respond({ error: "invalid_action" }, 400, token, sessionExpiresAt);
    }
  } catch (error) {
    const code =
      error instanceof PendingTagsCapacityError ? "pending_tags_capacity" : "works_write_failed";
    return respond({ error: code }, 503, token, sessionExpiresAt);
  }

  if (!outcome.ok) {
    return respond({ error: outcome.code }, outcome.status, token, sessionExpiresAt);
  }

  await revalidateWorkTags(outcome.cacheTags);
  schedulePendingTagDrain();
  scheduleSearchReindex(handle.client);
  return respond(
    {
      ok: true,
      workSlug: outcome.workSlug,
      creditId: outcome.creditId,
      authorId: outcome.authorId,
      authorSlug: outcome.authorSlug,
      displayName: outcome.displayName,
      claimedByUserId: outcome.claimedByUserId,
    },
    200,
    token,
    sessionExpiresAt,
  );
}
