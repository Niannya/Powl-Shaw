/**
 * 03 §4 R3 — the account's own pen-name claims (`GET`) and new submissions (`POST`).
 * Both responses are private/no-store because the payload is account-scoped.
 */
import { getDatabase } from "../../../../server/db";
import { authenticateRequest } from "../../../../server/auth/session-store";
import { listOwnClaims, submitPenNameClaim } from "../../../../server/auth/claims";
import { privateJson } from "../../../../server/http/private-response";

export async function GET(request: Request): Promise<Response> {
  const handle = await getDatabase();
  const { actor } = await authenticateRequest(handle.client, request);
  if (!actor) return privateJson({ error: "unauthorized" }, 401);

  const claims = await listOwnClaims(handle.client, actor.id);
  return privateJson({ claims }, 200);
}

export async function POST(request: Request): Promise<Response> {
  const handle = await getDatabase();
  const { actor } = await authenticateRequest(handle.client, request);
  if (!actor) return privateJson({ error: "unauthorized" }, 401);

  let rawInput: unknown;
  try {
    rawInput = await request.json();
  } catch {
    return privateJson({ error: "invalid_json" }, 400);
  }

  // The picker identifies the exact piece even when titles and bylines repeat.
  // Reuse the same claim resolver and visibility checks as the public slug API.
  if (typeof rawInput === "object" && rawInput !== null && "targetWorkIds" in rawInput) {
    const ids = rawInput.targetWorkIds;
    if (
      !Array.isArray(ids) ||
      !ids.length ||
      ids.length > 100 ||
      ids.some((id) => typeof id !== "string" || id.length === 0 || id.length > 200) ||
      new Set(ids).size !== ids.length ||
      "authorSlug" in rawInput ||
      "targetWorkSlugs" in rawInput
    ) {
      return privateJson({ error: "invalid_target" }, 400);
    }
    const targets = await handle.client.execute({
      sql: `SELECT w.slug FROM json_each(?) j JOIN works w ON w.id=j.value
           WHERE w.visibility IN ('published','members_only')
             AND EXISTS (SELECT 1 FROM work_authors wa JOIN authors a ON a.id=wa.author_id
                         WHERE wa.work_id=w.id AND wa.is_revealed=1 AND a.claimed_by_user_id IS NULL AND a.is_claimable=1)
           ORDER BY j.key`,
      args: [JSON.stringify(ids)],
    });
    if (targets.rows.length !== ids.length) return privateJson({ error: "invalid_target" }, 400);
    rawInput = { ...rawInput, targetWorkSlugs: targets.rows.map((row) => String(row["slug"])) };
  }
  const result = await submitPenNameClaim(handle.client, {
    userId: actor.id,
    rawInput,
    now: new Date(),
  });
  if (!result.ok) {
    const retryAfter = result.retryAfterSeconds ?? null;
    return privateJson(
      { error: result.code, retryAfterSeconds: retryAfter },
      result.status,
      retryAfter === null ? undefined : { "retry-after": String(retryAfter) },
    );
  }
  return privateJson(
    {
      claimId: result.claimId,
      authorSlug: result.authorSlug,
      preferredPenName: result.preferredPenName,
    },
    201,
  );
}
