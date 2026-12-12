import { canManageMember } from "../../../../../../server/auth/management";
/**
 * POST /api/admin/users/[id]/status — admin role and lifecycle governance
 * (03 §4 R1).
 *
 * The path id always wins over a conflicting `userId` in the body. An admin may
 * not suspend or deactivate themselves; the defensive cookie clear below exists
 * for a future self-targeting path and never weakens the 400 contract.
 */
import { NextResponse } from "next/server";
import { adminUpdateUserStatusInputSchema } from "@powlshaw/contracts";
import { getDatabase } from "../../../../../../server/db";
import {
  updateUserStatus,
  type IdentityResult,
  type StatusChangeSummary,
} from "../../../../../../server/auth/identity";
import { PendingTagsCapacityError } from "../../../../../../server/cache/pending-tags";
import {
  drainPendingTagQueue,
  schedulePendingTagDrain,
} from "../../../../../../server/cache/drain";
import {
  authenticateRequest,
  clearSessionCookies,
} from "../../../../../../server/auth/session-store";
import { privateJson, withPrivateNoStore } from "../../../../../../server/http/private-response";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const handle = await getDatabase();
  const auth = await authenticateRequest(handle.client, request);
  if (!auth.actor) return privateJson({ error: "unauthorized" }, 401);
  if (!(await canManageMember(handle.client, auth.actor.id, (await context.params).id)))
    return privateJson({ error: "forbidden" }, 403);

  const { id } = await context.params;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return privateJson({ error: "invalid_json" }, 400);
  }

  const merged =
    body !== null && typeof body === "object" && !Array.isArray(body)
      ? { ...(body as Record<string, unknown>), userId: id }
      : { userId: id };
  const parsed = adminUpdateUserStatusInputSchema.safeParse(merged);
  if (!parsed.success) return privateJson({ error: "invalid_input" }, 400);
  if (parsed.data.role !== undefined) return privateJson({ error: "invalid_input" }, 400);
  if (parsed.data.userId === auth.actor.id && parsed.data.status !== "active") {
    return privateJson({ error: "cannot_modify_self" }, 400);
  }

  let result: IdentityResult<StatusChangeSummary>;
  try {
    result = await updateUserStatus(handle.client, {
      targetUserId: parsed.data.userId,
      status: parsed.data.status,
      role: parsed.data.role,
      requirePreReview: parsed.data.requirePreReview,
      actorId: auth.actor.id,
    });
  } catch (error) {
    if (error instanceof PendingTagsCapacityError) {
      return privateJson({ error: "pending_tags_capacity" }, 503);
    }
    throw error;
  }
  if (!result.ok) return privateJson({ error: result.code }, result.status);

  // Deactivation registered its fan-out tags in the same transaction; drain
  // them now (best effort) and keep the independent scheduler as the backstop.
  await drainPendingTagQueue();
  schedulePendingTagDrain();

  const response = NextResponse.json(result, { status: 200, headers: withPrivateNoStore() });
  if (result.status !== "active" && parsed.data.userId === auth.actor.id) {
    clearSessionCookies(response);
  }
  return response;
}
