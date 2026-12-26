import { describe, expect, it } from "vitest";
import { createMemoryDatabase } from "../packages/db/src/client";
import { migrate } from "../packages/db/src/migrate";
import {
  assertBootstrapWriteAllowed,
  assertMigrateTargetAllowed,
  inspectBootstrapState,
  provisionFirstAdmin,
  resolveBootstrapTarget,
} from "../apps/web/scripts/db-bootstrap";
import { DEMO_ROW_IDS } from "../apps/web/scripts/seed-local";
import { verifyPassword } from "../apps/web/src/server/auth/password";

const LEADING_DEMO_ID = DEMO_ROW_IDS[0] as string;

describe("db-bootstrap launch gate", () => {
  it("reports a missing schema without writing", async () => {
    const handle = await createMemoryDatabase();
    try {
      const report = await inspectBootstrapState(handle.client);
      expect(report.schemaReady).toBe(false);
      expect(report.activeAdmins).toBe(0);
      expect(report.blockers).toContain("schema_missing");
      expect(report.ok).toBe(false);
    } finally {
      handle.client.close();
    }
  });

  it("blocks a migrated database until an active admin exists", async () => {
    const handle = await createMemoryDatabase();
    try {
      await migrate(handle.client);
      const report = await inspectBootstrapState(handle.client);
      expect(report.schemaReady).toBe(true);
      expect(report.pendingMigrations).toEqual([]);
      expect(report.activeAdmins).toBe(0);
      expect(report.demoRows).toBe(0);
      expect(report.blockers).toEqual(["no_active_admin"]);
    } finally {
      handle.client.close();
    }
  });

  it("creates exactly one admin and is idempotent", async () => {
    const handle = await createMemoryDatabase();
    try {
      await migrate(handle.client);
      const first = await provisionFirstAdmin(handle.client, {
        username: "  Founder ",
        password: "launch-password-2026",
      });
      expect(first).toEqual({ created: true, username: "founder" });

      const row = await handle.client.execute({
        sql: "SELECT id, password_hash, role, status, is_active FROM users WHERE username = 'founder'",
        args: [],
      });
      expect(row.rows).toHaveLength(1);
      expect(row.rows[0]?.["role"]).toBe("admin");
      expect(row.rows[0]?.["status"]).toBe("active");
      expect(row.rows[0]?.["is_active"]).toBe(1);
      await expect(
        verifyPassword(String(row.rows[0]?.["password_hash"]), "launch-password-2026"),
      ).resolves.toBe(true);

      const second = await provisionFirstAdmin(handle.client, {
        username: "second",
        password: "another-password-2026",
      });
      expect(second.created).toBe(false);
      const count = await handle.client.execute("SELECT COUNT(*) AS count FROM users");
      expect(Number(count.rows[0]?.["count"])).toBe(1);
    } finally {
      handle.client.close();
    }
  });

  it("rejects weak credentials and reports them as env errors", async () => {
    const handle = await createMemoryDatabase();
    try {
      await migrate(handle.client);
      await expect(
        provisionFirstAdmin(handle.client, { username: "a", password: "launch-password-2026" }),
      ).rejects.toThrow(/POWLSHAW_ADMIN_USERNAME/);
      await expect(
        provisionFirstAdmin(handle.client, { username: "founder", password: "short" }),
      ).rejects.toThrow(/POWLSHAW_ADMIN_PASSWORD/);
    } finally {
      handle.client.close();
    }
  });

  it("flags seed-local fixture rows as demo data", async () => {
    const handle = await createMemoryDatabase();
    try {
      await migrate(handle.client);
      await handle.client.execute({
        sql: `INSERT INTO authors (id, slug, display_name, bio_markdown, created_at)
              VALUES (?, 'demo-author', '演示作者', '', '2026-12-12T00:00:00.000Z')`,
        args: [LEADING_DEMO_ID],
      });
      const report = await inspectBootstrapState(handle.client);
      expect(report.demoRows).toBe(1);
      expect(report.demoRowsByTable).toEqual({ authors: 1 });
      expect(report.blockers).toContain("demo_rows");
    } finally {
      handle.client.close();
    }
  });

  it("needs an explicit confirmation before writing to a remote database", () => {
    expect(() => assertBootstrapWriteAllowed("file:E:/tmp/local.db", {})).not.toThrow();
    expect(() => assertBootstrapWriteAllowed("libsql://powlshaw.turso.io", {})).toThrow(
      /POWLSHAW_BOOTSTRAP_CONFIRM=1/,
    );
    expect(() =>
      assertBootstrapWriteAllowed("libsql://powlshaw.turso.io", {
        POWLSHAW_BOOTSTRAP_CONFIRM: "1",
      }),
    ).not.toThrow();
    expect(() =>
      assertMigrateTargetAllowed("file:E:/tmp/local.db", { NODE_ENV: "production" }),
    ).toThrow(/NODE_ENV=production/);
  });

  it("never borrows TURSO_AUTH_TOKEN for an explicit --url target", () => {
    expect(resolveBootstrapTarget("file:E:/tmp/replay.db", { TURSO_AUTH_TOKEN: "secret" })).toEqual(
      {
        url: "file:E:/tmp/replay.db",
      },
    );
    expect(
      resolveBootstrapTarget(undefined, {
        TURSO_DATABASE_URL: "libsql://powlshaw.turso.io",
        TURSO_AUTH_TOKEN: "secret",
      }),
    ).toEqual({ url: "libsql://powlshaw.turso.io", authToken: "secret" });
  });
});
