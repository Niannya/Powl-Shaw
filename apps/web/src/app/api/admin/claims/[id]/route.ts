import { hasGrant } from "../../../../../server/auth/management";
/**
 * 03 §4 R3 — admin-only pen-name claim review.
 *
 * Curators cannot decide claims: ownership transfer is account security and is
 * reserved to `admin`. The route never trusts client headers; it DB-verifies
 * the session through `authenticateRequest`.
 */
import { getDatabase } from "../../../../../server/db";
import { authenticateRequest } from "../../../../../server/auth/session-store";
import { approvePenNameClaim, rejectPenNameClaim } from "../../../../../server/auth/claims";
import { privateJson } from "../../../../../server/http/private-response";
import { PendingTagsCapacityError } from "../../../../../server/cache/pending-tags";
import { schedulePendingTagDrain } from "../../../../../server/cache/drain";
import { scheduleSearchReindex } from "../../../../../server/events/reveal-drain";
import { revalidateWorkTags } from "../../../../../server/works/write-cache";

type ClaimAction = "approve" | "reject";

function parseAction(rawInput: unknown): ClaimAction | null {
  if (typeof rawInput !== "object" || rawInput === null) return null;
  const action = (rawInput as Record<string, unknown>).action;
  return action === "approve" || action === "reject" ? action : null;
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await context.params;
  const handle = await getDatabase();
  const { actor } = await authenticateRequest(handle.client, request);
  if (!actor) return privateJson({ error: "unauthorized" }, 401);
  if (!(await hasGrant(handle.client, actor.id, "members")))
    return privateJson({ error: "forbidden" }, 403);

  let rawInput: unknown;
  try {
    rawInput = await request.json();
  } catch {
    return privateJson({ error: "invalid_json" }, 400);
  }
  const action = parseAction(rawInput);
  if (action === null) return privateJson({ error: "invalid_action" }, 400);

  const decideClaim = action === "approve" ? approvePenNameClaim : rejectPenNameClaim;
  let result: Awaited<ReturnType<typeof approvePenNameClaim>>;
  try {
    result = await decideClaim(handle.client, {
      claimId: id,
      reviewerId: actor.id,
      now: new Date(),
    });
  } catch (error) {
    const code =
      error instanceof PendingTagsCapacityError ? "pending_tags_capacity" : "claim_review_failed";
    return privateJson({ error: code }, 503);
  }
  if (!result.ok) return privateJson({ error: result.code }, result.status);

  // The approval transaction committed the queue intent. Expire the tags for
  // this request, but leave the durable registrations to the two-pass drain;
  // one synchronous expiry is not a shared-cache backend acknowledgement.
  await revalidateWorkTags(result.cacheTags);
  schedulePendingTagDrain();
  scheduleSearchReindex(handle.client);
  return privateJson(
    {
      authorSlug: result.authorSlug,
      affectedUserIds: result.affectedUserIds,
      cacheTags: result.cacheTags,
    },
    200,
  );
}
