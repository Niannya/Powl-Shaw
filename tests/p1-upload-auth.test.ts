import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMemoryDatabase, migrate, type DatabaseHandle } from "../packages/db/src/index.js";
import type { SessionActor } from "../apps/web/src/server/auth/session";
import { authorizeUploadTarget } from "../apps/web/src/server/uploads/authorize";
import { createUploadJob } from "../apps/web/src/server/uploads/jobs";
import { processUploadJob } from "../apps/web/src/server/uploads/pipeline";
import { LocalStorageProvider } from "../apps/web/src/server/storage/local-storage";
import type { StorageProvider } from "../apps/web/src/server/storage/types";

const NOW = "2026-01-01T00:00:00.000Z";
const PDF = new Uint8Array(Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n", "latin1"));

function actor(id: string, role: SessionActor["role"] = "member"): SessionActor {
  return { id, username: id, role, status: "active" };
}

async function seed(client: DatabaseHandle["client"]): Promise<void> {
  for (const [id, role] of [
    ["u-author", "member"],
    ["u-other", "member"],
    ["u-curator", "curator"],
    ["u-admin", "admin"],
  ] as const) {
    await client.execute({
      sql: "INSERT INTO users (id, username, password_hash, role, status, created_at) VALUES (?, ?, 'x', ?, 'active', ?)",
      args: [id, id, role, NOW],
    });
  }
  await client.execute({
    sql: "INSERT INTO authors (id, slug, display_name, claimed_by_user_id, created_at) VALUES ('a1','a-1','Author','u-author',?)",
    args: [NOW],
  });
  await client.execute({
    sql: "INSERT INTO works (id, slug, title, visibility, created_at) VALUES ('w1','w-1','Work','published',?)",
    args: [NOW],
  });
  await client.execute({
    sql: "INSERT INTO work_authors (id, work_id, author_id, role) VALUES ('wa1','w1','a1','owner')",
    args: [],
  });
  await client.execute({
    sql: "INSERT INTO reading_books (id, slug, title, book_author, copyright_basis, uploaded_by_id, created_at) VALUES ('rb1','rb-1','Book','Someone','public_domain','u-author',?)",
    args: [NOW],
  });
  await client.execute({
    sql: "INSERT INTO events (id, slug, title, category, created_at) VALUES ('e1','e-1','Event','powlshaw_main',?)",
    args: [NOW],
  });
  await client.execute({
    sql: "INSERT INTO event_judges (id, event_id, user_id, judge_persona_alias, created_at) VALUES ('j1','e1','u-other','judge',?)",
    args: [NOW],
  });
}

describe("authorizeUploadTarget: uploads are bound to rows the actor may write", () => {
  let handle: DatabaseHandle;
  beforeAll(async () => {
    handle = await createMemoryDatabase();
    await migrate(handle.client);
    await seed(handle.client);
  });
  afterAll(() => handle.client.close());

  it("requires a target for every purpose", async () => {
    for (const purpose of ["work_pdf", "reading_book", "reviews_xlsx"] as const) {
      expect(await authorizeUploadTarget(handle.client, actor("u-author"), purpose, null)).toEqual({
        ok: false,
        reason: "target_required",
      });
    }
  });

  it("distinguishes missing targets", async () => {
    expect(
      await authorizeUploadTarget(handle.client, actor("u-author"), "work_pdf", "missing"),
    ).toEqual({
      ok: false,
      reason: "target_not_found",
    });
  });

  it("allows only claimed work authors to upload work files", async () => {
    expect(
      await authorizeUploadTarget(handle.client, actor("u-author"), "work_media", "w1"),
    ).toEqual({ ok: true });
    expect(
      await authorizeUploadTarget(handle.client, actor("u-other"), "work_media", "w1"),
    ).toEqual({
      ok: false,
      reason: "forbidden",
    });
    expect(
      await authorizeUploadTarget(handle.client, actor("u-admin", "admin"), "work_media", "w1"),
    ).toEqual({ ok: true });
  });

  it("reserves reading_book uploads to admins (07 §4 R2)", async () => {
    expect(
      await authorizeUploadTarget(handle.client, actor("u-author"), "reading_book", "rb1"),
    ).toEqual({ ok: false, reason: "forbidden" });
    expect(
      await authorizeUploadTarget(handle.client, actor("u-other"), "reading_book", "rb1"),
    ).toEqual({
      ok: false,
      reason: "forbidden",
    });
    expect(
      await authorizeUploadTarget(handle.client, actor("u-admin", "admin"), "reading_book", "rb1"),
    ).toEqual({ ok: true });
  });

  it("reserves review workbooks to curators and admins (06 §4 R2)", async () => {
    expect(
      await authorizeUploadTarget(handle.client, actor("u-other"), "reviews_xlsx", "e1"),
    ).toEqual({ ok: false, reason: "forbidden" });
    expect(
      await authorizeUploadTarget(handle.client, actor("u-author"), "reviews_xlsx", "e1"),
    ).toEqual({
      ok: false,
      reason: "forbidden",
    });
    expect(
      await authorizeUploadTarget(
        handle.client,
        actor("u-curator", "curator"),
        "reviews_xlsx",
        "e1",
      ),
    ).toEqual({
      ok: true,
    });
  });

  it("keeps engaged curators and admins able to import review workbooks", async () => {
    await handle.client.execute({
      sql: "INSERT INTO event_judges (id, event_id, user_id, judge_persona_alias, created_at) VALUES ('j2','e1','u-curator','judge2',?)",
      args: [NOW],
    });
    expect(
      await authorizeUploadTarget(
        handle.client,
        actor("u-curator", "curator"),
        "reviews_xlsx",
        "e1",
      ),
    ).toEqual({ ok: true });

    // An admin whose work is in the event is equally a participant.
    await handle.client.execute({
      sql: "INSERT INTO authors (id, slug, display_name, claimed_by_user_id, created_at) VALUES ('a2','a-2','Admin Author','u-admin',?)",
      args: [NOW],
    });
    await handle.client.execute({
      sql: "INSERT INTO works (id, slug, title, created_at) VALUES ('w2','w-2','Entry',?)",
      args: [NOW],
    });
    await handle.client.execute({
      sql: "INSERT INTO work_authors (id, work_id, author_id, role) VALUES ('wa2','w2','a2','owner')",
      args: [],
    });
    await handle.client.execute({
      sql: "INSERT INTO event_tracks (id, event_id, slug, name) VALUES ('t1','e1','main','Main')",
      args: [],
    });
    await handle.client.execute({
      sql: "INSERT INTO event_submissions (id, event_id, track_id, work_id, initial_submitted_at, advancement_status) VALUES ('s1','e1','t1','w2',?,'passed')",
      args: [NOW],
    });
    expect(
      await authorizeUploadTarget(handle.client, actor("u-admin", "admin"), "reviews_xlsx", "e1"),
    ).toEqual({ ok: true });
  });
});

describe("processUploadJob staging ownership", () => {
  let handle: DatabaseHandle;
  let root: string;
  let storage: LocalStorageProvider;
  beforeAll(async () => {
    handle = await createMemoryDatabase();
    await migrate(handle.client);
    await handle.client.execute({
      sql: "INSERT INTO users (id, username, password_hash, role, status, created_at) VALUES ('u1','u-1','x','member','active',?)",
      args: [NOW],
    });
    root = await mkdtemp(join(tmpdir(), "powlshaw-upload-auth-"));
    storage = new LocalStorageProvider(root, "test-secret");
  });
  afterAll(async () => {
    handle.client.close();
    await rm(root, { recursive: true, force: true });
  });

  it("a fenced-out worker leaves the new worker's staging object intact", async () => {
    const job = await createUploadJob(handle.client, {
      uploaderUserId: "u1",
      purpose: "work_pdf",
      targetEntityId: "w1",
      expectedMime: "application/pdf",
      declaredBytes: PDF.byteLength,
    });
    await storage.putObject("staging", job.stagingKey, PDF, { contentType: "application/pdf" });

    // Simulate a concurrent claim between this worker's putObject and its
    // fenced commit: the attempt_count moves on, so the CAS must lose.
    const racing = new Proxy(storage, {
      get(target, prop, receiver) {
        if (prop === "putObject") {
          return async (...args: Parameters<LocalStorageProvider["putObject"]>) => {
            const stored = await target.putObject(...args);
            if (args[0] === "media") {
              await handle.client.execute({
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

    const outcome = await processUploadJob(job.jobId, { client: handle.client, storage: racing });
    expect(outcome.status).toBe("fenced_out");
    expect(await storage.getObject("staging", job.stagingKey)).toEqual(PDF);
    const media = await handle.client.execute({
      sql: "SELECT COUNT(*) AS n FROM media_assets WHERE owner_id = 'w1'",
      args: [],
    });
    expect(Number(media.rows[0]?.["n"])).toBe(0);
  });

  it("a fenced-out failure does not clean the new worker's staging or media", async () => {
    const job = await createUploadJob(handle.client, {
      uploaderUserId: "u1",
      purpose: "work_pdf",
      targetEntityId: "w1",
      expectedMime: "application/pdf",
      declaredBytes: PDF.byteLength,
    });
    await storage.putObject("staging", job.stagingKey, PDF, { contentType: "application/pdf" });

    // Takeover lands while this worker is transforming the upload; the
    // worker then fails. Its fenced failure path must not delete the shared
    // staging object that now belongs to the new attempt.
    const racing = new Proxy(storage, {
      get(target, prop, receiver) {
        if (prop === "putObject") {
          return async (...args: Parameters<LocalStorageProvider["putObject"]>) => {
            if (args[0] === "media") {
              await handle.client.execute({
                sql: "UPDATE upload_jobs SET attempt_count = attempt_count + 1 WHERE id = ?",
                args: [job.jobId],
              });
              throw new Error("simulated worker crash after takeover");
            }
            return target.putObject(...args);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }) as StorageProvider;

    const outcome = await processUploadJob(job.jobId, { client: handle.client, storage: racing });
    expect(outcome.status).toBe("failed");
    expect(await storage.getObject("staging", job.stagingKey)).toEqual(PDF);
    const media = await handle.client.execute({
      sql: "SELECT COUNT(*) AS n FROM media_assets WHERE owner_id = 'w1'",
      args: [],
    });
    expect(Number(media.rows[0]?.["n"])).toBe(0);
    const row = await handle.client.execute({
      sql: "SELECT status, attempt_count FROM upload_jobs WHERE id = ?",
      args: [job.jobId],
    });
    expect(row.rows[0]).toMatchObject({ status: "processing", attempt_count: 2 });
  });
});
