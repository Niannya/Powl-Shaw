import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TABLE_NAMES } from "@powlshaw/contracts";
import {
  readEncryptedArtifact,
  writeEncryptedArtifact,
} from "../apps/web/src/server/backup/archive";
import {
  backupArtifactName,
  backupArtifactStorageKey,
  casFileName,
  finalizeManifest,
  materializeCasPool,
  publishImmutableBackup,
  restoreDisasterBundle,
  signManifestBytes,
  type ImmutableBackupStore,
  verifyDailyBackup,
  verifyManifestBytes,
  writeDisasterBundle,
} from "../apps/web/src/server/backup/bundle";
import { runCleanupExpired } from "../apps/web/src/server/backup/cleanup";
import { ageDecrypt, ageEncrypt, generateAgeIdentity } from "../apps/web/src/server/backup/crypto";
import { getStorageProvider, setStorageProvider } from "../apps/web/src/server/storage";
import { LocalStorageProvider } from "../apps/web/src/server/storage/local-storage";
import {
  r2BackupReadConfigFromEnv,
  r2ConfigFromEnv,
} from "../apps/web/src/server/storage/r2-storage";
import {
  GET as localMedia,
  PUT as localPut,
} from "../apps/web/src/app/api/internal/local-r2/[bucket]/[...key]/route";
import { POST as presignUpload } from "../apps/web/src/app/api/desk/uploads/presign/route";
import { hashSessionToken } from "../apps/web/src/server/auth/session";
import { getDatabase as uploadDatabase } from "../apps/web/src/server/db";
import { POST as cleanupRoute } from "../apps/web/src/app/api/internal/cleanup-expired/route";
import { createMemoryDatabase } from "../packages/db/src/client";
import { migrate } from "../packages/db/src/migrate";

vi.mock("../apps/web/src/server/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../apps/web/src/server/db")>()),
  getDatabase: vi.fn(),
}));

afterEach(() => {
  vi.unstubAllEnvs();
  setStorageProvider(undefined);
});

const DATE_KEY = "20261203";

function keyPair(): { privateKey: string; publicKey: string } {
  const pair = generateKeyPairSync("ed25519");
  return {
    privateKey: Buffer.from(pair.privateKey.export({ format: "der", type: "pkcs8" })).toString(
      "base64",
    ),
    publicKey: Buffer.from(pair.publicKey.export({ format: "der", type: "spki" })).toString(
      "base64",
    ),
  };
}

