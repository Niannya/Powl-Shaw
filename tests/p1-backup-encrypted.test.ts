import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ageDecrypt, ageEncrypt, generateAgeIdentity } from "../apps/web/src/server/backup/crypto";
import {
  packTar,
  readEncryptedArtifact,
  unpackTar,
  writeEncryptedArtifact,
} from "../apps/web/src/server/backup/archive";
import {
  materializeCasPool,
  verifyDailyBackup,
  writeDisasterBundle,
  type DisasterManifest,
} from "../apps/web/src/server/backup/bundle";
import { createMemoryDatabase, migrate } from "../packages/db/src/index.js";
import { TABLE_NAMES } from "@powlshaw/contracts";
import { LocalStorageProvider } from "../apps/web/src/server/storage/local-storage";

const roots: string[] = [];
async function dir(prefix: string): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), prefix));
  roots.push(path);
  return path;
}

afterAll(async () => {
  // libSQL releases Windows file handles when its native Database wrapper is
  // collected, not when client.close() returns; nudge GC before removal.
  try {
    const v8 = await import("node:v8");
    v8.setFlagsFromString("--expose-gc");
    const vm = await import("node:vm");
    vm.runInNewContext("gc");
    await new Promise((resolve) => setTimeout(resolve, 25));
  } catch {
    // GC is best effort; the bounded retry below still applies.
  }
  for (const path of roots) {
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        await rm(path, { recursive: true, force: true });
        break;
      } catch (error) {
        // Windows keeps libSQL WAL handles alive until native GC; retry, then
        // leave the OS temp directory rather than failing a green suite.
        if (attempt === 5) {
          console.warn("leftover temp dir:", path, String(error));
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 50 * (attempt + 1)));
      }
    }
  }
});

describe("native age v1", () => {
  it("round-trips payloads of every chunk shape", async () => {
    const { identity, recipient } = generateAgeIdentity();
    for (const size of [0, 1, 65535, 65536, 65537, 200000]) {
      const plaintext = Buffer.alloc(size);
      for (let i = 0; i < size; i++) plaintext[i] = i % 251;
      const sealed = ageEncrypt(plaintext, recipient);
      expect(sealed.subarray(0, 21).toString("utf8")).toBe("age-encryption.org/v1");
      expect(ageDecrypt(sealed, identity).equals(plaintext)).toBe(true);
    }
  });

  it("fails closed on a wrong identity or tampered payload", () => {
    const { identity, recipient } = generateAgeIdentity();
    const other = generateAgeIdentity();
    const sealed = ageEncrypt(Buffer.from("secret payload"), recipient);
    expect(() => ageDecrypt(sealed, other.identity)).toThrow();
    const tampered = Buffer.from(sealed);
    tampered[tampered.length - 1] = tampered[tampered.length - 1]! ^ 1;
    expect(() => ageDecrypt(tampered, identity)).toThrow();
  });

  it("rejects a tampered header MAC", () => {
    const { identity, recipient } = generateAgeIdentity();
    const sealed = ageEncrypt(Buffer.from("abc"), recipient);
    const text = sealed.toString("latin1");
    const index = text.indexOf("--- ") + 4;
    const replaced = Buffer.from(text);
    replaced[index] = replaced[index] === 0x41 ? 0x42 : 0x41;
    expect(() => ageDecrypt(replaced, identity)).toThrow(/MAC/);
  });
});

describe("tar + zstd artifact", () => {
  it("packs nested files and restores them through encryption", async () => {
    const source = await dir("powlshaw-tar-src-");
    await writeFile(join(source, "database.json"), JSON.stringify({ ok: true }));
    await (
      await import("node:fs/promises")
    ).mkdir(join(source, "media", "work"), { recursive: true });
    await writeFile(join(source, "media", "work", "pic.bin"), Buffer.from([1, 2, 3, 4, 5]));

    const tar = await packTar(source);
    const roundTrip = await dir("powlshaw-tar-unpack-");
    await unpackTar(tar, roundTrip);
    expect(
      (await readFile(join(roundTrip, "media", "work", "pic.bin"))).equals(
        Buffer.from([1, 2, 3, 4, 5]),
      ),
    ).toBe(true);
    expect(JSON.parse(await readFile(join(roundTrip, "database.json"), "utf8"))).toEqual({
      ok: true,
    });

    const { identity, recipient } = generateAgeIdentity();
    const artifact = join(await dir("powlshaw-artifact-"), "backup.tar.zst.age");
    const written = await writeEncryptedArtifact({
      bundleDir: source,
      artifactPath: artifact,
      recipient,
    });
    expect(written.bytes).toBeGreaterThan(0);
    const restored = await dir("powlshaw-artifact-out-");
    const read = await readEncryptedArtifact({
      artifactPath: artifact,
      identity,
      targetDir: restored,
    });
    expect(read.sha256).toBe(written.sha256);
    expect((await readFile(join(restored, "database.json"), "utf8")).length).toBeGreaterThan(0);
  });
});

