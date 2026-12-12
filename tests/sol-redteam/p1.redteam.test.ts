import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TABLE_NAMES } from "@powlshaw/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { proxy } from "../../apps/web/src/proxy";
import { materializeCasPool, writeDisasterBundle } from "../../apps/web/src/server/backup/bundle";
import { generateAgeIdentity } from "../../apps/web/src/server/backup/crypto";
import { resolveV6StaticRedirect } from "../../apps/web/src/server/proxy/v6-redirects";
import { buildMatchQuery, SENTENCE_SENTINEL } from "../../apps/web/src/lib/server/search-segmenter";
import {
  runLiteralSearch,
  type LiteralSearchActor,
} from "../../apps/web/src/lib/server/search-literal";
import { setStorageProvider } from "../../apps/web/src/server/storage";
import {
  claimUploadJob,
  completeUploadJob,
  renewUploadLease,
  UPLOAD_LEASE_SECONDS,
} from "../../apps/web/src/server/uploads/lease";
import { LocalStorageProvider } from "../../apps/web/src/server/storage/local-storage";
import { R2StorageProvider } from "../../apps/web/src/server/storage/r2-storage";
import { PRIVATE_MEDIA_CACHE_CONTROL } from "../../apps/web/src/server/storage/types";
import { processUploadJob } from "../../apps/web/src/server/uploads/pipeline";
import { createUploadJob } from "../../apps/web/src/server/uploads/jobs";
import type { StorageProvider } from "../../apps/web/src/server/storage/types";
import { getDatabase, type DatabaseHandle } from "../../packages/db/src/client";
import { createMemoryDatabase, migrate } from "../../packages/db/src/index";
import { POST as commitUpload } from "../../apps/web/src/app/api/desk/uploads/commit/route";
import { POST as presignUpload } from "../../apps/web/src/app/api/desk/uploads/presign/route";
import { POST as cleanupExpired } from "../../apps/web/src/app/api/internal/cleanup-expired/route";

vi.mock(import("../../packages/db/src/client"), async (original) => ({
  ...(await original()),
  getDatabase: vi.fn<() => Promise<DatabaseHandle>>(),
}));

