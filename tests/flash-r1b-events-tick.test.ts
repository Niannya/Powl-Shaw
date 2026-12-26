import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GET, maxDuration } from "../apps/web/src/app/api/internal/cron/events-tick/route";

const originalSecret = process.env["CRON_SECRET"];

afterEach(() => {
  if (originalSecret === undefined) delete process.env["CRON_SECRET"];
  else process.env["CRON_SECRET"] = originalSecret;
});

describe("events-tick workflow contract (M12)", () => {
  it("is a complete, dispatchable GitHub Actions schedule for the GET route", async () => {
    const workflow = await readFile(
      join(process.cwd(), ".github/workflows/events-tick.yml"),
      "utf8",
    );

    expect(workflow).toContain('cron: "*/10 * * * *"');
    expect(workflow).toContain("workflow_dispatch:");
    expect(workflow).toContain("contents: read");
    expect(workflow).toContain("group: events-tick");
    expect(workflow).toContain("timeout-minutes: 5");
    expect(workflow).toContain("EVENTS_TICK_URL: ${{ secrets.EVENTS_TICK_URL }}");
    expect(workflow).toContain("CRON_SECRET: ${{ secrets.CRON_SECRET }}");
    expect(workflow).toContain("--request GET");
    expect(workflow).not.toContain("--request POST");
    expect(workflow).toContain('"${EVENTS_TICK_URL%/}/api/internal/cron/events-tick"');
    expect(workflow).toContain('--header "Authorization: Bearer ${CRON_SECRET}"');
    // A workflow that hides the response gives operators nothing to diagnose.
    expect(workflow).toContain("printf '%s\\n' \"${response}\"");
  });
});

describe("events-tick route auth contract", () => {
  it("pins the long-running tick duration", () => {
    expect(maxDuration).toBe(300);
  });

  it("returns 503 without a configured secret instead of calling the database", async () => {
    delete process.env["CRON_SECRET"];
    const response = await GET(new Request("https://powlshaw.test/api/internal/cron/events-tick"));
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({
      ok: false,
      error: "cron_not_configured",
    });
  });

  it("rejects a wrong bearer before touching the database", async () => {
    process.env["CRON_SECRET"] = "expected-secret";
    const response = await GET(
      new Request("https://powlshaw.test/api/internal/cron/events-tick", {
        headers: { authorization: "Bearer wrong-secret" },
      }),
    );
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({ ok: false, error: "unauthorized" });
  });
});
