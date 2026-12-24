import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  casFileName,
  casObjectKey,
  materializeCasPool,
  resolveRestoreMediaTarget,
  restoreDisasterBundle,
  verifyDailyBackup,
  writeDisasterBundle,
} from "../apps/web/src/server/backup/bundle";
import { generateAgeIdentity } from "../apps/web/src/server/backup/crypto";
import { runCleanupExpired } from "../apps/web/src/server/backup/cleanup";
import { LocalStorageProvider } from "../apps/web/src/server/storage/local-storage";
import type { BucketName } from "../apps/web/src/server/storage/types";
import { createDatabase } from "../packages/db/src/client";
import { migrate } from "../packages/db/src/migrate";

const NOW = new Date("2026-12-03T00:00:00.000Z");
const AGE_MAGIC = Buffer.from("age-encryption.org/v1\n", "utf8");
const DATE_KEY = "20261203";
const OLD = "2024-01-01T00:00:00.000Z";
const RECENT = "2026-12-02T00:00:00.000Z";

class FailingStagingProvider extends LocalStorageProvider {
  failStaging = true;

  override async deleteObject(bucket: BucketName, key: string): Promise<void> {
    if (this.failStaging && bucket === "staging") throw new Error("r2 unavailable");
    await super.deleteObject(bucket, key);
  }
}

async function makeDir(prefix: string): Promise<string> {
  return mkdtemp(join(tmpdir(), prefix));
}

type AsyncClient = Awaited<ReturnType<typeof createDatabase>>["client"];

async function openDb(name: string): Promise<{ client: AsyncClient; path: string }> {
  const dir = await makeDir("powlshaw-backup-db-");
  const path = join(dir, name);
  const handle = await createDatabase({ url: "file:" + path.replaceAll("\\", "/") });
  await migrate(handle.client);
  return { client: handle.client, path };
}

async function seedCore(client: AsyncClient): Promise<void> {
  await client.execute({
    sql: "INSERT INTO users (id, username, password_hash, role, status, created_at) VALUES (?, ?, 'hash', 'member', 'active', ?)",
    args: ["u1", "u1", NOW.toISOString()],
  });
  await client.execute({
    sql: "INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) VALUES ('s-old', 'u1', ?, ?, ?)",
    args: ["hash-old", OLD, OLD],
  });
  await client.execute({
    sql: "INSERT INTO invite_codes (id, code, created_by_id, batch_label, max_uses, used_count, expires_at, created_at) VALUES ('i-old', 'INV-OLD', 'u1', 'batch', 1, 1, ?, ?)",
    args: [OLD, OLD],
  });
  await client.execute({
    sql: "UPDATE users SET reset_token_hash = 'reset', reset_expires_at = ? WHERE id = 'u1'",
    args: [OLD],
  });
  await client.execute({
    sql: "INSERT INTO auth_rate_limits (scope_key, failure_count, window_started_at, updated_at) VALUES ('ip:1', 3, ?, ?)",
    args: [OLD, OLD],
  });
  await client.execute({
    sql: "INSERT INTO action_rate_limits (scope_key, action_type, hit_count, window_started_at, expires_at, updated_at) VALUES ('a:1', 'work_save', 2, ?, ?, ?)",
    args: [OLD, OLD, OLD],
  });
  await client.execute({
    sql: "INSERT INTO notifications (id, recipient_user_id, type, actor_display, target_type, target_id, target_url, read_at, created_at) VALUES ('n-old-read', 'u1', 'work_reviewed', 'x', 'work', 'w1', '/works/x', ?, ?)",
    args: [OLD, OLD],
  });
  await client.execute({
    sql: "INSERT INTO notifications (id, recipient_user_id, type, actor_display, target_type, target_id, target_url, read_at, created_at) VALUES ('n-old-unread', 'u1', 'work_reviewed', 'x', 'work', 'w1', '/works/x', NULL, ?)",
    args: [OLD],
  });
  await client.execute({
    sql: "INSERT INTO notifications (id, recipient_user_id, type, actor_display, target_type, target_id, target_url, read_at, created_at) VALUES ('n-fresh', 'u1', 'work_reviewed', 'x', 'work', 'w1', '/works/x', NULL, ?)",
    args: [RECENT],
  });
  await client.execute({
    sql: "INSERT INTO media_assets (id, owner_type, owner_id, file_name, storage_key, mime_type, byte_size, sha256, status, created_at, updated_at) VALUES ('m-old', 'work', 'w1', 'old.png', 'works/w1/old.png', 'image/png', 3, 'sha', 'staged', ?, ?)",
    args: [OLD, OLD],
  });
  await client.execute({
    sql: "INSERT INTO media_assets (id, owner_type, owner_id, file_name, storage_key, mime_type, byte_size, sha256, status, created_at, updated_at) VALUES ('m-fresh', 'work', 'w1', 'fresh.png', 'works/w1/fresh.png', 'image/png', 3, 'sha', 'staged', ?, ?)",
    args: [RECENT, RECENT],
  });
}

