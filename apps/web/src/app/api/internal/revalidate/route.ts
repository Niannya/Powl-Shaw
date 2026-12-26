import { timingSafeEqual } from "node:crypto";
import { revalidateTag } from "next/cache";
import { NextResponse } from "next/server";
import { isCacheTag, type CacheTag } from "@powlshaw/contracts";
import { getDatabase } from "../../../../../../../packages/db/src/client";
import { drainPendingTags, PendingTagsCapacityError } from "../../../../server/cache/pending-tags";

const PRIVATE_HEADERS = { "cache-control": "private, no-store" } as const;

function privateJson(body: unknown, status: number): NextResponse {
  return NextResponse.json(body, { status, headers: PRIVATE_HEADERS });
}

function secureEquals(left: string, right: string): boolean {
  const a = Buffer.from(left, "utf8");
  const b = Buffer.from(right, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function authorized(request: Request): "ok" | "unauthorized" | "unconfigured" {
  const secret = process.env.REVALIDATE_SECRET;
  if (!secret) return "unconfigured";
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer (.+)$/.exec(header);
  if (!match || !secureEquals(match[1] ?? "", secret)) return "unauthorized";
  return "ok";
}

interface RequestedTags {
  readonly ok: boolean;
  readonly tags: CacheTag[];
}

/**
 * `{ tags: string[] }` (01 §5.1) is optional: an empty body drains the whole
 * durable queue. Every requested tag must pass the V6 `cacheTag` whitelist.
 *
 * This is only one drain pass. The queue uses a two-pass handshake (dispatch,
 * then confirm in a later request at least `PENDING_TAGS_CONFIRM_DELAY_MS`
 * later), so `revalidated` is empty when the tags were just dispatched and
 * `dispatched` / `deferred` report the state. The independent confirming pass
 * is a deployment-side scheduler (for example `.github/workflows/cache-drain.yml`)
 * that POSTs an empty body to this same endpoint after the delay.
 */
async function readRequestedTags(request: Request): Promise<RequestedTags> {
  let text = "";
  try {
    text = await request.text();
  } catch {
    return { ok: false, tags: [] };
  }
  if (text.trim().length === 0) return { ok: true, tags: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, tags: [] };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, tags: [] };
  }
  const raw = (parsed as { tags?: unknown }).tags;
  if (raw === undefined) return { ok: true, tags: [] };
  if (!Array.isArray(raw)) return { ok: false, tags: [] };
  const tags: CacheTag[] = [];
  for (const value of raw) {
    if (typeof value !== "string" || !isCacheTag(value)) return { ok: false, tags: [] };
    tags.push(value);
  }
  return { ok: true, tags: Array.from(new Set(tags)) };
}

export async function POST(request: Request): Promise<NextResponse> {
  const auth = authorized(request);
  if (auth === "unconfigured") {
    return privateJson({ error: "revalidate_not_configured" }, 503);
  }
  if (auth === "unauthorized") {
    return privateJson({ error: "unauthorized" }, 401);
  }

  const requested = await readRequestedTags(request);
  if (!requested.ok) {
    return privateJson({ error: "invalid_body" }, 400);
  }

  const requestedFailed: CacheTag[] = [];
  for (const tag of requested.tags) {
    try {
      revalidateTag(tag, { expire: 0 });
    } catch {
      requestedFailed.push(tag);
    }
  }

  try {
    const { client } = await getDatabase();
    const result = await drainPendingTags(client, (tag) => {
      revalidateTag(tag, { expire: 0 });
    });
    const failed = [...requestedFailed, ...result.failed];
    return privateJson(
      {
        requested: requested.tags,
        requestedFailed,
        revalidated: result.revalidated,
        remaining: result.remaining,
        bulkRemaining: result.bulkRemaining,
        conflicts: result.conflicts,
        corrupt: result.corrupt,
        batches: result.batches,
        dispatched: result.dispatched,
        deferred: result.deferred,
        failed,
      },
      failed.length > 0 ? 503 : 200,
    );
  } catch (error) {
    // Never leak a success shape when the drain could not complete; the caller
    // (cron / operator) must retry and the queue stays durable.
    const code =
      error instanceof PendingTagsCapacityError ? "pending_tags_capacity" : "revalidate_failed";
    return privateJson(
      {
        error: code,
        requested: requested.tags,
        requestedFailed,
      },
      503,
    );
  }
}
