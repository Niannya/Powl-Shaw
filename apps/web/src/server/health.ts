import type { LibsqlClient } from "../../../../packages/db/src/client";
import { hasSegmenterSupport, segmentWords } from "../lib/server/search-segmenter";
import { getDatabase } from "./db";

export type HealthCheck = "ok" | "failed";

export interface HealthReport {
  status: "ok" | "degraded";
  checks: {
    database: HealthCheck;
    foreignKeys: HealthCheck;
    segmenter: HealthCheck;
  };
  checkedAt: string;
}

const SEGMENTER_PROBE = "破晓之前";

export async function checkHealth(client: LibsqlClient): Promise<HealthReport> {
  const checks: HealthReport["checks"] = {
    database: "failed",
    foreignKeys: "failed",
    segmenter: "failed",
  };

  try {
    const ping = await client.execute("SELECT 1 AS ok");
    checks.database = Number(ping.rows[0]?.["ok"]) === 1 ? "ok" : "failed";
  } catch {
    checks.database = "failed";
  }

  try {
    const pragma = await client.execute("PRAGMA foreign_keys");
    checks.foreignKeys = Number(pragma.rows[0]?.["foreign_keys"]) === 1 ? "ok" : "failed";
  } catch {
    checks.foreignKeys = "failed";
  }

  try {
    const tokens = hasSegmenterSupport() ? segmentWords(SEGMENTER_PROBE) : [];
    checks.segmenter = tokens.includes("破晓") && tokens.includes("之前") ? "ok" : "failed";
  } catch {
    checks.segmenter = "failed";
  }

  const status = Object.values(checks).every((value) => value === "ok") ? "ok" : "degraded";
  return { status, checks, checkedAt: new Date().toISOString() };
}

export async function checkHealthFromSingleton(): Promise<HealthReport> {
  const handle = await getDatabase();
  return checkHealth(handle.client);
}