async function makeMedia(mediaDir: string): Promise<void> {
  await mkdir(join(mediaDir, "works/w1"), { recursive: true });
  await writeFile(join(mediaDir, "works/w1/pic.png"), Buffer.from([1, 2, 3, 4]));
}

async function publishBackup(
  provider: LocalStorageProvider,
  bundleDir: string,
  artifactName = `disaster-${DATE_KEY}.tar.zst.age`,
): Promise<void> {
  const artifact = Buffer.concat([AGE_MAGIC, Buffer.from("backup-artifact-bytes")]);
  await writeFile(join(bundleDir, artifactName), artifact);
  const casDir = join(bundleDir, "cas-pool");
  // Sealing first patches manifest.json with the ciphertext digests; the
  // published manifest must be the exact patched bytes.
  await materializeCasPool({
    bundleDir,
    casDir,
    manifest: JSON.parse(await readFile(join(bundleDir, "manifest.json"), "utf8")),
    recipient: generateAgeIdentity().recipient,
  });
  const { createHash } = await import("node:crypto");
  const manifest = JSON.parse(await readFile(join(bundleDir, "manifest.json"), "utf8"));
  manifest.artifact = {
    name: artifactName,
    sha256: createHash("sha256").update(artifact).digest("hex"),
    bytes: artifact.byteLength,
    codec: "zstd",
    encrypted: true,
  };
  await writeFile(join(bundleDir, "manifest.json"), JSON.stringify(manifest));
  await provider.putObject(
    "backups",
    `manifest-${DATE_KEY}.json`,
    new Uint8Array(Buffer.from(JSON.stringify(manifest))),
    { contentType: "application/json" },
  );
  await provider.putObject("backups", artifactName, new Uint8Array(artifact), {
    contentType: "application/octet-stream",
  });
  // The cleanup gate must see every CAS ciphertext the manifest references.
  for (const name of await readdir(casDir)) {
    if (!name.endsWith(".age")) continue;
    await provider.putObject(
      "backups",
      `cas/${name}`,
      new Uint8Array(await readFile(join(casDir, name))),
      { contentType: "application/octet-stream" },
    );
  }
}

