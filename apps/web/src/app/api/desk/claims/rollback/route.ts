/**
 * Self-service claim cancellation (pending) and per-work rollback (approved).
 */
import { getDatabase } from "../../../../../server/db";
import { authenticateRequest } from "../../../../../server/auth/session-store";
import { cancelOwnPenNameClaim, rollbackClaimedWork } from "../../../../../server/auth/claims";
import { privateJson } from "../../../../../server/http/private-response";
import { PendingTagsCapacityError } from "../../../../../server/cache/pending-tags";
import { schedulePendingTagDrain } from "../../../../../server/cache/drain";
import { scheduleSearchReindex } from "../../../../../server/events/reveal-drain";
import { enforceNamedAction } from "../../../../../server/auth/rate-limit";
import { revalidateWorkTags } from "../../../../../server/works/write-cache";

export async function POST(request: Request): Promise<Response> {
  const handle = await getDatabase();
  const { actor } = await authenticateRequest(handle.client, request);
  if (!actor) return privateJson({ error: "unauthorized" }, 401);
  const limited = await enforceNamedAction(handle.client, "pen_name_write", actor.id);
  if (!limited.allowed) {
    return privateJson(
      { error: "rate_limited", retryAfterSeconds: limited.retryAfterSeconds },
      429,
      { "retry-after": String(limited.retryAfterSeconds) },
    );
  }

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return privateJson({ error: "invalid_json" }, 400);
  }
  if (typeof raw !== "object" || raw === null) {
    return privateJson({ error: "invalid_input" }, 400);
  }
  const body = raw as Record<string, unknown>;
  const action = body["action"];
  const claimId = typeof body["claimId"] === "string" ? body["claimId"].trim() : "";
  if (!claimId) return privateJson({ error: "invalid_input" }, 400);

  if (action === "cancel") {
    const result = await cancelOwnPenNameClaim(handle.client, { claimId, userId: actor.id });
    if (!result.ok) return privateJson({ error: result.code }, result.status);
    return privateJson({ ok: true, claimId: result.claimId }, 200);
  }

  if (action === "rollback_work" || action === "rollback_legacy") {
    const workId =
      action === "rollback_legacy"
        ? null
        : typeof body["workId"] === "string" && body["workId"].trim().length > 0
          ? body["workId"].trim()
          : null;
    if (action === "rollback_work" && workId === null) {
      return privateJson({ error: "invalid_input" }, 400);
    }

    let result: Awaited<ReturnType<typeof rollbackClaimedWork>>;
    try {
      result = await rollbackClaimedWork(handle.client, {
        claimId,
        workId,
        actorId: actor.id,
        now: new Date(),
      });
    } catch (error) {
      const code =
        error instanceof PendingTagsCapacityError
          ? "pending_tags_capacity"
          : "claim_rollback_failed";
      return privateJson({ error: code }, 503);
    }
    if (!result.ok) return privateJson({ error: result.code }, result.status);

    await revalidateWorkTags(result.cacheTags);
    schedulePendingTagDrain();
    scheduleSearchReindex(handle.client);
    return privateJson(
      {
        ok: true,
        claimId: result.claimId,
        workId: result.workId,
        workSlug: result.workSlug,
        restoredAuthorSlug: result.restoredAuthorSlug,
      },
      200,
    );
  }

  return privateJson({ error: "invalid_action" }, 400);
}
