/**
 * seed-local — idempotently seeds the local development database with the
 * minimum rows needed to boot the site (admin user, site settings, one work).
 * Run with: node packages/db/src/scripts/seed-local.ts
 */
import { randomBytes, scryptSync } from "node:crypto";
import { createClient } from "@libsql/client";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "../migrate.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "../../../..");
const MIGRATIONS_DIR = join(HERE, "..", "migrations");
const NOW = new Date().toISOString();

function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const key = scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$8$1$${salt.toString("base64")}$${key.toString("base64")}`;
}

function databaseUrl(): string {
  const dir = process.env["POWLSHAW_LOCAL_DATA_DIR"] ?? join(REPO_ROOT, ".local-data");
  mkdirSync(dir, { recursive: true });
  return `file:${join(dir, "local.db").replace(/\\/g, "/")}`;
}

async function main(): Promise<void> {
  if (process.env["NODE_ENV"] === "production") {
    throw new Error("refusing to run seed-local with NODE_ENV=production");
  }
  const url = process.env["POWLSHAW_DB_URL"] ?? databaseUrl();
  if (!url.startsWith("file:") && url !== ":memory:") {
    throw new Error(`refusing to seed non-local database URL: ${url}`);
  }
  const client = createClient({ url });
  try {
    if (!existsSync(join(MIGRATIONS_DIR, "0000_wandering_human_fly.sql"))) {
      throw new Error("migrations are missing; run drizzle-kit generate first");
    }
    // Single atomic entry point shared with migrate(), db:fk-check and tests.
    await migrate(client, MIGRATIONS_DIR);

    const password = process.env["POWLSHAW_SEED_PASSWORD"] ?? "powlshaw-local-dev";
    await client.execute({
      sql: `INSERT INTO users (id, username, password_hash, role, status, is_active, created_at)
            VALUES (?, ?, ?, 'admin', 'active', 1, ?)
            ON CONFLICT(id) DO UPDATE SET role = 'admin', status = 'active', is_active = 1`,
      args: ["seed-admin", "admin", hashPassword(password), NOW],
    });
    await client.execute({
      sql: `INSERT INTO authors (id, slug, display_name, bio_markdown, created_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET display_name = excluded.display_name`,
      args: ["seed-author", "seed-author", "种子作者", "本地开发用作者。", NOW],
    });
    await client.execute({
      sql: `INSERT INTO works (id, slug, title, subtitle_hook, content_html, visibility, allow_robots_index, initial_published_at, content_updated_at, created_at)
            VALUES (?, ?, ?, ?, ?, 'published', 0, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET title = excluded.title`,
      args: [
        "seed-work",
        "seed-work",
        "破晓：种子作品",
        "用于本地路由与检索冒烟。",
        "<p>破晓之前，长夜未尽。</p>",
        NOW,
        NOW,
        NOW,
      ],
    });
    const settings: Array<[string, string]> = [
      ["prologue.epigraph_pool", JSON.stringify(["长夜将尽，破晓未至。"])],
      ["home.featured_event_id", "null"],
      ["site.copy_overrides", "{}"],
      ["backup.last_verified_at", "null"],
      ["cache.pending_tags", "[]"],
    ];
    for (const [key, value] of settings) {
      await client.execute({
        sql: `INSERT INTO site_settings (key, value_json, updated_at) VALUES (?, ?, ?)
              ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
        args: [key, value, NOW],
      });
    }
    console.log(`seed-local — seeded ${url} (admin/password: ${password})`);
  } finally {
    client.close();
  }
}

await main();