describe("disaster bundle roundtrip", () => {
  it("dumps all 63 tables and restores a database plus media with zero FK violations", async () => {
    const source = await openDb("source.db");
    await seedCore(source.client);
    const bundleDir = await makeDir("powlshaw-bundle-");
    const mediaDir = await makeDir("powlshaw-media-");
    const restoreMedia = await makeDir("powlshaw-restore-media-");
    await makeMedia(mediaDir);

    const written = await writeDisasterBundle({
      client: source.client,
      bundleDir,
      mediaDir,
      now: NOW,
    });
    expect(written.manifest.tables).toHaveLength(63);
    expect(written.manifest.media).toHaveLength(1);
    expect(written.manifest.media[0]?.casKey).toBe(
      casObjectKey(written.manifest.media[0]?.sha256 ?? "", "powlshaw-local-backup-cas-key"),
    );
    source.client.close();

    const restore = await openDb("restored.db");
    const report = await restoreDisasterBundle({
      bundleDir,
      databaseUrl: "file:" + restore.path.replaceAll("\\", "/"),
      mediaDir: restoreMedia,
    });
    restore.client.close();
    expect(report.errors).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.fkViolations).toBe(0);
    expect(report.ftsAvailable).toBe(true);
    expect(report.expectedTables).toBe(63);
    expect(report.tables["users"]).toBe(1);
    expect(report.tables["sessions"]).toBe(1);
    expect(report.tables["notifications"]).toBe(3);
    expect(report.mediaVerified).toBe(1);
    expect(new Uint8Array(await readFile(join(restoreMedia, "works/w1/pic.png")))).toEqual(
      new Uint8Array([1, 2, 3, 4]),
    );
  });

  it("fails restore verification when a bundled media file is tampered with", async () => {
    const source = await openDb("source.db");
    const bundleDir = await makeDir("powlshaw-bundle-");
    const mediaDir = await makeDir("powlshaw-media-");
    const restoreMedia = await makeDir("powlshaw-restore-media-");
    await makeMedia(mediaDir);
    await writeDisasterBundle({ client: source.client, bundleDir, mediaDir, now: NOW });
    source.client.close();
    await writeFile(join(bundleDir, "media/works/w1/pic.png"), Buffer.from("tampered"));

    const restore = await openDb("restored.db");
    const report = await restoreDisasterBundle({
      bundleDir,
      databaseUrl: "file:" + restore.path.replaceAll("\\", "/"),
      mediaDir: restoreMedia,
    });
    restore.client.close();
    expect(report.ok).toBe(false);
    expect(report.mediaFailed).toHaveLength(1);
  });

  it("restores media from the encrypted CAS pool after plaintext media is deleted", async () => {
    const source = await openDb("source.db");
    await seedCore(source.client);
    const bundleDir = await makeDir("powlshaw-bundle-");
    const mediaDir = await makeDir("powlshaw-media-");
    const casDir = await makeDir("powlshaw-cas-");
    const restoreMedia = await makeDir("powlshaw-cas-restore-media-");
    await makeMedia(mediaDir);
    const written = await writeDisasterBundle({
      client: source.client,
      bundleDir,
      mediaDir,
      now: NOW,
    });
    source.client.close();

    const { identity, recipient } = generateAgeIdentity();
    const pool = await materializeCasPool({
      bundleDir,
      casDir,
      manifest: written.manifest,
      recipient,
    });
    expect(pool.objects).toBe(1);
    await rm(join(bundleDir, "media"), { recursive: true, force: true });

    const restore = await openDb("restored.db");
    const report = await restoreDisasterBundle({
      bundleDir,
      casDir,
      identity,
      databaseUrl: "file:" + restore.path.replaceAll("\\", "/"),
      mediaDir: restoreMedia,
    });
    restore.client.close();
    expect(report.ok).toBe(true);
    expect(report.mediaVerified).toBe(1);
    expect(new Uint8Array(await readFile(join(restoreMedia, "works/w1/pic.png")))).toEqual(
      new Uint8Array([1, 2, 3, 4]),
    );
  });

  it("rejects traversal in manifest media and CAS keys", async () => {
    const root = await makeDir("powlshaw-media-guard-");
    expect(() => resolveRestoreMediaTarget(root, "../escape.png")).toThrow(/unsafe/);
    expect(() => resolveRestoreMediaTarget(root, "works/../../escape.png")).toThrow(/unsafe/);
    expect(() => casFileName("cas/../evil.age")).toThrow(/unsafe/);
    expect(() => casFileName(`cas/nested/${"a".repeat(64)}.age`)).toThrow(/unsafe/);
    expect(() => casFileName(`other/${"a".repeat(64)}.age`)).toThrow(/unsafe/);
  });
});

