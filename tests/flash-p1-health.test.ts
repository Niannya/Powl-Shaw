import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { checkHealth } from "../apps/web/src/server/health";
import { healthResponse } from "../apps/web/src/app/api/health/route";
import {
  closeDatabase,
  createLibsqlClient,
  createMemoryDatabase,
  getDatabase,
} from "../packages/db/src/client";

describe("GET /api/health — report", () => {
  it("reports ok when the database, foreign_keys and segmenter all work", async () => {
    const handle = await createMemoryDatabase();
    try {
      const report = await checkHealth(handle.client);
      expect(report.status).toBe("ok");
      expect(report.checks).toEqual({ database: "ok", foreignKeys: "ok", segmenter: "ok" });
      expect(Number.isNaN(Date.parse(report.checkedAt))).toBe(false);
    } finally {
      handle.client.close();
    }
  });

  it("reports degraded when the database is unreachable", async () => {
    const client = createLibsqlClient({ url: ":memory:" });
    client.close();
    const report = await checkHealth(client);
    expect(report.status).toBe("degraded");
    expect(report.checks.database).toBe("failed");
  });

  it("reports degraded when PRAGMA foreign_keys is not enabled", async () => {
    const client = createLibsqlClient({ url: ":memory:" });
    try {
      await client.execute("PRAGMA foreign_keys = OFF");
      const report = await checkHealth(client);
      expect(report.status).toBe("degraded");
      expect(report.checks.foreignKeys).toBe("failed");
    } finally {
      client.close();
    }
  });
});

describe("GET /api/health — response mapping", () => {
  it("maps an ok report to HTTP 200", async () => {
    const handle = await createMemoryDatabase();
    try {
      const response = healthResponse(await checkHealth(handle.client));
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({ status: "ok" });
    } finally {
      handle.client.close();
    }
  });

  it("maps a degraded report to HTTP 503", () => {
    const response = healthResponse({
      status: "degraded",
      checks: { database: "ok", foreignKeys: "failed", segmenter: "ok" },
      checkedAt: new Date().toISOString(),
    });
    expect(response.status).toBe(503);
  });

  it("serves the singleton database through GET", async () => {
    const previous = process.env["POWLSHAW_DB_URL"];
    process.env["POWLSHAW_DB_URL"] =
      `file:${join(tmpdir(), `powlshaw-health-${randomUUID()}.db`).replace(/\\/g, "/")}`;
    try {
      const { GET } = await import("../apps/web/src/app/api/health/route");
      const response = await GET();
      expect(response.status).toBe(200);
      const body = (await response.json()) as { status: string };
      expect(body.status).toBe("ok");
    } finally {
      const handle = await getDatabase();
      await closeDatabase(handle);
      if (previous === undefined) delete process.env["POWLSHAW_DB_URL"];
      else process.env["POWLSHAW_DB_URL"] = previous;
    }
  });
});