describe("encrypted daily backup drill (CLI)", () => {
  it("backs up to disaster-<date>.tar.zst.age and restores database plus encrypted CAS media", async () => {
    const { identity, recipient } = generateAgeIdentity();
    const root = await dir("powlshaw-drill-");
    const mediaBytes = Buffer.from([1, 2, 3, 4]);
    const mediaSha256 = createHash("sha256").update(mediaBytes).digest("hex");
    const dbPath = join(root, "source.db").replaceAll("\\", "/");
    // Seed in a child process: a libSQL handle created in the test process
    // keeps the Windows temp file locked after close(), blocking cleanup.
    // The seeded work, active media row and FTS row prove the restore carries
    // body content, reconciles referenced media and serves an expected hit.
    const seedScript = [
      'import { createDatabase } from "./packages/db/src/client.ts";',
      'import { migrate } from "./packages/db/src/migrate.ts";',
      "const handle = await createDatabase({ url: process.argv[1] });",
      "await migrate(handle.client);",
      "await handle.client.execute({ sql: \"INSERT INTO users (id, username, password_hash, role, status, created_at) VALUES ('u1','u-1','x','member','active','2026-01-01T00:00:00.000Z')\", args: [] });",
      "await handle.client.execute({ sql: \"INSERT INTO works (id, slug, title, content_html, visibility, created_at) VALUES ('w1','w-1','Drill Work','<p>verification body alpha</p>','published','2026-01-01T00:00:00.000Z')\", args: [] });",
      "await handle.client.execute({ sql: \"INSERT INTO media_assets (id, owner_type, owner_id, file_name, storage_key, mime_type, byte_size, sha256, status, created_at, updated_at) VALUES ('m1','work','w1','pic.png','works/w1/pic.png','image/png',4,'" +
        mediaSha256 +
        "','active','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')\", args: [] });",
      "await handle.client.execute({ sql: \"INSERT INTO search_documents (rowid, doc_type, entity_id, visibility_scope, updated_at) VALUES (1,'work','w1','published','2026-01-01T00:00:00.000Z')\", args: [] });",
      "await handle.client.execute({ sql: \"INSERT INTO search_documents_fts (rowid, title_seg_tokens, title_bigram_tokens, body_seg_tokens, body_bigram_tokens) VALUES (1,'','','verification body alpha','')\", args: [] });",
      "handle.client.close();",
    ].join("\n");
    execFileSync(
      process.execPath,
      [
        "--import",
        "./scripts/ts-run.mjs",
        "--input-type=module",
        "-e",
        seedScript,
        "file:" + dbPath,
      ],
      { cwd: process.cwd(), timeout: 30_000 },
    );

    const sourceMedia = join(root, "media");
    await mkdir(join(sourceMedia, "works", "w1"), { recursive: true });
    await writeFile(join(sourceMedia, "works", "w1", "pic.png"), mediaBytes);
    const bundleDir = join(root, "bundle");

    const backup = JSON.parse(
      execFileSync(
        process.execPath,
        [
          "--import",
          "./scripts/ts-run.mjs",
          "apps/web/scripts/backup-disaster.ts",
          "--database-url",
          "file:" + dbPath,
          "--bundle-dir",
          bundleDir,
          "--media-dir",
          sourceMedia,
          "--date",
          "20261203",
        ],
        {
          encoding: "utf8",
          env: { ...process.env, AGE_PUBLIC_KEY: recipient },
          cwd: process.cwd(),
          timeout: 30_000,
        },
      ),
    ) as {
      ok: boolean;
      tables: number;
      media: number;
      casObjects: number;
      artifact: string;
      artifactBytes: number;
      sha256: string;
      codec: string;
      encrypted: boolean;
    };
    expect(backup).toMatchObject({
      ok: true,
      tables: 63,
      media: 1,
      casObjects: 1,
      artifact: "disaster-20261203.tar.zst.age",
      codec: "zstd",
      encrypted: true,
    });
    const artifactPath = join(root, backup.artifact);
    expect((await stat(artifactPath)).size).toBe(backup.artifactBytes);
    const manifest = JSON.parse(await readFile(join(bundleDir, "manifest.json"), "utf8")) as {
      artifact: Record<string, unknown>;
    };
    expect(manifest.artifact).toMatchObject({
      name: backup.artifact,
      sha256: backup.sha256,
      bytes: backup.artifactBytes,
      encrypted: true,
    });

    const workDir = join(root, "restore");
    const restoredMedia = join(workDir, "media");
    const restore = JSON.parse(
      execFileSync(
        process.execPath,
        [
          "--import",
          "./scripts/ts-run.mjs",
          "apps/web/scripts/restore-verify.ts",
          "--artifact",
          artifactPath,
          "--work-dir",
          workDir,
          "--media-dir",
          restoredMedia,
          "--cas-dir",
          join(root, "cas"),
        ],
        {
          encoding: "utf8",
          env: { ...process.env, AGE_SECRET_KEY: identity },
          cwd: process.cwd(),
          timeout: 30_000,
        },
      ),
    ) as {
      ok: boolean;
      expectedTables: number;
      fkViolations: number;
      mediaVerified: number;
      mediaFailed: string[];
      errors: string[];
      tables: Record<string, number>;
    };
    expect(restore).toMatchObject({
      ok: true,
      expectedTables: 63,
      fkViolations: 0,
      mediaVerified: 1,
      mediaFailed: [],
      errors: [],
    });
    expect(restore.tables["users"]).toBe(1);
    expect(await readFile(join(restoredMedia, "works/w1/pic.png"))).toEqual(mediaBytes);

    const restoredState = JSON.parse(
      execFileSync(
        process.execPath,
        [
          "--import",
          "./scripts/ts-run.mjs",
          "--input-type=module",
          "-e",
          [
            'import { createDatabase } from "./packages/db/src/client.ts";',
            "const handle = await createDatabase({ url: process.argv[1] });",
            "const work = await handle.client.execute({ sql: \"SELECT content_html FROM works WHERE id = 'w1'\", args: [] });",
            "const media = await handle.client.execute({ sql: \"SELECT storage_key, sha256, status FROM media_assets WHERE id = 'm1'\", args: [] });",
            "const fts = await handle.client.execute({ sql: \"SELECT count(*) AS hits FROM search_documents_fts WHERE search_documents_fts MATCH 'verification'\", args: [] });",
            "console.log(JSON.stringify({ contentHtml: work.rows[0]?.content_html, media: media.rows[0], ftsHits: Number(fts.rows[0]?.hits ?? 0) }));",
            "handle.client.close();",
          ].join("\n"),
          "file:" + join(workDir, "restore.db").replaceAll("\\", "/"),
        ],
        { encoding: "utf8", cwd: process.cwd(), timeout: 30_000 },
      ),
    ) as {
      contentHtml: string;
      media: { storage_key: string; sha256: string; status: string };
      ftsHits: number;
    };
    expect(restoredState.contentHtml).toBe("<p>verification body alpha</p>");
    expect(restoredState.media).toMatchObject({
      storage_key: "works/w1/pic.png",
      sha256: mediaSha256,
      status: "active",
    });
    expect(restoredState.ftsHits).toBe(1);

    const tampered = Buffer.from(await readFile(artifactPath));
    tampered[tampered.length - 10] = tampered[tampered.length - 10]! ^ 1;
    await writeFile(artifactPath, tampered);
    const failed = spawnSync(
      process.execPath,
      [
        "--import",
        "./scripts/ts-run.mjs",
        "apps/web/scripts/restore-verify.ts",
        "--artifact",
        artifactPath,
        "--work-dir",
        join(root, "restore-tampered"),
        "--media-dir",
        join(root, "restore-tampered-media"),
      ],
      {
        encoding: "utf8",
        env: { ...process.env, AGE_SECRET_KEY: identity },
        cwd: process.cwd(),
        timeout: 30_000,
      },
    );
    expect(failed.status).not.toBe(0);
  }, 60_000);
});