describe("cleanup backup gate", () => {
  it("refuses to clean when the daily artifact is missing", async () => {
    const db = await openDb("cleanup.db");
    await seedCore(db.client);
    const storageDir = await makeDir("powlshaw-storage-");
    const provider = new LocalStorageProvider(storageDir);
    const result = await runCleanupExpired({ client: db.client, provider, now: NOW });
    expect(result.ok).toBe(false);
    expect(result.gate.reason).toBe("manifest_missing");
    const sessions = await db.client.execute("SELECT count(*) AS c FROM sessions");
    expect(Number(sessions.rows[0]?.["c"])).toBe(1);
    const settings = await db.client.execute(
      "SELECT count(*) AS c FROM site_settings WHERE key = 'backup.last_verified_at'",
    );
    expect(Number(settings.rows[0]?.["c"])).toBe(0);
    db.client.close();
  });

  it("verifies its own backup, then deletes only expired rows and staged media", async () => {
    const db = await openDb("cleanup.db");
    await seedCore(db.client);
    const bundleDir = await makeDir("powlshaw-bundle-");
    const mediaDir = await makeDir("powlshaw-media-");
    await mkdir(join(mediaDir, "works/w1"), { recursive: true });
    await writeFile(join(mediaDir, "works/w1/old.png"), Buffer.from([9]));
    // The snapshot expectation compares every media_assets row with the
    // manifest, so the fixture must mirror R2 completely (m-fresh too).
    await writeFile(join(mediaDir, "works/w1/fresh.png"), Buffer.from([8]));
    const written = await writeDisasterBundle({ client: db.client, bundleDir, mediaDir, now: NOW });
    expect(written.manifest.tables).toHaveLength(63);

    const storageDir = await makeDir("powlshaw-storage-");
    const provider = new LocalStorageProvider(storageDir);
    await publishBackup(provider, bundleDir);
    await provider.putObject("media", "works/w1/old.png", new Uint8Array([9]), {
      contentType: "image/png",
    });
    // M9 — an abandoned presigned upload must be swept; a committed job (and
    // its staging object pointer) must survive the same pass.
    await db.client.execute({
      sql: `INSERT INTO upload_jobs
              (id, uploader_user_id, purpose, staging_key, expected_mime, declared_bytes, max_bytes,
               status, attempt_count, expires_at, updated_at, created_at)
            VALUES ('up-old', 'u1', 'work_pdf', 'uploads/u1/up-old', 'application/pdf', 3, 3,
                    'pending_upload', 0, ?, ?, ?)`,
      args: [OLD, OLD, OLD],
    });
    await db.client.execute({
      sql: `INSERT INTO upload_jobs
              (id, uploader_user_id, purpose, staging_key, expected_mime, declared_bytes, max_bytes,
               status, attempt_count, expires_at, updated_at, created_at)
            VALUES ('up-committed', 'u1', 'work_pdf', 'uploads/u1/up-committed', 'application/pdf', 3, 3,
                    'committed', 1, ?, ?, ?)`,
      args: [OLD, OLD, OLD],
    });
    await provider.putObject("staging", "uploads/u1/up-old", new Uint8Array([1]), {
      contentType: "application/pdf",
    });
    await provider.putObject("staging", "uploads/u1/up-committed", new Uint8Array([1]), {
      contentType: "application/pdf",
    });

    const verified = await verifyDailyBackup({ provider, dateKey: DATE_KEY });
    expect(verified.ok).toBe(true);
    expect(verified.reason).toBe("verified");
    expect(verified.manifestSha256).toMatch(/^[0-9a-f]{64}$/);

    const result = await runCleanupExpired({
      client: db.client,
      provider,
      now: NOW,
      dateKey: DATE_KEY,
    });
    expect(result.ok).toBe(true);
    expect(result.deleted["sessions"]).toBe(1);
    expect(result.deleted["invite_codes"]).toBe(1);
    expect(result.deleted["reset_tokens"]).toBe(1);
    expect(result.deleted["auth_rate_limits"]).toBe(1);
    expect(result.deleted["action_rate_limits"]).toBe(1);
    expect(result.deleted["notifications_read_180d"]).toBe(1);
    expect(result.deleted["notifications_unread_365d"]).toBe(1);
    expect(result.deleted["media_assets_staged"]).toBe(1);

    const remainingSessions = await db.client.execute("SELECT count(*) AS c FROM sessions");
    expect(Number(remainingSessions.rows[0]?.["c"])).toBe(0);
    const remainingMedia = await db.client.execute("SELECT id FROM media_assets ORDER BY id");
    expect(remainingMedia.rows.map((row) => row["id"])).toEqual(["m-fresh"]);
    const settings = await db.client.execute(
      "SELECT value_json FROM site_settings WHERE key = 'backup.last_verified_at'",
    );
    expect(JSON.parse(String(settings.rows[0]?.["value_json"]))).toBe(NOW.toISOString());
    expect(await provider.headObject("media", "works/w1/old.png")).toBeNull();
    expect(result.deleted["upload_jobs_expired"]).toBe(1);
    expect(result.deleted["upload_staging_objects_deleted"]).toBe(1);
    expect(await provider.headObject("staging", "uploads/u1/up-old")).toBeNull();
    expect(await provider.headObject("staging", "uploads/u1/up-committed")).not.toBeNull();
    const remainingJobs = await db.client.execute("SELECT id FROM upload_jobs ORDER BY id");
    expect(remainingJobs.rows.map((row) => row["id"])).toEqual(["up-committed"]);
    db.client.close();
  });

  it("keeps the backup marker unwritten when upload staging deletion fails, then retries", async () => {
    const db = await openDb("cleanup-upload-failure.db");
    await seedCore(db.client);
    const bundleDir = await makeDir("powlshaw-bundle-");
    const mediaDir = await makeDir("powlshaw-media-");
    await mkdir(join(mediaDir, "works/w1"), { recursive: true });
    await writeFile(join(mediaDir, "works/w1/old.png"), Buffer.from([9]));
    await writeFile(join(mediaDir, "works/w1/fresh.png"), Buffer.from([8]));
    await writeDisasterBundle({ client: db.client, bundleDir, mediaDir, now: NOW });

    const storageDir = await makeDir("powlshaw-storage-");
    const provider = new LocalStorageProvider(storageDir);
    await publishBackup(provider, bundleDir);
    await db.client.execute({
      sql: `INSERT INTO upload_jobs
              (id, uploader_user_id, purpose, staging_key, expected_mime, declared_bytes, max_bytes,
               status, attempt_count, expires_at, updated_at, created_at)
            VALUES ('up-old', 'u1', 'work_pdf', 'uploads/u1/up-old', 'application/pdf', 1, 3,
                    'failed', 1, ?, ?, ?)`,
      args: [OLD, OLD, OLD],
    });
    await provider.putObject("staging", "uploads/u1/up-old", new Uint8Array([1]), {
      contentType: "application/pdf",
    });

    const failing = new FailingStagingProvider(storageDir);
    const failed = await runCleanupExpired({
      client: db.client,
      provider: failing,
      now: NOW,
      dateKey: DATE_KEY,
    });
    expect(failed.ok).toBe(false);
    expect(failed.deleted["upload_jobs_expired"]).toBe(0);
    expect(failed.deleted["upload_staging_objects_deleted"]).toBe(0);
    expect(failed.errors.join(" ")).toContain("upload staging: 1");
    const markerAfterFailure = await db.client.execute(
      "SELECT count(*) AS c FROM site_settings WHERE key = 'backup.last_verified_at'",
    );
    expect(Number(markerAfterFailure.rows[0]?.["c"])).toBe(0);
    const failedMarker = await db.client.execute(
      "SELECT count(*) AS c FROM site_settings WHERE key = 'cleanup.last_failed_at'",
    );
    expect(Number(failedMarker.rows[0]?.["c"])).toBe(1);
    expect(await provider.headObject("staging", "uploads/u1/up-old")).not.toBeNull();

    failing.failStaging = false;
    const retried = await runCleanupExpired({
      client: db.client,
      provider: failing,
      now: NOW,
      dateKey: DATE_KEY,
    });
    expect(retried.ok).toBe(true);
    expect(retried.deleted["upload_jobs_expired"]).toBe(1);
    expect(retried.deleted["upload_staging_objects_deleted"]).toBe(1);
    expect(await provider.headObject("staging", "uploads/u1/up-old")).toBeNull();
    const markerAfterRetry = await db.client.execute(
      "SELECT value_json FROM site_settings WHERE key = 'backup.last_verified_at'",
    );
    expect(JSON.parse(String(markerAfterRetry.rows[0]?.["value_json"]))).toBe(NOW.toISOString());
    db.client.close();
  });

  it("rejects a manifest whose artifact checksum does not match", async () => {
    const storageDir = await makeDir("powlshaw-storage-");
    const provider = new LocalStorageProvider(storageDir);
    const bundleDir = await makeDir("powlshaw-bundle-");
    const db = await openDb("source.db");
    const mediaDir = await makeDir("powlshaw-media-");
    await writeDisasterBundle({ client: db.client, bundleDir, mediaDir, now: NOW });
    db.client.close();
    await publishBackup(provider, bundleDir);
    const manifest = JSON.parse(await readFile(join(bundleDir, "manifest.json"), "utf8"));
    manifest.artifact.sha256 = "0".repeat(64);
    await provider.putObject(
      "backups",
      `manifest-${DATE_KEY}.json`,
      new Uint8Array(Buffer.from(JSON.stringify(manifest))),
      { contentType: "application/json" },
    );
    const result = await verifyDailyBackup({ provider, dateKey: DATE_KEY });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("artifact_checksum_mismatch");
  });

  it("hashes artifacts above the former 5 MiB cap and records the manifest digest", async () => {
    const storageDir = await makeDir("powlshaw-storage-");
    const provider = new LocalStorageProvider(storageDir);
    const bundleDir = await makeDir("powlshaw-bundle-");
    const mediaDir = await makeDir("powlshaw-media-");
    const db = await openDb("source.db");
    await writeDisasterBundle({ client: db.client, bundleDir, mediaDir, now: NOW });
    db.client.close();

    const artifact = Buffer.concat([AGE_MAGIC, Buffer.alloc(6 * 1024 * 1024, 7)]);
    const { createHash } = await import("node:crypto");
    const artifactName = `disaster-${DATE_KEY}.tar.zst.age`;
    const artifactSha256 = createHash("sha256").update(artifact).digest("hex");
    const manifest = JSON.parse(await readFile(join(bundleDir, "manifest.json"), "utf8"));
    manifest.artifact = {
      name: artifactName,
      sha256: artifactSha256,
      bytes: artifact.byteLength,
      codec: "zstd",
      encrypted: true,
    };
    await provider.putObject(
      "backups",
      `manifest-${DATE_KEY}.json`,
      new Uint8Array(Buffer.from(JSON.stringify(manifest))),
      { contentType: "application/json" },
    );
    await provider.putObject("backups", artifactName, new Uint8Array(artifact), {
      contentType: "application/octet-stream",
    });

    const result = await verifyDailyBackup({ provider, dateKey: DATE_KEY });
    expect(result.ok).toBe(true);
    expect(result.artifactSha256).toBe(artifactSha256);
    expect(result.manifestSha256).toMatch(/^[0-9a-f]{64}$/);
  });
});
