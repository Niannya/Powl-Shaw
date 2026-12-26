import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { getDatabase } from "../../../../../../../packages/db/src/client";
import { cleanupEnabled, runCleanupExpired } from "../../../../server/backup/cleanup";
import { privateJson } from "../../../../server/http/private-response";
import { getBackupReadProvider, getStorageProvider } from "../../../../server/storage";

export const maxDuration = 300;

function secureEquals(left: string, right: string): boolean {
  const a = Buffer.from(left, "utf8");
  const b = Buffer.from(right, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function authorized(request: Request): "ok" | "unauthorized" | "unconfigured" {
  const secret = process.env.CLEANUP_SECRET;
  if (!secret) return "unconfigured";
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer (.+)$/.exec(header);
  if (!match || !secureEquals(match[1] ?? "", secret)) return "unauthorized";
  return "ok";
}

export async function POST(request: Request): Promise<Response> {
  const auth = authorized(request);
  if (auth === "unconfigured") {
    return NextResponse.json(
      { error: "cleanup_not_configured" },
      { status: 503, headers: { "cache-control": "private, no-store" } },
    );
  }
  if (auth === "unauthorized") {
    return NextResponse.json(
      { error: "unauthorized" },
      { status: 401, headers: { "cache-control": "private, no-store" } },
    );
  }
  // Production cleanup is a separate, explicit opt-in: possessing the bearer
  // secret must not silently enable destructive retention work.
  if (!cleanupEnabled()) {
    return NextResponse.json(
      { ok: false, error: "cleanup_disabled" },
      { status: 503, headers: { "cache-control": "private, no-store" } },
    );
  }

  let provider;
  let gateProvider;
  try {
    provider = getStorageProvider();
    gateProvider = getBackupReadProvider();
  } catch {
    return NextResponse.json(
      { ok: false, error: "backup_read_credentials_missing" },
      { status: 503, headers: { "cache-control": "private, no-store" } },
    );
  }
  let result;
  try {
    const { client } = await getDatabase();
    result = await runCleanupExpired({ client, provider, gateProvider });
  } catch {
    return privateJson({ ok: false, error: "internal_error" }, 500);
  }
  if (!result.ok) {
    const gateFailed = result.verifiedAt === null;
    return NextResponse.json(
      {
        ok: false,
        error: gateFailed ? "backup_gate_failed" : "cleanup_incomplete",
        ...(gateFailed ? { reason: result.gate.reason } : { errors: result.errors }),
      },
      { status: gateFailed ? 409 : 500, headers: { "cache-control": "private, no-store" } },
    );
  }
  return NextResponse.json(
    {
      ok: true,
      verifiedAt: result.verifiedAt,
      completedAt: result.completedAt,
      artifact: result.gate.artifactKey,
      deleted: result.deleted,
      batches: result.batches,
    },
    { status: 200, headers: { "cache-control": "private, no-store" } },
  );
}