describe("incremental disaster backups", () => {
  it("publishes two fresh days, verifies both, and restores only from the archive and persisted CAS", async () => {
    const root = await mkdtemp(join(tmpdir(), "powlshaw-two-day-cas-"));
    const { client } = await createMemoryDatabase();
    try {
      await migrate(client);
      const { identity, recipient } = generateAgeIdentity();
      const { privateKey: signingKey, publicKey } = keyPair();
      const plaintext = Buffer.from("unchanged media across days");
      const sha256 = createHash("sha256").update(plaintext).digest("hex");
      const storageKey = "media/pic.png";
      await client.execute({
        sql: `INSERT INTO media_assets (id, owner_type, owner_id, file_name, storage_key, mime_type, byte_size, sha256, status, created_at, updated_at)
              VALUES ('m1', 'work', 'w1', 'pic.png', ?, 'image/png', ?, ?, 'staged', '2026-01-01', '2026-01-01')`,
        args: [storageKey, plaintext.length, sha256],
      });
      const provider = new LocalStorageProvider(join(root, "remote"));
      const metadataByKey = new Map<string, Record<string, string>>();
      const manifestKey = `manifest-${DATE_KEY}.json`;
      let interrupt = true;
      const store: ImmutableBackupStore = {
        async read(key) {
          const bytes = await provider.getObject("backups", key);
          return bytes ? { bytes, metadata: metadataByKey.get(key) ?? {} } : null;
        },
        async create(key, bytes, metadata) {
          if (key === manifestKey && interrupt) throw new Error("interrupted before commit");
          if (await provider.getObject("backups", key)) return false;
          await provider.putObject("backups", key, bytes, {
            contentType: "application/octet-stream",
          });
          if (metadata) metadataByKey.set(key, metadata);
          return true;
        },
      };
      const encryptCas = vi.fn(ageEncrypt);
      async function backupDay(dateKey: string, attempt: number) {
        const bundleDir = join(root, `${dateKey}-${attempt}`);
        const written = await writeDisasterBundle({
          client,
          bundleDir,
          dateKey,
          now: new Date(
            `${dateKey.slice(0, 4)}-${dateKey.slice(4, 6)}-${dateKey.slice(6)}T00:00:00Z`,
          ),
          mediaSource: { get: async (key) => (key === storageKey ? plaintext : null) },
          casHmacKey: "fixture-cas-key",
        });
        await materializeCasPool({
          bundleDir,
          casDir: join(bundleDir, "separate-cas"),
          manifest: written.manifest,
          recipient,
          remote: { store, signingKey },
          encrypt: encryptCas,
        });
        const artifactPath = join(bundleDir, backupArtifactName(dateKey));
        const encrypted = await writeEncryptedArtifact({
          bundleDir,
          artifactPath,
          recipient,
          manifestAndDatabaseOnly: true,
        });
        const artifact = {
          ...encrypted,
          name: backupArtifactName(dateKey),
          codec: "zstd" as const,
          encrypted: true,
        };
        const manifest = await finalizeManifest(written.manifestPath, artifact, "immutable-v1");
        const published = await publishImmutableBackup({
          store,
          signingKey,
          manifestBytes: await readFile(written.manifestPath),
          artifactBytes: await readFile(artifactPath),
        });
        return { manifest, artifact, published };
      }

      await expect(backupDay(DATE_KEY, 1)).rejects.toThrow("interrupted before commit");
      expect(await store.read(manifestKey)).toBeNull();
      interrupt = false;
      const first = await backupDay(DATE_KEY, 2);
      const second = await backupDay("20261204", 1);
      expect(first.published).toBe(true);
      expect(second.published).toBe(true);
      expect(first.manifest.media).toHaveLength(1);
      expect(second.manifest.media).toEqual(first.manifest.media);
      expect(encryptCas).toHaveBeenCalledTimes(1);
      expect((await backupDay(DATE_KEY, 3)).published).toBe(false);

      const casKey = first.manifest.media[0]!.casKey;
      const persisted = (await store.read(casKey))!;
      expect(ageDecrypt(persisted.bytes, identity)).toEqual(plaintext);
      const casDir = join(root, "restore-cas");
      await mkdir(casDir);
      await writeFile(join(casDir, casFileName(casKey)), persisted.bytes);
      for (const { manifest, artifact } of [first, second]) {
        const { dateKey } = manifest;
        const gate = await verifyDailyBackup({ provider, dateKey, manifestPublicKey: publicKey });
        expect(gate).toMatchObject({ ok: true, artifactSha256: artifact.sha256 });
        const archive = join(root, `restore-${artifact.name}`);
        const bundleDir = join(root, `restore-${dateKey}`);
        const mediaDir = join(root, `restored-media-${dateKey}`);
        const remoteArtifact = (await store.read(backupArtifactStorageKey(artifact, true)))!;
        await writeFile(archive, remoteArtifact.bytes);
        await readEncryptedArtifact({ artifactPath: archive, identity, targetDir: bundleDir });
        await expect(readFile(join(bundleDir, "media", storageKey))).rejects.toMatchObject({
          code: "ENOENT",
        });
        const result = await restoreDisasterBundle({
          bundleDir,
          casDir,
          identity,
          mediaDir,
          databaseUrl: ":memory:",
        });
        expect(result).toMatchObject({
          ok: true,
          expectedTables: 65,
          mediaVerified: 1,
          fkViolations: 0,
        });
        expect(await readFile(join(mediaDir, storageKey))).toEqual(plaintext);
      }

      vi.stubEnv("BACKUP_MANIFEST_PUBLIC_KEY", publicKey);
      const deleteObject = vi
        .spyOn(provider, "deleteObject")
        .mockRejectedValueOnce(new Error("R2 unavailable"));
      const readHead = provider.headObject.bind(provider);
      const headObject = vi
        .spyOn(provider, "headObject")
        .mockImplementation((bucket, key) =>
          bucket === "media" ? Promise.resolve(null) : readHead(bucket, key),
        );
      const cleanup = await runCleanupExpired({
        client,
        provider,
        dateKey: DATE_KEY,
        now: new Date(first.manifest.createdAt),
      });
      expect(deleteObject).toHaveBeenCalledWith("media", storageKey);
      expect(headObject).not.toHaveBeenCalledWith("media", storageKey);
      expect(cleanup).toMatchObject({ ok: false, completedAt: null });
      expect(
        (await client.execute("SELECT id FROM media_assets")).rows.map((row) => row["id"]),
      ).toEqual(["m1"]);
      expect(
        (
          await client.execute(
            "SELECT key FROM site_settings WHERE key = 'backup.last_verified_at'",
          )
        ).rows,
      ).toHaveLength(0);

      const tampered = persisted.bytes.slice();
      const lastByte = tampered.length - 1;
      tampered[lastByte] = tampered[lastByte]! ^ 1;
      await provider.putObject("backups", casKey, tampered, {
        contentType: "application/octet-stream",
      });
      await expect(backupDay("20261205", 1)).rejects.toThrow(/CAS ciphertext evidence/);
      expect(
        await verifyDailyBackup({ provider, dateKey: DATE_KEY, manifestPublicKey: publicKey }),
      ).toMatchObject({
        ok: false,
        reason: "cas_checksum_mismatch",
      });
    } finally {
      client.close();
      await rm(root, { force: true, recursive: true });
    }
  }, 20_000);
});

