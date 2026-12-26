import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, migrate } from "../packages/db/src/index";

/**
 * HTTP-level regression for the first-byte 403 contract.
 *
 * The gate unit tests only assert the `ProxyDecision`. Next 16 drops
 * `ResponseInit.status` when a middleware response is a rewrite
 * (`resolve-routes.js`), so `NextResponse.rewrite('/_forbidden', { status: 403 })`
 * was served as `200` in the real runtime — the body was the forbidden page and
 * nothing leaked, but crawlers, clients and the V6 spec saw 200. This suite runs
 * the production server against a throwaway database and asserts the wire status,
 * the security headers and the absence of withheld content.
 *
 * Gated because it needs a finalized build: `R3B_HTTP_E2E=1 pnpm test`.
 */
const enabled = process.env.R3B_HTTP_E2E === "1";
const e2e = enabled ? describe : describe.skip;

const SEALED_SLUG = "sealedwork";
const DRAFT_SLUG = "draftwork";
const PUBLIC_SLUG = "pubwork";
const SEALED_TITLE = "SEALED-TITLE-CANARY";
const SEALED_BODY = "SEALED-BODY-CANARY";
const DRAFT_TITLE = "DRAFT-TITLE-CANARY";
const DRAFT_BODY = "DRAFT-BODY-CANARY";
const PUBLIC_BODY = "PUBLIC-BODY-CANARY";
const BOOK_SLUG = "bookclub";
const BOOK_CHAPTER_BODY = "CHAPTER-BODY-CANARY";
const READER_TOKEN = "r3b-reader-token";

const SECRET = "r3b-http-e2e-secret";

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (typeof address === "string" || address === null) {
        reject(new Error("Could not allocate a port"));
        return;
      }
      const { port } = address;
      server.close(() => resolve(port));
    });
  });
}

async function waitForServer(base: string): Promise<void> {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(base + "/api/health");
      if (response.status < 500) return;
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("next start did not become ready");
}

function killTree(child: ChildProcess): void {
  if (child.pid === undefined) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    return;
  }
  child.kill("SIGKILL");
}