describe("cleanup gate rejects a manifest that records no artifact", () => {
  it("returns artifact_not_recorded instead of trusting the manifest alone", async () => {
    const storageDir = await dir("powlshaw-gate-");
    const provider = new LocalStorageProvider(storageDir);
    const manifest = {
      format: "powlshaw-disaster-manifest",
      formatVersion: 1,
      dateKey: "20261203",
      createdAt: "2026-12-03T00:00:00.000Z",
      databaseSha256: "0".repeat(64),
      databaseBytes: 10,
      tables: Array.from({ length: 50 }, (_, index) => ({ name: "t" + index, rows: 0 })),
      media: [],
      artifact: null,
    };
    await provider.putObject(
      "backups",
      "manifest-20261203.json",
      new Uint8Array(Buffer.from(JSON.stringify(manifest))),
      { contentType: "application/json" },
    );
    const result = await verifyDailyBackup({ provider, dateKey: "20261203" });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("artifact_not_recorded");
  });
});

describe("cleanup gate integrity checks", () => {
  async function providerFor(manifest: Record<string, unknown>): Promise<LocalStorageProvider> {
    const storageDir = await dir("powlshaw-gate-");
    const provider = new LocalStorageProvider(storageDir);
    await provider.putObject(
      "backups",
      "manifest-20261203.json",
      new Uint8Array(Buffer.from(JSON.stringify(manifest))),
      { contentType: "application/json" },
    );
    return provider;
  }

  const baseManifest = () => ({
    format: "powlshaw-disaster-manifest",
    formatVersion: 1,
    dateKey: "20261203",
    createdAt: "2026-12-03T00:00:00.000Z",
    databaseSha256: "0".repeat(64),
    databaseBytes: 10,
    tables: TABLE_NAMES.map((name) => ({ name, rows: 0 })),
    media: [],
    artifact: {
      name: "disaster-20261203.tar.zst.age",
      sha256: "a".repeat(64),
      bytes: 10,
      codec: "zstd",
      encrypted: true,
    },
  });

  it("rejects a manifest stamped with another date", async () => {
    const manifest = { ...baseManifest(), dateKey: "20261202" };
    const result = await verifyDailyBackup({
      provider: await providerFor(manifest),
      dateKey: "20261203",
    });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("manifest_date_mismatch");
  });

  it("rejects a manifest whose table set drifted", async () => {
    const manifest = { ...baseManifest(), tables: [{ name: "works", rows: 1 }] };
    const result = await verifyDailyBackup({
      provider: await providerFor(manifest),
      dateKey: "20261203",
    });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("manifest_tables");
  });

  it("rejects a manifest whose media CAS object is absent", async () => {
    const manifest = {
      ...baseManifest(),
      media: [
        {
          storageKey: "works/w1/pic.png",
          sha256: "c".repeat(64),
          bytes: 4,
          casKey: "cas/" + "d".repeat(64) + ".age",
          cipherSha256: "e".repeat(64),
          cipherBytes: 64,
        },
      ],
    };
    const result = await verifyDailyBackup({
      provider: await providerFor(manifest),
      dateKey: "20261203",
    });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("cas_missing");
  });
});

