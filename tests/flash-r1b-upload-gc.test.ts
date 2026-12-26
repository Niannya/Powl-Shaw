import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createMemoryDatabase, migrate, type DatabaseHandle } from "../packages/db/src/index.js";
import { LocalStorageProvider } from "../apps/web/src/server/storage/local-storage";
import type { BucketName } from "../apps/web/src/server/storage/types";
import { runUploadJobGc } from "../apps/web/src/server/uploads/gc";

const NOW = new Date("2026-12-03T12:00:00.000Z");
const EXPIRED = "2026-12-03T10:59:00.000Z";
const FRESH = "2026-12-03T12:30:00.000Z";

let handle: DatabaseHandle;
let dir: string;
let provider: LocalStorageProvider;
let sequence = 0;

class FailingStagingProvider extends LocalStorageProvider {
  failStaging = true;

  override async deleteObject(bucket: BucketName, key: string): Promise<void> {
    if (this.failStaging && bucket === "staging") throw new Error("r2 unavailable");
    await super.deleteObject(bucket, key);
  }
}

async function insertJob(
  options: {
    status?: "pending_upload" | "processing" | "committed" | "failed";
    expiresAt?: string;
    stagingKey?: string;
  } = {},
): Promise<{ id: string; key: string }> {
  sequence += 1;
  const id = `gc-job-${sequence}`;
  const key = options.stagingKey ?? `uploads/u1/${id}`;
  await handle.client.execute({
    sql: `INSERT INTO upload_jobs
            (id, uploader_user_id, purpose, staging_key, expected_mime, declared_bytes, max_bytes,
             status, attempt_count, expires_at, updated_at, created_at)
          VALUES (?, 'u1', 'work_pdf', ?, 'application/pdf', 30, 20971520, ?, 0, ?, ?, ?)`,
    args: [
      id,
      key,
      options.status ?? "pending_upload",
      options.expiresAt ?? EXPIRED,
      NOW.toISOString(),
      NOW.toISOString(),
    ],
  });
  return { id, key };
}

async function seedStagingObject(key: string): Promise<void> {
  await provider.putObject("staging", key, new Uint8Array([1, 2, 3]), {
    contentType: "application/pdf",
    contentLength: 3,
  });
}

async function jobCount(): Promise<number> {
  const result = await handle.client.execute("SELECT count(*) AS c FROM upload_jobs");
  return Number(result.rows[0]?.["c"]);
}

beforeEach(async () => {
  sequence = 0;
  handle = await createMemoryDatabase();
  await migrate(handle.client);
  await handle.client.execute({
    sql: "INSERT INTO users (id, username, password_hash, role, status, created_at) VALUES ('u1','u-1','x','member','active',?)",
    args: [NOW.toISOString()],
  });
  dir = await mkdtemp(join(tmpdir(), "powlshaw-r1b-gc-"));
  provider = new LocalStorageProvider(dir);
});

afterEach(async () => {
  handle.client.close();
  await rm(dir, { recursive: true, force: true });
});

describe("upload_jobs orphan GC", () => {
  it("sweeps an expired pending job together with its staging object", async () => {
    const expired = await insertJob();
    await seedStagingObject(expired.key);

    const result = await runUploadJobGc({ client: handle.client, provider, now: NOW });

    expect(result).toEqual({ deletedJobs: 1, deletedObjects: 1, batches: 1, objectErrors: 0 });
    expect(await jobCount()).toBe(0);
    expect(await provider.headObject("staging", expired.key)).toBeNull();
  });

  it("sweeps an expired failed job and is idempotent on the next pass", async () => {
    const failed = await insertJob({ status: "failed" });
    await seedStagingObject(failed.key);

    const first = await runUploadJobGc({ client: handle.client, provider, now: NOW });
    expect(first.deletedJobs).toBe(1);
    expect(first.deletedObjects).toBe(1);

    const second = await runUploadJobGc({ client: handle.client, provider, now: NOW });
    expect(second).toEqual({ deletedJobs: 0, deletedObjects: 0, batches: 0, objectErrors: 0 });
    expect(await jobCount()).toBe(0);
  });

  it("never touches fresh, committed or processing rows", async () => {
    const fresh = await insertJob({ expiresAt: FRESH });
    const committed = await insertJob({ status: "committed", expiresAt: EXPIRED });
    const processing = await insertJob({ status: "processing", expiresAt: EXPIRED });
    await seedStagingObject(fresh.key);
    await seedStagingObject(committed.key);
    await seedStagingObject(processing.key);

    const result = await runUploadJobGc({ client: handle.client, provider, now: NOW });

    expect(result).toEqual({ deletedJobs: 0, deletedObjects: 0, batches: 0, objectErrors: 0 });
    expect(await jobCount()).toBe(3);
    expect(await provider.headObject("staging", committed.key)).not.toBeNull();
    expect(await provider.headObject("staging", processing.key)).not.toBeNull();
  });

  it("honours the retention grace period", async () => {
    const justExpired = await insertJob({
      expiresAt: new Date(NOW.getTime() - 60_000).toISOString(),
    });
    await seedStagingObject(justExpired.key);

    const result = await runUploadJobGc({
      client: handle.client,
      provider,
      now: NOW,
      retentionMs: 10 * 60_000,
    });

    expect(result.deletedJobs).toBe(0);
    expect(await jobCount()).toBe(1);
    expect(await provider.headObject("staging", justExpired.key)).not.toBeNull();
  });

  it("deletes only the batch it could remove and drains more than one batch", async () => {
    const jobs = await Promise.all([insertJob(), insertJob(), insertJob()]);
    for (const job of jobs) await seedStagingObject(job.key);

    const result = await runUploadJobGc({
      client: handle.client,
      provider,
      now: NOW,
      batchSize: 2,
    });

    expect(result.deletedJobs).toBe(3);
    expect(result.deletedObjects).toBe(3);
    expect(result.batches).toBe(2);
    expect(await jobCount()).toBe(0);
  });

  it("keeps the row for a retry when the staging DELETE fails", async () => {
    const job = await insertJob();
    await seedStagingObject(job.key);
    const failing = new FailingStagingProvider(dir);

    const failed = await runUploadJobGc({ client: handle.client, provider: failing, now: NOW });
    expect(failed.objectErrors).toBe(1);
    expect(failed.deletedJobs).toBe(0);
    expect(await jobCount()).toBe(1);
    expect(await provider.headObject("staging", job.key)).not.toBeNull();

    failing.failStaging = false;
    const retried = await runUploadJobGc({ client: handle.client, provider: failing, now: NOW });
    expect(retried.objectErrors).toBe(0);
    expect(retried.deletedJobs).toBe(1);
    expect(await jobCount()).toBe(0);
    expect(await provider.headObject("staging", job.key)).toBeNull();
  });

  it("does not let an unsafe staging key escape the staging bucket", async () => {
    await insertJob({ stagingKey: "../media/escape.png" });

    const result = await runUploadJobGc({ client: handle.client, provider, now: NOW });

    expect(result.objectErrors).toBe(1);
    expect(result.deletedJobs).toBe(0);
    expect(await jobCount()).toBe(1);
  });

  it("uses the spec batch size by default and rejects an invalid one", async () => {
    const job = await insertJob();
    await seedStagingObject(job.key);

    await expect(
      runUploadJobGc({ client: handle.client, provider, now: NOW, batchSize: 0 }),
    ).rejects.toThrow("upload_gc_invalid_batch_size");

    const result = await runUploadJobGc({ client: handle.client, provider, now: NOW });
    expect(result.deletedJobs).toBe(1);
    expect(result.batches).toBe(1);
  });
});