e2e("forbidden routes answer a real HTTP 403", () => {
  let child: ChildProcess | undefined;
  let base = "";
  let dataDir = "";
  let handle: Awaited<ReturnType<typeof createDatabase>> | undefined;

  beforeAll(async () => {
    if (!existsSync(join(process.cwd(), "apps", "web", ".next", "BUILD_ID"))) {
      throw new Error("R3B_HTTP_E2E=1 requires a finalized build: run pnpm build first");
    }
    dataDir = await mkdtemp(join(tmpdir(), "powlshaw-r3b-e2e-"));
    const databasePath = join(dataDir, "local.db").replace(/\\/g, "/");
    handle = await createDatabase({ url: "file:" + databasePath });
    await migrate(handle.client);
    const now = new Date().toISOString();
    await handle.client.batch([
      {
        sql: "INSERT INTO users (id, username, password_hash, role, status, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        args: ["u-author", "author", "x", "member", "active", now],
      },
      {
        sql: "INSERT INTO authors (id, slug, display_name, claimed_by_user_id, created_at) VALUES (?, ?, ?, ?, ?)",
        args: ["a-one", "author-one", "One Author", "u-author", now],
      },
      {
        sql: "INSERT INTO works (id, slug, title, visibility, content_html, initial_published_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        args: [
          "w-sealed",
          SEALED_SLUG,
          SEALED_TITLE,
          "submitted_sealed",
          "<p>" + SEALED_BODY + "</p>",
          now,
          now,
        ],
      },
      {
        sql: "INSERT INTO works (id, slug, title, visibility, content_html, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        args: ["w-draft", DRAFT_SLUG, DRAFT_TITLE, "draft", "<p>" + DRAFT_BODY + "</p>", now],
      },
      {
        sql: "INSERT INTO works (id, slug, title, visibility, content_html, initial_published_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        args: [
          "w-pub",
          PUBLIC_SLUG,
          "Public Work",
          "published",
          "<p>" + PUBLIC_BODY + "</p>",
          now,
          now,
        ],
      },
      {
        sql: "INSERT INTO work_authors (id, work_id, author_id, sort_order, role) VALUES (?, ?, ?, ?, ?)",
        args: ["wa-1", "w-sealed", "a-one", 0, "owner"],
      },
      {
        sql: "INSERT INTO work_authors (id, work_id, author_id, sort_order, role) VALUES (?, ?, ?, ?, ?)",
        args: ["wa-2", "w-draft", "a-one", 0, "owner"],
      },
      {
        sql: "INSERT INTO work_authors (id, work_id, author_id, sort_order, role) VALUES (?, ?, ?, ?, ?)",
        args: ["wa-3", "w-pub", "a-one", 0, "owner"],
      },
      // Signed-in reader who is NOT enrolled in the co-reading book below.
      {
        sql: "INSERT INTO users (id, username, password_hash, role, status, is_active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        args: ["u-reader", "reader", "x", "member", "active", 1, now],
      },
      {
        sql: "INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)",
        args: [
          "s-reader",
          "u-reader",
          createHash("sha256").update(READER_TOKEN).digest("hex"),
          new Date(Date.now() + 3_600_000).toISOString(),
          now,
        ],
      },
      // Real, publicly listed co-reading book + chapter; no enrollment row exists.
      {
        sql: "INSERT INTO reading_books (id, slug, title, book_author, status, access_mode, copyright_basis, total_chapters, uploaded_by_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        args: [
          "b-club",
          BOOK_SLUG,
          "Book Club",
          "Club Author",
          "active",
          "enrolled_only",
          "public_domain",
          1,
          "u-author",
          now,
        ],
      },
      {
        sql: "INSERT INTO reading_chapters (id, book_id, chapter_index, title, sanitized_html, word_count) VALUES (?, ?, ?, ?, ?, ?)",
        args: ["ch-1", "b-club", 1, "Chapter One", "<p>" + BOOK_CHAPTER_BODY + "</p>", 3],
      },
    ]);
    await handle.client.close();
    handle = undefined;

    const port = await freePort();
    base = "http://127.0.0.1:" + port;
    child = spawn(
      process.execPath,
      ["node_modules/next/dist/bin/next", "start", "-p", String(port), "-H", "127.0.0.1"],
      {
        cwd: join(process.cwd(), "apps", "web"),
        env: {
          ...process.env,
          NODE_ENV: "production",
          NEXT_TELEMETRY_DISABLED: "1",
          TURSO_DATABASE_URL: "file:" + databasePath,
          POWLSHAW_LOCAL_DATA_DIR: dataDir,
          INTERNAL_REWRITE_SECRET: SECRET,
          REVALIDATE_SECRET: SECRET,
        },
        stdio: "ignore",
      },
    );
    await waitForServer(base);
  });

  afterAll(async () => {
    if (child) killTree(child);
    if (handle) await handle.client.close();
    if (!dataDir) return;
    // The killed server can hold the SQLite WAL for a moment on Windows; a
    // leftover temp directory must not fail the suite.
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try {
        await rm(dataDir, { recursive: true, force: true });
        return;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "EBUSY" && code !== "EPERM" && code !== "ENOTEMPTY") throw error;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
  });

  async function get(pathname: string, headers?: Record<string, string>): Promise<Response> {
    return fetch(base + pathname, {
      headers: { accept: "text/html,application/xhtml+xml", ...headers },
      redirect: "manual",
    });
  }

  it("sealed work: 403 wire status, no title/body leak", async () => {
    const response = await get("/works/" + SEALED_SLUG);
    const body = await response.text();
    expect(response.status).toBe(403);
    expect(body).not.toContain(SEALED_TITLE);
    expect(body).not.toContain(SEALED_BODY);
    expect(body).toContain("门不能从这一侧打开");
    expect(response.headers.get("x-ps-gate")).toBe("1");
    expect(response.headers.get("cache-control") ?? "").toContain("no-store");
    expect(response.headers.get("x-robots-tag") ?? "").toContain("noindex");
    expect(response.headers.get("content-security-policy") ?? "").toContain("default-src 'none'");
  });

  it("draft work: 403 wire status, no title/body leak", async () => {
    const response = await get("/works/" + DRAFT_SLUG);
    const body = await response.text();
    expect(response.status).toBe(403);
    expect(body).not.toContain(DRAFT_TITLE);
    expect(body).not.toContain(DRAFT_BODY);
  });

  it("reading gate: unknown book is a noindex soft-404; real book without enrollment 403", async () => {
    const unknown = await get("/reading/nope");
    const unknownBody = await unknown.text();
    // UI (9ec8b67) streams `notFound()` after the shell has flushed, so Next
    // serves the not-found UI as HTTP 200. Accept the semantic 404 as either a
    // real 404 or a soft 404, but a soft 404 must stay crawler-safe (noindex)
    // and must not contain any book content.
    expect([200, 404]).toContain(unknown.status);
    if (unknown.status === 200) {
      const robotsHeader = unknown.headers.get("x-robots-tag") ?? "";
      const robotsMeta =
        unknownBody.match(/<meta[^>]+name=["']robots["'][^>]*>/i)?.[0].toLowerCase() ?? "";
      expect(robotsHeader.toLowerCase().includes("noindex") || robotsMeta.includes("noindex")).toBe(
        true,
      );
    }
    expect(unknown.headers.get("cache-control") ?? "").toContain("no-store");
    expect(unknownBody).not.toContain(BOOK_CHAPTER_BODY);
    expect(unknownBody).not.toContain("Chapter One");

    const guest = await get("/reading/" + BOOK_SLUG + "/1");
    const guestBody = await guest.text();
    expect(guest.status).toBe(403);
    expect(guest.headers.get("x-ps-gate")).toBe("1");
    expect(guestBody).not.toContain(BOOK_CHAPTER_BODY);

    const reader = await get("/reading/" + BOOK_SLUG + "/1", {
      cookie: "ps_session=" + READER_TOKEN + "; ps_logged_in=1",
    });
    const readerBody = await reader.text();
    expect(reader.status).toBe(403);
    expect(reader.headers.get("x-ps-gate")).toBe("1");
    expect(reader.headers.get("cache-control") ?? "").toContain("no-store");
    expect(readerBody).not.toContain(BOOK_CHAPTER_BODY);
  });

  it("RSC navigation cannot downgrade the gate to a 307 rewrite", async () => {
    const response = await get("/works/" + SEALED_SLUG + "?_rsc=abc", { rsc: "1" });
    expect(response.status).toBe(403);
    expect(response.headers.get("x-middleware-rewrite")).toBeNull();
  });

  it("malformed percent-encoding answers 404 instead of 500 (r3c M10)", async () => {
    const media = await get("/api/media/works/%25/x.png");
    expect(media.status).toBe(404);
    expect(await media.text()).not.toContain("Internal Server Error");

    const drawer = await get("/api/private/media/drawer/%25/x.png");
    expect(drawer.status).toBe(404);

    const storage = await get("/api/internal/local-r2/staging/%25");
    expect(storage.status).toBe(404);
  });

  it("treats a malformed ps_session cookie as signed out (r3c M10)", async () => {
    const response = await get("/works/" + PUBLIC_SLUG, { cookie: "ps_session=%" });
    expect(response.status).toBe(200);
    expect((await response.text()).length).toBeGreaterThan(0);
  });

  it("keeps the public work reachable", async () => {
    const response = await get("/works/" + PUBLIC_SLUG);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("Public Work");
  });

  it("still hides the internal forbidden route from direct access", async () => {
    const response = await get("/_forbidden");
    expect(response.status).toBe(404);
  });
});