describe("manifest provenance", () => {
  it("signs and verifies the exact manifest bytes, rejecting any tamper", () => {
    const { privateKey, publicKey } = keyPair();
    const manifest = new TextEncoder().encode('{"dateKey":"20261203"}');
    const signature = signManifestBytes(manifest, privateKey);
    expect(verifyManifestBytes(manifest, signature, publicKey)).toBe(true);
    const tampered = new TextEncoder().encode('{"dateKey":"20261204"}');
    expect(verifyManifestBytes(tampered, signature, publicKey)).toBe(false);
    expect(verifyManifestBytes(manifest, signature, keyPair().publicKey)).toBe(false);
  });

  it("requires a valid detached signature in production before authorising cleanup", async () => {
    const root = await mkdtemp(join(tmpdir(), "powlshaw-signature-gate-"));
    const provider = new LocalStorageProvider(root, "test-secret");
    const artifact = Buffer.from("ciphertext-placeholder");
    const artifactName = `disaster-${DATE_KEY}.tar.zst.age`;
    const manifest = {
      format: "powlshaw-disaster-manifest",
      formatVersion: 1,
      dateKey: DATE_KEY,
      createdAt: "2026-12-03T00:00:00.000Z",
      databaseSha256: "0".repeat(64),
      databaseBytes: 10,
      tables: TABLE_NAMES.map((name) => ({ name, rows: 0 })),
      media: [],
      artifact: {
        name: artifactName,
        sha256: createHash("sha256").update(artifact).digest("hex"),
        bytes: artifact.byteLength,
        codec: "zstd",
        encrypted: true,
      },
    };
    const manifestBytes = new TextEncoder().encode(JSON.stringify(manifest));
    await provider.putObject("backups", `manifest-${DATE_KEY}.json`, manifestBytes, {
      contentType: "application/json",
    });
    await provider.putObject("backups", artifactName, new Uint8Array(artifact), {
      contentType: "application/octet-stream",
    });

    vi.stubEnv("NODE_ENV", "production");
    const missing = await verifyDailyBackup({ provider, dateKey: DATE_KEY });
    expect(missing.ok).toBe(false);
    expect(missing.reason).toBe("manifest_signature_missing");

    const trusted = keyPair();
    const attacker = keyPair();
    vi.stubEnv("BACKUP_MANIFEST_PUBLIC_KEY", trusted.publicKey);
    await provider.putObject(
      "backups",
      `manifest-${DATE_KEY}.json.sig`,
      new Uint8Array(Buffer.from(signManifestBytes(manifestBytes, attacker.privateKey), "utf8")),
      { contentType: "application/octet-stream" },
    );
    const invalid = await verifyDailyBackup({ provider, dateKey: DATE_KEY });
    expect(invalid.ok).toBe(false);
    expect(invalid.reason).toBe("manifest_signature_invalid");

    await provider.putObject(
      "backups",
      `manifest-${DATE_KEY}.json.sig`,
      new Uint8Array(Buffer.from(signManifestBytes(manifestBytes, trusted.privateKey), "utf8")),
      { contentType: "application/octet-stream" },
    );
    const verified = await verifyDailyBackup({ provider, dateKey: DATE_KEY });
    expect(verified.ok).toBe(true);
    expect(verified.reason).toBe("verified");
  });

  it("compares SQLite and ISO snapshot timestamps on the same UTC scale", async () => {
    const root = await mkdtemp(join(tmpdir(), "powlshaw-snapshot-"));
    const provider = new LocalStorageProvider(root, "test-secret");
    const artifact = Buffer.from("ciphertext-placeholder");
    const artifactName = `disaster-${DATE_KEY}.tar.zst.age`;
    const manifest = {
      format: "powlshaw-disaster-manifest",
      formatVersion: 1,
      dateKey: DATE_KEY,
      createdAt: "2026-12-03T00:00:00.000Z",
      databaseSha256: "0".repeat(64),
      databaseBytes: 10,
      tables: TABLE_NAMES.map((name) => ({ name, rows: 0 })),
      media: [],
      artifact: {
        name: artifactName,
        sha256: createHash("sha256").update(artifact).digest("hex"),
        bytes: artifact.byteLength,
        codec: "zstd",
        encrypted: true,
      },
    };
    await provider.putObject(
      "backups",
      `manifest-${DATE_KEY}.json`,
      new TextEncoder().encode(JSON.stringify(manifest)),
      { contentType: "application/json" },
    );
    await provider.putObject("backups", artifactName, new Uint8Array(artifact), {
      contentType: "application/octet-stream",
    });

    const later = await verifyDailyBackup({
      provider,
      dateKey: DATE_KEY,
      expectation: {
        media: [{ storageKey: "media/late.epub", createdAt: "2026-12-03 00:00:01" }],
      },
    });
    expect(later.ok).toBe(true);

    const sameInstant = await verifyDailyBackup({
      provider,
      dateKey: DATE_KEY,
      expectation: {
        media: [{ storageKey: "media/same.epub", createdAt: "2026-12-03 00:00:00" }],
      },
    });
    expect(sameInstant.ok).toBe(false);
    expect(sameInstant.reason).toBe("manifest_snapshot_mismatch");
  });

  it.each(["production", "test"] as const)(
    "requires explicit cleanup opt-in in cloud %s",
    async (nodeEnv) => {
      vi.stubEnv("NODE_ENV", nodeEnv);
      vi.stubEnv("R2_ENDPOINT", "https://preview.r2.example.invalid");
      vi.stubEnv("CLEANUP_SECRET", "cleanup-secret");
      vi.stubEnv("CLEANUP_ENABLED", "");
      const response = await cleanupRoute(
        new Request("http://localhost/api/internal/cleanup-expired", {
          method: "POST",
          headers: { authorization: "Bearer cleanup-secret" },
        }),
      );
      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toMatchObject({ error: "cleanup_disabled" });
    },
  );
});

