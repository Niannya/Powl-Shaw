import { timingSafeEqual } from "node:crypto";

import { NextResponse } from "next/server";

import { getDatabase } from "../../../../../../../../packages/db/src/client";
import { schedulePendingTagDrain } from "../../../../../server/cache/drain";
import { runEventsTick } from "../../../../../server/events/cron";
import { sweepPendingRevocations } from "../../../../../server/reading/revocation-push";

export const maxDuration = 300;

function secureEquals(left: string, right: string): boolean {
  const a = Buffer.from(left, "utf8");
  const b = Buffer.from(right, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

type Authorization = "ok" | "unauthorized" | "unconfigured";

function authorize(request: Request): Authorization {
  const secret = process.env.CRON_SECRET;
  if (!secret) return "unconfigured";
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer (.+)$/.exec(header);
  if (!match || !secureEquals(match[1] ?? "", secret)) return "unauthorized";
  return "ok";
}

/**
 * `05 §2 R3`: the only scheduled entry point for event deadlines and the
 * batched FTS5 rebuild. Authorization is a timing-safe bearer comparison and
 * the response is never cached.
 */
export async function GET(request: Request): Promise<NextResponse> {
  const authorized = authorize(request);
  if (authorized === "unconfigured") {
    return NextResponse.json(
      { ok: false, error: "cron_not_configured" },
      { status: 503, headers: { "cache-control": "private, no-store" } },
    );
  }
  if (authorized === "unauthorized") {
    return NextResponse.json(
      { ok: false, error: "unauthorized" },
      { status: 401, headers: { "cache-control": "private, no-store" } },
    );
  }

  const { client } = await getDatabase();
  const result = await runEventsTick(client, { reindexLimit: 200 });
  schedulePendingTagDrain();
  try {
    await sweepPendingRevocations(client, { limit: 4 });
  } catch {
    // Pending records remain durable for the next tick.
  }
  return NextResponse.json(result, {
    status: 200,
    headers: { "cache-control": "private, no-store" },
  });
}