describe("disaster bundle draws media from the database snapshot", () => {
  it("fetches only referenced keys, fails closed on a missing object, and reuses CAS", async () => {
    const handle = await createMemoryDatabase();
    await migrate(handle.client);
    await handle.client.execute({
      sql: "INSERT INTO users (id, username, password_hash, role, status, created_at) VALUES ('u1','u-1','x','member','active','2026-01-01T00:00:00.000Z')",
    });
    const mediaBytes = new Uint8Array(Buffer.from([9, 8, 7, 6]));
    const sha = createHash("sha256").update(mediaBytes).digest("hex");
    await handle.client.execute({
      sql: "INSERT INTO media_assets (id, owner_type, owner_id, file_name, storage_key, mime_type, byte_size, sha256, status, created_at, updated_at) VALUES ('m1','work','w1','pic.png','works/w1/pic.png','image/png',4,?,'active','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')",
      args: [sha],
    });
    const bundleDir = await dir("powlshaw-bundle-src-");
    const requested: string[] = [];
    const source = {
      get: async (storageKey: string) => {
        requested.push(storageKey);
        return storageKey === "works/w1/pic.png" ? mediaBytes : null;
      },
    };
    const written = await writeDisasterBundle({
      client: handle.client,
      bundleDir,
      dateKey: "20261203",
      mediaSource: source,
    });
    expect(written.manifest.media.length).toBe(1);
    expect(requested).toEqual(["works/w1/pic.png"]);
    expect(new Uint8Array(await readFile(join(bundleDir, "media", "works/w1/pic.png")))).toEqual(
      mediaBytes,
    );

    const manifest = JSON.parse(
      await readFile(join(bundleDir, "manifest.json"), "utf8"),
    ) as DisasterManifest;
    const casDir = join(bundleDir, "..", "cas");
    const { recipient } = generateAgeIdentity();
    const one = await materializeCasPool({ bundleDir, casDir, manifest, recipient });
    expect(one.objects).toBe(1);
    const casName = manifest.media[0]!.casKey.slice("cas/".length);
    const target = join(casDir, casName);
    const before = await stat(target);
    await new Promise((resolve) => setTimeout(resolve, 25));
    const two = await materializeCasPool({ bundleDir, casDir, manifest, recipient });
    expect(two.objects).toBe(1);
    expect((await stat(target)).mtimeMs).toBe(before.mtimeMs);

    await expect(
      writeDisasterBundle({
        client: handle.client,
        bundleDir: join(bundleDir, "missing"),
        dateKey: "20261203",
        mediaSource: { get: async () => null },
      }),
    ).rejects.toThrow(/media objects missing/);
    handle.client.close();
  });
});