describe("deployment and upload guardrails", () => {
  it("does not fall back to local storage when preview R2 is incomplete", async () => {
    vi.stubEnv("R2_ENDPOINT", "https://preview.r2.example.invalid");
    vi.stubEnv("R2_BUCKET_BACKUPS", "");
    expect(() => getStorageProvider()).toThrow("storage_not_configured");
    const url = "https://preview.example.invalid/api/internal/local-r2/media/object.webp";
    const context = { params: Promise.resolve({ bucket: "media", key: ["object.webp"] }) };
    expect((await localMedia(new Request(url), context)).status).toBe(404);
    expect((await localPut(new Request(url, { method: "PUT" }), context)).status).toBe(404);
  });

  it("requires an independent R2 verifier credential without requiring a backup write key", () => {
    const env: NodeJS.ProcessEnv = {
      NODE_ENV: "test",
      R2_ENDPOINT: "https://preview.r2.example.invalid",
      R2_BUCKET_STAGING: "staging",
      R2_BUCKET_MEDIA: "media",
      R2_BUCKET_BACKUPS: "backups",
      R2_STAGING_ACCESS_KEY_ID: "staging-key",
      R2_STAGING_SECRET_ACCESS_KEY: "staging-secret",
      R2_MEDIA_ACCESS_KEY_ID: "media-key",
      R2_MEDIA_SECRET_ACCESS_KEY: "media-secret",
      R2_BACKUPS_READONLY_SECRET_ACCESS_KEY: "reader-secret",
    };
    expect(r2BackupReadConfigFromEnv(env)).toBeNull();
    expect(
      r2BackupReadConfigFromEnv({ ...env, R2_BACKUPS_READONLY_ACCESS_KEY_ID: "media-key" }),
    ).toBeNull();
    const readOnly = { ...env, R2_BACKUPS_READONLY_ACCESS_KEY_ID: "backup-reader" };
    expect(r2ConfigFromEnv(readOnly)).not.toBeNull();
    expect(r2BackupReadConfigFromEnv(readOnly)?.buckets.backups).toMatchObject({
      credentials: { accessKeyId: "backup-reader" },
    });
  });

  it("atomically limits concurrent presign requests per authenticated account and resets after expiry", async () => {
    const db = await createMemoryDatabase();
    vi.mocked(uploadDatabase).mockResolvedValue(db);
    try {
      await migrate(db.client);
      await db.client.execute(
        "INSERT INTO users (id, username, password_hash, role, status, created_at) VALUES ('limited','limited','x','member','active','2026-01-01')",
      );
      await db.client.execute({
        sql: "INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) VALUES ('session','limited',?,'2099-01-01T00:00:00.000Z','2026-01-01')",
        args: [hashSessionToken("fixture-token")],
      });
      await db.client.execute(
        "INSERT INTO action_rate_limits (scope_key, action_type, hit_count, window_started_at, expires_at, updated_at) VALUES ('upload_presign:limited','upload_presign',29,'2026-01-01','2099-01-01','2026-01-01')",
      );
      const request = () =>
        presignUpload(
          new Request("https://example.invalid/api/desk/uploads/presign", {
            method: "POST",
            headers: { cookie: "ps_session=fixture-token" },
            body: "{}",
          }),
        );
      // Only one request has enough quota to reach body validation (400).
      const concurrent = await Promise.all([request(), request(), request()]);
      expect(concurrent.map((response) => response.status).sort()).toEqual([400, 429, 429]);
      await db.client.execute("UPDATE action_rate_limits SET expires_at = '2000-01-01'");
      expect((await request()).status).toBe(400);
      expect(
        (await db.client.execute("SELECT hit_count FROM action_rate_limits")).rows[0]?.[
          "hit_count"
        ],
      ).toBe(1);
    } finally {
      db.client.close();
      vi.mocked(uploadDatabase).mockReset();
    }
  });
});