const NOW = "2026-01-01T00:00:00.000Z";
const NOW_DATE = new Date(NOW);
const PDF = new Uint8Array(Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n", "latin1"));

const temporary: string[] = [];
let db: DatabaseHandle;

beforeEach(async () => {
  db = await createMemoryDatabase();
  await migrate(db.client);
  vi.mocked(getDatabase).mockResolvedValue(db);
});

afterEach(async () => {
  db.client.close();
  vi.resetAllMocks();
  setStorageProvider(undefined);
  vi.unstubAllEnvs();
  vi.useRealTimers();
  await Promise.all(temporary.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function tempDir(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  temporary.push(root);
  return root;
}

function jsonRequest(path: string, body: unknown, token?: string): Request {
  return new Request(new URL(path, "https://powlshaw.test"), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { cookie: "ps_session=" + token } : {}),
    },
    body: JSON.stringify(body),
  });
}

async function seedUser(id: string, role: "member" | "curator" | "admin" = "member") {
  await db.client.execute({
    sql: "INSERT INTO users (id, username, password_hash, role, status, created_at) VALUES (?, ?, 'x', ?, 'active', ?)",
    args: [id, id, role, NOW],
  });
}

async function seedSession(userId: string, token: string) {
  const { hashSessionToken } = await import("../../apps/web/src/server/auth/session");
  await db.client.execute({
    sql: "INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, '2099-01-01T00:00:00.000Z', ?)",
    args: [token, userId, hashSessionToken(token), NOW],
  });
}

async function seedUploadTargets() {
  await seedUser("u-author");
  await seedUser("u-other");
  await seedUser("u-admin", "admin");
  await db.client.execute({
    sql: "INSERT INTO authors (id, slug, display_name, claimed_by_user_id, created_at) VALUES ('a1','a-1','Author','u-author',?)",
    args: [NOW],
  });
  await db.client.execute({
    sql: "INSERT INTO works (id, slug, title, created_at) VALUES ('w1','w-1','Work',?)",
    args: [NOW],
  });
  await db.client.execute({
    sql: "INSERT INTO work_authors (id, work_id, author_id, role) VALUES ('wa1','w1','a1','owner')",
    args: [],
  });
}

describe("P1-RT1/RT2 V6 static redirect edges", () => {
  it("maps every V6 retired path and keeps the query string", () => {
    expect(resolveV6StaticRedirect("/archive", "?page=2")).toBe("/search?page=2");
    expect(resolveV6StaticRedirect("/archive/print", "")).toBe("/bindery/print");
    expect(resolveV6StaticRedirect("/events/e1/reviews", "")).toBe("/reviews/e1");
    expect(resolveV6StaticRedirect("/lore", "?u=1")).toBe("/lab?u=1");
    expect(resolveV6StaticRedirect("/lore/u1/entry", "")).toBe("/lab");
  });

  // The proxy uses only the standard request API and the parsed Next URL.
  function pageRequest(path: string): Parameters<typeof proxy>[0] {
    const nextUrl = new URL(path, "https://powlshaw.test");
    return Object.assign(new Request(nextUrl), { nextUrl }) as Parameters<typeof proxy>[0];
  }

  it("returns the exact permanent redirects before touching the database", async () => {
    for (const [from, to] of [
      ["/archive?page=2", "/search?page=2"],
      ["/archive/print", "/bindery/print"],
      ["/events/e1/reviews", "/reviews/e1"],
      ["/lore?u=1", "/lab?u=1"],
      ["/lore/u1/entry", "/lab"],
    ] as const) {
      const response = await proxy(pageRequest(from));
      expect(response.status, from).toBe(308);
      expect(response.headers.get("location"), from).toBe(`https://powlshaw.test${to}`);
    }
    expect(getDatabase).not.toHaveBeenCalled();
  });

  it("responds 404 for retired lab and lore media paths without database access", async () => {
    for (const path of ["/lab/lore", "/api/media/lore", "/api/media/lore/u1/pic.png"]) {
      const response = await proxy(pageRequest(path));
      expect(response.status, path).toBe(404);
      expect(response.headers.get("location"), path).toBeNull();
    }
    expect(getDatabase).not.toHaveBeenCalled();
  });

  it("returns 404 when the internal forbidden page is requested directly", async () => {
    expect((await proxy(pageRequest("/_forbidden"))).status).toBe(404);
    expect(getDatabase).not.toHaveBeenCalled();
  });

  it("never treats lookalike lore or lab subroutes as redirect candidates", () => {
    expect(resolveV6StaticRedirect("/lorex", "")).toBeNull();
    expect(resolveV6StaticRedirect("/lab/lore", "")).toBeNull();
    expect(resolveV6StaticRedirect("/lab", "")).toBeNull();
    expect(resolveV6StaticRedirect("/eventse1/reviews", "")).toBeNull();
    expect(resolveV6StaticRedirect("/events/e1/reviewsx", "")).toBeNull();
    expect(resolveV6StaticRedirect("/events//reviews", "")).toBeNull();
    expect(resolveV6StaticRedirect("/archive/print/2024", "")).toBeNull();
    expect(resolveV6StaticRedirect("/lore/../desk/admin", "")).toBe("/lab");
  });
});

describe("P1 V6 incremental migration", () => {
  it("rolls back a failed table rebuild without losing a V5 reply, then upgrades cleanly", async () => {
    const legacy = await createMemoryDatabase();
    const dir = await tempDir("powlshaw-sol-v6-upgrade-");
    try {
      const migrationUrl = (file: string) =>
        new URL("../../packages/db/src/migrations/" + file, import.meta.url);
      for (const file of [
        "0000_wandering_human_fly.sql",
        "0001_search_documents_fts.sql",
        "0002_preserve_fts_sentence_token.sql",
      ]) {
        await copyFile(migrationUrl(file), join(dir, file));
      }
      const { client } = legacy;
      await migrate(client, dir);
      await client.execute({
        sql: "INSERT INTO users (id, username, password_hash, created_at) VALUES ('u1','u1','fixture',?)",
        args: [NOW],
      });
      await client.execute({
        sql: "INSERT INTO salon_posts (id, user_id, display_name, prefix_tag, body_markdown, body_html, last_activity_at, created_at) VALUES ('p1','u1','Fixture','note','original','<p>original</p>',?,?)",
        args: [NOW, NOW],
      });
      await client.execute({
        sql: "INSERT INTO salon_replies (id, post_id, user_id, display_name, content_html, created_at) VALUES ('s1','p1','u1','Fixture','<p>retained</p>',?)",
        args: [NOW],
      });
      const filename = "0003_v6_delta.sql";
      const v6 = await readFile(migrationUrl(filename), "utf8");
      // A deterministic failing step in an isolated copy, after the rebuild.
      await writeFile(
        join(dir, filename),
        `${v6}
--> statement-breakpoint
SELECT * FROM missing_migration_fixture;`,
      );
      await expect(migrate(client, dir)).rejects.toThrow(/missing_migration_fixture/);
      expect(
        (
          await client.execute(
            "SELECT name FROM pragma_table_info('works') WHERE name = 'motif_tag'",
          )
        ).rows,
      ).toEqual([]);
      expect(
        (
          await client.execute(
            "SELECT filename FROM __powlshaw_migrations WHERE filename = '0003_v6_delta.sql'",
          )
        ).rows,
      ).toEqual([]);
      expect((await client.execute("PRAGMA foreign_keys")).rows).toMatchObject([
        { foreign_keys: 1 },
      ]);
      await writeFile(join(dir, filename), v6);
      await expect(migrate(client, dir)).resolves.toEqual([filename]);
      expect(
        (await client.execute("SELECT channel, body_html FROM salon_posts WHERE id = 'p1'")).rows,
      ).toMatchObject([{ channel: "threads", body_html: "<p>original</p>" }]);
      expect(
        (await client.execute("SELECT content_html FROM salon_replies WHERE id = 's1'")).rows,
      ).toMatchObject([{ content_html: "<p>retained</p>" }]);
      expect((await client.execute("PRAGMA foreign_key_check")).rows).toEqual([]);
      await expect(migrate(client, dir)).resolves.toEqual([]);
    } finally {
      legacy.client.close();
    }
  });
});

describe("P1-RT6 upload resource authorization matrix", () => {
  (
    [
      ["work_pdf", "w1", "u-author", true],
      ["work_pdf", "w1", "u-other", false],
      ["work_media", "w1", "u-other", false],
      ["reading_book", "rb1", "u-author", false],
      ["reading_book", "rb1", "u-other", false],
      ["reading_book", "rb1", "u-admin", true],
      ["reviews_xlsx", "e1", "u-author", false],
      ["reviews_xlsx", "e1", "u-judge", false],
      ["reviews_xlsx", "e1", "u-curator", true],
    ] as const
  ).map(([purpose, target, userId, allowed]) => {
    it(userId + " on " + purpose + " " + target + " => " + allowed, async () => {
      await seedUploadTargets();
      await seedUser("u-judge");
      await seedUser("u-curator", "curator");
      await db.client.execute({
        sql: "INSERT INTO reading_books (id, slug, title, book_author, copyright_basis, uploaded_by_id, created_at) VALUES ('rb1','rb-1','Book','Someone','public_domain','u-author',?)",
        args: [NOW],
      });
      await db.client.execute({
        sql: "INSERT INTO events (id, slug, title, category, created_at) VALUES ('e1','e-1','Event','powlshaw_main',?)",
        args: [NOW],
      });
      await db.client.execute({
        sql: "INSERT INTO event_judges (id, event_id, user_id, judge_persona_alias, created_at) VALUES ('j1','e1','u-judge','judge',?)",
        args: [NOW],
      });
      const token = "tok-" + userId;
      await seedSession(userId, token);
      const response = await presignUpload(
        jsonRequest(
          "/api/desk/uploads/presign",
          {
            purpose,
            targetEntityId: target,
            mimeType:
              purpose === "work_pdf"
                ? "application/pdf"
                : purpose === "reading_book"
                  ? "application/epub+zip"
                  : purpose === "reviews_xlsx"
                    ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                    : "image/png",
            byteLength: PDF.byteLength,
          },
          token,
        ),
      );
      if (allowed) {
        expect([200, 201]).toContain(response.status);
      } else {
        expect(response.status).toBe(403);
      }
    });
  });
});

describe("P1-RT7 commit re-checks authorization", () => {
  it("refuses commit once the uploader is no longer the claimed author", async () => {
    await seedUploadTargets();
    const token = "tok-author";
    await seedSession("u-author", token);
    const job = await createUploadJob(db.client, {
      uploaderUserId: "u-author",
      purpose: "work_pdf",
      targetEntityId: "w1",
      expectedMime: "application/pdf",
      declaredBytes: PDF.byteLength,
    });
    // Ownership is lost between presign and commit.
    await db.client.execute("UPDATE authors SET claimed_by_user_id = 'u-other' WHERE id = 'a1'");
    const response = await commitUpload(
      jsonRequest("/api/desk/uploads/commit", { jobId: job.jobId }, token),
    );
    expect(response.status).toBe(403);
    const row = await db.client.execute("SELECT status FROM upload_jobs WHERE id = ?", [job.jobId]);
    expect(row.rows[0]?.["status"]).not.toBe("committed");
  });
});

describe("P1-RT8 terminal leases release staging exactly once", () => {
  it("a committed job leaves no staging object behind", async () => {
    await seedUploadTargets();
    const root = await tempDir("powlshaw-sol-rt-staging-");
    const storage = new LocalStorageProvider(root, "test-secret");
    const job = await createUploadJob(db.client, {
      uploaderUserId: "u-author",
      purpose: "work_pdf",
      targetEntityId: "w1",
      expectedMime: "application/pdf",
      declaredBytes: PDF.byteLength,
    });
    await storage.putObject("staging", job.stagingKey, PDF, { contentType: "application/pdf" });
    await processUploadJob(job.jobId, { client: db.client, storage });
    const status = await db.client.execute("SELECT status FROM upload_jobs WHERE id = ?", [
      job.jobId,
    ]);
    const finalStatus = String(status.rows[0]?.["status"]);
    if (finalStatus === "committed") {
      expect(await storage.headObject("staging", job.stagingKey)).toBeNull();
    }
    expect(["committed", "failed"]).toContain(finalStatus);
  });

  it("a fenced-out worker never deletes the successor's staging object", async () => {
    await seedUploadTargets();
    const root = await tempDir("powlshaw-sol-rt-fence-");
    const storage = new LocalStorageProvider(root, "test-secret");
    const job = await createUploadJob(db.client, {
      uploaderUserId: "u-author",
      purpose: "work_pdf",
      targetEntityId: "w1",
      expectedMime: "application/pdf",
      declaredBytes: PDF.byteLength,
    });
    await storage.putObject("staging", job.stagingKey, PDF, { contentType: "application/pdf" });
    const racing = new Proxy(storage, {
      get(target, prop, receiver) {
        if (prop === "putObject") {
          return async (...args: Parameters<LocalStorageProvider["putObject"]>) => {
            const stored = await target.putObject(...args);
            if (args[0] === "media") {
              await db.client.execute({
                sql: "UPDATE upload_jobs SET attempt_count = attempt_count + 1 WHERE id = ?",
                args: [job.jobId],
              });
            }
            return stored;
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }) as StorageProvider;
    const outcome = await processUploadJob(job.jobId, { client: db.client, storage: racing });
    expect(outcome.status).toBe("fenced_out");
    expect(await storage.getObject("staging", job.stagingKey)).toEqual(PDF);
  });
});

describe("P1-RT9 uniq_reviews_submission_vote", () => {
  it("blocks a second pass vote, even under a different display alias, while deleted rows free the slot", async () => {
    await db.client.execute({
      sql: "INSERT INTO events (id, slug, title, category, created_at) VALUES ('e1','e-1','Event','powlshaw_main',?)",
      args: [NOW],
    });
    await db.client.execute({
      sql: "INSERT INTO event_tracks (id, event_id, slug, name) VALUES ('t1','e1','main','Main')",
      args: [],
    });
    await db.client.execute({
      sql: "INSERT INTO works (id, slug, title, created_at) VALUES ('w1','w-1','Work',?)",
      args: [NOW],
    });
    await db.client.execute({
      sql: "INSERT INTO event_submissions (id, event_id, track_id, work_id, initial_submitted_at) VALUES ('s1','e1','t1','w1',?)",
      args: [NOW],
    });
    await seedUser("u-voter");
    const insert = (id: string, alias: string, vote: string | null, deletedAt: string | null) =>
      db.client.execute({
        sql: "INSERT INTO reviews (id, event_id, track_id, submission_id, judge_display_name, reviewer_user_id, body_markdown, body_html, pass_vote, deleted_at, updated_at, created_at) VALUES (?, 'e1', 't1', 's1', ?, 'u-voter', 'md', '<p></p>', ?, ?, ?, ?)",
        args: [id, alias, vote, deletedAt, NOW, NOW],
      });
    await insert("r1", "alias-one", "pass", null);
    await expect(insert("r2", "alias-two", "pass", null)).rejects.toThrow(/UNIQUE/i);
    // A non-vote review from the same account for the same submission is allowed.
    await insert("r3", "alias-three", null, null);
    // Soft-deleting the first vote frees the slot.
    await db.client.execute("UPDATE reviews SET deleted_at = ? WHERE id = 'r1'", [NOW]);
    await insert("r4", "alias-four", "pass", null);
    const votes = await db.client.execute(
      "SELECT id FROM reviews WHERE submission_id = 's1' AND pass_vote IS NOT NULL AND deleted_at IS NULL",
    );
    expect(votes.rows.map((row) => row["id"])).toEqual(["r4"]);
  });
});

describe("P1-RT11 sovereign archive never leaks reviewer_user_id", () => {
  it("strips reviewer_user_id, voter_user_id, password_hash and claimed_by_user_id", async () => {
    const { writeSovereignArchive, sanitizeSovereignDump, dumpDatabase } =
      await import("../../apps/web/src/server/backup/bundle");
    await db.client.execute({
      sql: "INSERT INTO users (id, username, password_hash, role, status, created_at) VALUES ('u1','u1','SECRET-HASH','member','active',?)",
      args: [NOW],
    });
    await db.client.execute({
      sql: "INSERT INTO authors (id, slug, display_name, claimed_by_user_id, created_at) VALUES ('a1','a-1','Author','u1',?)",
      args: [NOW],
    });
    await db.client.execute({
      sql: "INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) VALUES ('s1','u1','TOKEN-HASH','2099-01-01T00:00:00.000Z',?)",
      args: [NOW],
    });
    await db.client.execute({
      sql: "INSERT INTO events (id, slug, title, category, created_at) VALUES ('e1','e-1','Event','powlshaw_main',?)",
      args: [NOW],
    });
    await db.client.execute({
      sql: "INSERT INTO event_tracks (id, event_id, slug, name) VALUES ('t1','e1','main','Main')",
      args: [],
    });
    await db.client.execute({
      sql: "INSERT INTO reviews (id, event_id, track_id, judge_display_name, reviewer_user_id, body_markdown, body_html, updated_at, created_at) VALUES ('r1','e1','t1','Free Alias','u1','md','<p></p>',?,?)",
      args: [NOW, NOW],
    });
    const dump = await dumpDatabase(db.client, NOW_DATE);
    const archive = sanitizeSovereignDump(dump, "20260101");
    const root = await tempDir("powlshaw-sol-sovereign-");
    const { path } = await writeSovereignArchive(archive, root);
    const bytes = await readFile(path, "utf8");
    expect(bytes).not.toContain("reviewer_user_id");
    expect(bytes).not.toContain("SECRET-HASH");
    expect(bytes).not.toContain("TOKEN-HASH");
    expect(bytes).not.toContain("claimed_by_user_id");
    expect(bytes).not.toContain("voter_user_id");
    // The cultural record itself survives: the free alias and body stay.
    expect(bytes).toContain("Free Alias");
  });
});

describe("P1-RT13 real ciphertext empty-target restore", () => {
  it("decrypts with a throwaway age identity into an empty DB and bucket, matching V6 tables and media", async () => {
    await db.client.execute({
      sql: "INSERT INTO users (id, username, password_hash, role, status, created_at) VALUES ('u1','u1','hash','member','active',?)",
      args: [NOW],
    });
    await db.client.execute({
      sql: "INSERT INTO events (id, slug, title, category, created_at) VALUES ('e1','e-1','Event','powlshaw_main',?)",
      args: [NOW],
    });
    await db.client.execute({
      sql: "INSERT INTO event_tracks (id, event_id, slug, name) VALUES ('t1','e1','main','Main')",
      args: [],
    });
    await db.client.execute({
      sql: "INSERT INTO works (id, slug, title, content_html, motif_tag, created_at) VALUES ('w1','w-1','Work','<p>verification body</p>','dawn',?)",
      args: [NOW],
    });
    await db.client.execute({
      sql: "INSERT INTO event_submissions (id, event_id, track_id, work_id, initial_submitted_at) VALUES ('s1','e1','t1','w1',?)",
      args: [NOW],
    });
    await db.client.execute({
      sql: "INSERT INTO reviews (id, event_id, track_id, submission_id, reviewer_user_id, body_markdown, body_html, pass_vote, updated_at, created_at) VALUES ('r1','e1','t1','s1','u1','md','<p></p>','pass',?,?)",
      args: [NOW, NOW],
    });
    await db.client.execute({
      sql: "INSERT INTO search_documents_fts(rowid, body_seg_tokens, body_bigram_tokens) VALUES (1, 'verification', 'verification')",
      args: [],
    });
    const root = await tempDir("powlshaw-sol-cipher-");
    const mediaDir = join(root, "media");
    await mkdir(join(mediaDir, "works/w1"), { recursive: true });
    const storageKey = "works/w1/pic.png";
    const cipherMedia = Buffer.from("synthetic media fixture for the V6 restore drill", "utf8");
    const mediaSha = createHash("sha256").update(cipherMedia).digest("hex");
    await writeFile(join(mediaDir, storageKey), cipherMedia);
    await db.client.execute({
      sql: "INSERT INTO media_assets (id, owner_type, owner_id, file_name, storage_key, mime_type, byte_size, sha256, status, created_at, updated_at) VALUES ('m1','work','w1','pic.png',?,'image/png',?,?,'active',?,?)",
      args: [storageKey, cipherMedia.byteLength, mediaSha, NOW, NOW],
    });
    const bundleDir = join(root, "bundle");
    const { manifest } = await writeDisasterBundle({
      client: db.client,
      bundleDir,
      mediaDir,
      now: NOW_DATE,
    });
    expect(await readFile(join(bundleDir, "database.json"), "utf8")).toContain("pass_vote");

    const { identity, recipient } = generateAgeIdentity();
    const casDir = join(root, "cas");
    expect((await materializeCasPool({ bundleDir, casDir, manifest, recipient })).objects).toBe(1);
    // Seal only database + manifest: media recovery must use the encrypted CAS.
    await rm(join(bundleDir, "media"), { recursive: true });
    const { writeEncryptedArtifact } = await import("../../apps/web/src/server/backup/archive");
    const artifactPath = join(root, "disaster.tar.zst.age");
    await writeEncryptedArtifact({ bundleDir, artifactPath, recipient });
    const sealed = await readFile(artifactPath);
    expect(sealed.includes(cipherMedia)).toBe(false);
    expect(sealed.subarray(0, 21).toString()).toBe("age-encryption.org/v1");

    const report = JSON.parse(
      execFileSync(
        process.execPath,
        [
          "--import",
          "./scripts/ts-run.mjs",
          "apps/web/scripts/restore-verify.ts",
          "--artifact",
          artifactPath,
          "--cas-dir",
          casDir,
          "--work-dir",
          join(root, "restore"),
          "--media-dir",
          join(root, "restored-media"),
        ],
        { encoding: "utf8", timeout: 30_000, env: { ...process.env, AGE_SECRET_KEY: identity } },
      ),
    ) as {
      ok: boolean;
      expectedTables: number;
      tables: Record<string, number>;
      fkViolations: number;
      ftsAvailable: boolean;
      mediaVerified: number;
      mediaFailed: string[];
      errors: string[];
      mediaDir: string;
      databaseUrl: string;
    };
    expect(report).toMatchObject({
      ok: true,
      expectedTables: 51,
      fkViolations: 0,
      ftsAvailable: true,
      mediaVerified: 1,
      mediaFailed: [],
      errors: [],
    });
    expect(report.tables).toEqual(
      Object.fromEntries(manifest.tables.map(({ name, rows }) => [name, rows])),
    );
    expect(Object.keys(report.tables).sort()).toEqual([...TABLE_NAMES].sort());
    const restoredBytes = await readFile(join(report.mediaDir, storageKey));
    expect(restoredBytes).toEqual(cipherMedia);
    expect(createHash("sha256").update(restoredBytes).digest("hex")).toBe(mediaSha);

    // Inspect in a child process so Windows releases the native database handles before cleanup.
    const probes = [
      "SELECT content_html, motif_tag FROM works WHERE id = 'w1'",
      "SELECT pass_vote FROM reviews WHERE id = 'r1'",
      "SELECT storage_key, sha256 FROM media_assets WHERE id = 'm1'",
      "SELECT rowid FROM search_documents_fts WHERE search_documents_fts MATCH 'verification'",
      "PRAGMA foreign_key_check",
      "SELECT name FROM pragma_index_list('reviews') WHERE name = 'uniq_reviews_submission_vote' AND [unique] = 1 AND partial = 1",
    ];
    const restored = JSON.parse(
      execFileSync(
        process.execPath,
        [
          "--import",
          "./scripts/ts-run.mjs",
          "--input-type=module",
          "-e",
          [
            'import { createDatabase } from "./packages/db/src/client.ts";',
            "const { client } = await createDatabase({ url: process.argv[1] });",
            "try {",
            "  const result = [];",
            "  for (const sql of JSON.parse(process.argv[2])) result.push((await client.execute(sql)).rows);",
            "  console.log(JSON.stringify(result));",
            "} finally { client.close(); }",
          ].join("\n"),
          report.databaseUrl,
          JSON.stringify(probes),
        ],
        { encoding: "utf8", timeout: 30_000 },
      ),
    ) as Record<string, unknown>[][];
    expect(restored).toEqual([
      [{ content_html: "<p>verification body</p>", motif_tag: "dawn" }],
      [{ pass_vote: "pass" }],
      [{ storage_key: storageKey, sha256: mediaSha }],
      [{ rowid: 1 }],
      [],
      [{ name: "uniq_reviews_submission_vote" }],
    ]);
  }, 45_000);
});

describe("P1-RT4 FTS cross-sentence sentinel", () => {
  it("never matches a phrase whose characters straddle a sentence boundary", async () => {
    await db.client.execute({
      sql: "INSERT INTO works (id, slug, title, created_at) VALUES ('w-fts','w-fts','夜行',?)",
      args: [NOW],
    });
    // "一。人" is two sentences, so the bigram "一人" must never be indexed.
    await db.client.execute({
      sql: "INSERT INTO search_documents_fts (rowid, title_seg_tokens, title_bigram_tokens, body_seg_tokens, body_bigram_tokens) VALUES (9001, '一 _s_ 人', '一 _s_ 人', '一半 _s_ 人海', '一半 _s_ 人海')",
      args: [],
    });
    const count = async (query: string): Promise<number> => {
      const result = await db.client.execute({
        sql: "SELECT count(*) AS n FROM search_documents_fts WHERE search_documents_fts MATCH ?",
        args: [query],
      });
      return Number(result.rows[0]?.["n"]);
    };
    expect(await count(buildMatchQuery("一人"))).toBe(0);
    expect(await count(buildMatchQuery("一半"))).toBe(1);
    expect(await count(buildMatchQuery("人海"))).toBe(1);
    // The sentinel itself stays an inert single token, never a wildcard.
    expect(await count(buildMatchQuery("%"))).toBe(0);
    expect(SENTENCE_SENTINEL).toBe("_s_");
  });
});

describe("P1-RT5 literal search escapes wildcards and keeps the shared ACL", () => {
  async function seedSearchRows(): Promise<void> {
    await db.client.execute({
      sql: "INSERT INTO users (id, username, password_hash, role, status, created_at) VALUES ('u-m','u-m','x','member','active',?)",
      args: [NOW],
    });
    const works: Array<[string, string, string, string, string | null]> = [
      ["w-draft", "w-draft", "百%分_号", "draft", null],
      ["w-public", "w-public", "百_份号", "published", NOW],
      ["w-plain", "w-plain", "百份号", "published", NOW],
      ["w-slash", "w-slash", "字面 \\ 分隔", "published", NOW],
      ["w-member", "w-member", "会员词", "members_only", NOW],
    ];
    for (const [id, slug, title, visibility, publishedAt] of works) {
      await db.client.execute({
        sql: "INSERT INTO works (id, slug, title, visibility, initial_published_at, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        args: [id, slug, title, visibility, publishedAt, NOW],
      });
    }
  }

  it("treats % and _ as literal characters instead of wildcards", async () => {
    await seedSearchRows();
    const guest = await runLiteralSearch(db.client, "%_%", null);
    expect(guest.applied).toBe(true);
    expect(guest.results.map((result) => result.id)).toEqual([]);
    const underscore = await runLiteralSearch(db.client, "_", null);
    expect(underscore.results.map((result) => result.id).sort()).toEqual(["w-public"]);
    const percent = await runLiteralSearch(db.client, "%", null);
    expect(percent.results.map((result) => result.id)).toEqual([]);
    const backslash = await runLiteralSearch(db.client, "\\", null);
    expect(backslash.results.map((result) => result.id)).toEqual(["w-slash"]);
  });

  it("applies guest and member visibility rules to the same literal query", async () => {
    await seedSearchRows();
    const guest = await runLiteralSearch(db.client, "会", null);
    expect(guest.results.map((result) => result.id)).toEqual([]);
    const actor: LiteralSearchActor = { id: "u-m", role: "member" };
    const member = await runLiteralSearch(db.client, "会", actor);
    expect(member.results.map((result) => result.id)).toEqual(["w-member"]);
  });

  it("does not fall back to LIKE for genuine multi-character queries", async () => {
    const outcome = await runLiteralSearch(db.client, "半人马", null);
    expect(outcome.applied).toBe(false);
  });
});

describe("P1-RT6 upload purpose, size and MIME ceilings", () => {
  it("refuses out-of-policy MIME types and oversized declarations before presigning", async () => {
    await seedUploadTargets();
    await seedSession("u-author", "tok-author-limit");
    const attempt = async (mimeType: string, byteLength: number) => {
      const response = await presignUpload(
        jsonRequest(
          "/api/desk/uploads/presign",
          { purpose: "work_pdf", targetEntityId: "w1", mimeType, byteLength },
          "tok-author-limit",
        ),
      );
      return response.status;
    };
    expect(await attempt("image/png", 1024)).toBe(400);
    expect(await attempt("application/octet-stream", 1024)).toBe(400);
    expect(await attempt("application/pdf", 20 * 1024 * 1024 + 1)).toBe(400);
    expect(await attempt("application/pdf", 0)).toBe(400);
    expect(await attempt("application/pdf", 1024)).toBe(201);
  });
});

describe("P1-RT8 lease fencing is bound to the attempt token", () => {
  it("a second worker cannot claim an active lease and the first keeps the fence", async () => {
    await seedUploadTargets();
    const storage = new LocalStorageProvider(await tempDir("powlshaw-sol-rt-lease-"), "s");
    const job = await createUploadJob(db.client, {
      uploaderUserId: "u-author",
      purpose: "work_pdf",
      targetEntityId: "w1",
      expectedMime: "application/pdf",
      declaredBytes: PDF.byteLength,
    });
    const first = await claimUploadJob(db.client, job.jobId, NOW_DATE);
    expect(first).toEqual({ claimed: true, attemptCount: 1 });
    const second = await claimUploadJob(db.client, job.jobId, new Date(NOW_DATE.getTime() + 1000));
    expect(second).toEqual({ claimed: false, reason: "lease_active" });
    const stillMine = await renewUploadLease(db.client, job.jobId, 1, NOW_DATE);
    expect(stillMine).toBe(true);
    const staleFence = await completeUploadJob(db.client, job.jobId, 2, "{}", NOW_DATE);
    expect(staleFence).toBe(false);
    expect(await storage.headObject("staging", job.stagingKey)).toBeNull();
    expect(UPLOAD_LEASE_SECONDS).toBe(330);
  });

  it("closes the lease exactly 330 seconds after the claim and caps retries at 3", async () => {
    await seedUploadTargets();
    const job = await createUploadJob(db.client, {
      uploaderUserId: "u-author",
      purpose: "work_pdf",
      targetEntityId: "w1",
      expectedMime: "application/pdf",
      declaredBytes: PDF.byteLength,
    });
    const t0 = NOW_DATE.getTime();
    expect(await claimUploadJob(db.client, job.jobId, new Date(t0))).toEqual({
      claimed: true,
      attemptCount: 1,
    });
    const justBefore = await claimUploadJob(db.client, job.jobId, new Date(t0 + 329_000));
    expect(justBefore).toEqual({ claimed: false, reason: "lease_active" });
    expect(await claimUploadJob(db.client, job.jobId, new Date(t0 + 330_000))).toEqual({
      claimed: true,
      attemptCount: 2,
    });
    expect(await claimUploadJob(db.client, job.jobId, new Date(t0 + 660_000))).toEqual({
      claimed: true,
      attemptCount: 3,
    });
    expect(await claimUploadJob(db.client, job.jobId, new Date(t0 + 990_000))).toEqual({
      claimed: false,
      reason: "attempts_exhausted",
    });
    const row = await db.client.execute("SELECT status FROM upload_jobs WHERE id = ?", [job.jobId]);
    expect(row.rows[0]?.["status"]).toBe("failed");
  });
});

describe("P1-RT12 cleanup refuses to run without a verified daily backup", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW_DATE);
  });
  async function seedExpiredRows(): Promise<void> {
    await seedUser("u-old");
    await db.client.execute({
      sql: "INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) VALUES ('s-old','u-old','hash-old','2020-01-01T00:00:00.000Z',?)",
      args: [NOW],
    });
  }

  function cleanupRequest(): Request {
    return new Request("https://powlshaw.test/api/internal/cleanup-expired", {
      method: "POST",
      headers: { authorization: "Bearer cleanup-secret" },
    });
  }

  it("returns 409 with a reason and deletes nothing when no manifest exists", async () => {
    await seedExpiredRows();
    const store = await tempDir("powlshaw-sol-rt-cleanup-missing-");
    setStorageProvider(new LocalStorageProvider(store, "s"));
    vi.stubEnv("CLEANUP_SECRET", "cleanup-secret");
    const response = await cleanupExpired(cleanupRequest());
    expect(response.status).toBe(409);
    const body = (await response.json()) as { ok: boolean; error: string; reason: string };
    expect(body.ok).toBe(false);
    expect(body.error).toBe("backup_gate_failed");
    expect(body.reason).toBe("manifest_missing");
    expect(response.headers.get("cache-control")).toContain("no-store");
    const sessions = await db.client.execute("SELECT count(*) AS n FROM sessions");
    expect(Number(sessions.rows[0]?.["n"])).toBe(1);
  });

  it("returns 409 manifest_invalid_json for a corrupt manifest and keeps the rows", async () => {
    await seedExpiredRows();
    const store = await tempDir("powlshaw-sol-rt-cleanup-corrupt-");
    setStorageProvider(new LocalStorageProvider(store, "s"));
    vi.stubEnv("CLEANUP_SECRET", "cleanup-secret");
    await new LocalStorageProvider(store, "s").putObject(
      "backups",
      "manifest-20260101.json",
      new Uint8Array(Buffer.from("{ truncated", "utf8")),
      { contentType: "application/json" },
    );
    const response = await cleanupExpired(cleanupRequest());
    expect(response.status).toBe(409);
    const body = (await response.json()) as { reason: string };
    expect(body.reason).toBe("manifest_invalid_json");
    const sessions = await db.client.execute("SELECT count(*) AS n FROM sessions");
    expect(Number(sessions.rows[0]?.["n"])).toBe(1);
  });

  it("runs only after the artifact checksum verifies, and 401s without the secret", async () => {
    await seedExpiredRows();
    const store = await tempDir("powlshaw-sol-rt-cleanup-ok-");
    const provider = new LocalStorageProvider(store, "s");
    setStorageProvider(provider);
    vi.stubEnv("CLEANUP_SECRET", "cleanup-secret");
    const unauthorized = await cleanupExpired(
      new Request("https://powlshaw.test/api/internal/cleanup-expired", { method: "POST" }),
    );
    expect(unauthorized.status).toBe(401);
    const tableNames = TABLE_NAMES;
    const artifact = new Uint8Array(Buffer.from("ciphertext-placeholder", "utf8"));
    const manifest = {
      format: "powlshaw-disaster-manifest",
      formatVersion: 1,
      dateKey: "20260101",
      createdAt: NOW,
      databaseSha256: "0".repeat(64),
      databaseBytes: 1,
      tables: tableNames.map((name) => ({ name, rows: 0 })),
      media: [],
      artifact: {
        name: "disaster-20260101.tar.zst.age",
        bytes: artifact.byteLength,
        sha256: createHash("sha256").update(artifact).digest("hex"),
        codec: "zstd",
        encrypted: true,
      },
    };
    await provider.putObject("backups", "disaster-20260101.tar.zst.age", artifact, {
      contentType: "application/octet-stream",
    });
    await provider.putObject(
      "backups",
      "manifest-20260101.json",
      new Uint8Array(Buffer.from(JSON.stringify(manifest), "utf8")),
      { contentType: "application/json" },
    );
    await provider.putObject(
      "backups",
      manifest.artifact.name,
      new Uint8Array(artifact.byteLength),
      {
        contentType: "application/octet-stream",
      },
    );
    const mismatched = await cleanupExpired(cleanupRequest());
    expect(mismatched.status).toBe(409);
    expect(await mismatched.json()).toMatchObject({ reason: "artifact_checksum_mismatch" });
    expect((await db.client.execute("SELECT id FROM sessions")).rows).toHaveLength(1);
    await provider.putObject("backups", manifest.artifact.name, artifact, {
      contentType: "application/octet-stream",
    });
    const ok = await cleanupExpired(cleanupRequest());
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { ok: boolean; deleted: Record<string, number> };
    expect(body.ok).toBe(true);
    expect(body.deleted["sessions"]).toBe(1);
  });
});

describe("P1-RT16 private media byte responses always declare private cache policy", () => {
  const r2 = {
    endpoint: "https://r2.example.test",
    accessKeyId: "AKIAEXAMPLEKEY",
    secretAccessKey: "example-secret-key",
    buckets: { staging: "staging", media: "media", backups: "backups" },
  };

  it("signs private, no-store into R2 media GETs even when a caller asks for a public policy", async () => {
    const provider = new R2StorageProvider(r2);
    const plain = new URL(
      await provider.signGetUrl("media", "works/w1/pic.png", 60, {
        responseCacheControl: "public, max-age=31536000",
      }),
    );
    expect(plain.searchParams.get("response-cache-control")).toBe(PRIVATE_MEDIA_CACHE_CONTROL);
    const ranged = new URL(
      await provider.signGetUrl("media", "works/w1/pic.png", 60, {
        range: "bytes=0-8",
        responseCacheControl: "public, max-age=31536000",
      }),
    );
    expect(ranged.searchParams.get("response-cache-control")).toBe(PRIVATE_MEDIA_CACHE_CONTROL);
  });
});
