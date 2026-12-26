#!/usr/bin/env node
import { constants as bufferConstants } from "node:buffer";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { createLibsqlClient } from "../../../packages/db/src/client";
import { R2StorageProvider, r2ConfigFromEnv } from "../src/server/storage";
import { writeEncryptedArtifact } from "../src/server/backup/archive";
import {
  backupDateKey,
  finalizeManifest,
  backupArtifactName,
  manifestPublicKey,
  manifestSignatureKey,
  materializeCasPool,
  publishImmutableBackup,
  signManifestBytes,
  verifyDailyBackup,
  writeDisasterBundle,
  type BackupArtifact,
} from "../src/server/backup/bundle";

interface Args {
  databaseUrl: string;
  authToken: string | undefined;
  bundleDir: string;
  mediaDir: string;
  mediaSource: "r2" | "local";
  dateKey: string;
  recipient: string;
  artifactPath: string;
  casDir: string;
}

function readArg(name: string): string | undefined {
  const index = process.argv.indexOf("--" + name);
  if (index < 0) return undefined;
  return process.argv[index + 1];
}

async function readRecipient(): Promise<string> {
  const value = readArg("recipient") ?? process.env["AGE_PUBLIC_KEY"];
  if (!value || value.trim().length === 0) {
    throw new Error(
      "AGE_PUBLIC_KEY (or --recipient) is required: daily backups must be age-encrypted",
    );
  }
  const trimmed = value.trim();
  if (/^age1/i.test(trimmed)) return trimmed;
  const text = await readFile(resolve(trimmed), "utf8");
  for (const line of text.split(/\r?\n/)) {
    const candidate = line.trim();
    if (/^age1/i.test(candidate)) return candidate;
  }
  throw new Error("no age1 recipient found in " + trimmed);
}

async function resolveArgs(): Promise<Args> {
  const dateKey = readArg("date") ?? backupDateKey();
  const bundleDir = resolve(readArg("bundle-dir") ?? join(".local-backups", "bundles", dateKey));
  // Keep the encrypted artifact beside the date's staging directory.
  const artifactPath = resolve(
    readArg("artifact") ?? join(bundleDir, "..", `disaster-${dateKey}.tar.zst.age`),
  );
  const mediaSource = (readArg("media-source") ??
    (r2ConfigFromEnv() ? "r2" : "local")) as Args["mediaSource"];
  if (mediaSource !== "r2" && mediaSource !== "local") {
    throw new Error("--media-source must be r2 or local");
  }
  return {
    databaseUrl:
      readArg("database-url") ?? process.env["TURSO_DATABASE_URL"] ?? "file:.local-data/local.db",
    authToken: readArg("auth-token") ?? process.env["TURSO_AUTH_TOKEN"],
    bundleDir,
    mediaDir: resolve(readArg("media-dir") ?? join(".local-storage", "media")),
    mediaSource,
    dateKey,
    recipient: await readRecipient(),
    artifactPath,
    casDir: resolve(readArg("cas-dir") ?? join(bundleDir, "..", "cas")),
  };
}

async function main(): Promise<void> {
  const args = await resolveArgs();
  const publish = process.argv.includes("--publish-r2");
  const signingKey = process.env["BACKUP_MANIFEST_SIGNING_KEY"];
  if (!signingKey && (publish || process.env["NODE_ENV"] === "production")) {
    throw new Error("BACKUP_MANIFEST_SIGNING_KEY is required for production backups");
  }
  const r2 = args.mediaSource === "r2" ? r2ConfigFromEnv() : null;
  if (args.mediaSource === "r2" && !r2) {
    throw new Error("--media-source r2 requires all R2_* environment variables");
  }
  const provider = r2 ? new R2StorageProvider(r2) : null;
  const casHmacKey = process.env["BACKUP_CAS_HMAC_KEY"];
  if (
    publish &&
    (!provider ||
      !casHmacKey ||
      !process.env["R2_BACKUPS_ACCESS_KEY_ID"] ||
      !process.env["R2_BACKUPS_SECRET_ACCESS_KEY"] ||
      basename(args.artifactPath) !== backupArtifactName(args.dateKey))
  ) {
    throw new Error(
      "--publish-r2 requires the R2 media source, dedicated backup credentials, CAS HMAC key and daily artifact name",
    );
  }
  if (!/^\d{8}$/u.test(args.dateKey)) throw new Error("--date must be YYYYMMDD");
  const remote = publish && provider && signingKey ? { store: provider, signingKey } : undefined;
  const manifestKey = `manifest-${args.dateKey}.json`;
  const publicKey = remote ? manifestPublicKey(remote.signingKey) : undefined;
  async function verifyPublished() {
    if (!provider || !publicKey) throw new Error("missing publication verifier configuration");
    const result = await verifyDailyBackup({
      provider,
      dateKey: args.dateKey,
      manifestPublicKey: publicKey,
    });
    if (!result.ok) throw new Error(`R2 daily backup failed verification: ${result.reason}`);
    return result;
  }
  if (remote && (await remote.store.read(manifestKey))) {
    const verified = await verifyPublished();
    console.log(
      JSON.stringify({
        ok: true,
        dateKey: args.dateKey,
        alreadyPublished: true,
        sha256: verified.artifactSha256,
      }),
    );
    return;
  }
  const recipientFingerprint = createHash("sha256").update(args.recipient).digest("hex");
  // Old CAS objects had no authenticated binding. Keep them readable, but do
  // not try to adopt them into the new immutable pool.
  const casKeyNamespace = remote
    ? `immutable-v1:${recipientFingerprint}:${publicKey}`
    : recipientFingerprint.slice(0, 16);
  const officialAge = (bytes: Uint8Array, recipient: string) =>
    execFileSync("age", ["-r", recipient], { input: bytes, maxBuffer: bufferConstants.MAX_LENGTH });
  const officialZstd = (bytes: Uint8Array) =>
    execFileSync("zstd", ["-19", "-q", "-c"], {
      input: bytes,
      maxBuffer: bufferConstants.MAX_LENGTH,
    });
  await mkdir(args.bundleDir, { recursive: true });
  // A readonly Turso credential must not run the app connection's PRAGMA writes.
  const client = createLibsqlClient({
    url: args.databaseUrl,
    ...(args.authToken ? { authToken: args.authToken } : {}),
  });
  try {
    const written = await writeDisasterBundle({
      client,
      bundleDir: args.bundleDir,
      dateKey: args.dateKey,
      casKeyNamespace,
      ...(provider
        ? { mediaSource: { get: (key: string) => provider.getObject("media", key) } }
        : { mediaDir: args.mediaDir }),
    });
    const cas = await materializeCasPool({
      bundleDir: args.bundleDir,
      casDir: args.casDir,
      manifest: written.manifest,
      recipient: args.recipient,
      ...(remote ? { remote, encrypt: officialAge } : {}),
    });
    const encrypted = await writeEncryptedArtifact({
      bundleDir: args.bundleDir,
      artifactPath: args.artifactPath,
      recipient: args.recipient,
      ...(remote
        ? { manifestAndDatabaseOnly: true, encrypt: officialAge, compress: officialZstd }
        : {}),
    });
    const artifact: BackupArtifact = {
      name: basename(args.artifactPath),
      sha256: encrypted.sha256,
      bytes: encrypted.bytes,
      codec: "zstd",
      encrypted: true,
    };
    const manifestPath = join(args.bundleDir, "manifest.json");
    const manifest = await finalizeManifest(
      manifestPath,
      artifact,
      remote ? "immutable-v1" : undefined,
    );
    if (signingKey) {
      const manifestBytes = await readFile(manifestPath);
      const signature = signManifestBytes(manifestBytes, signingKey);
      await writeFile(join(args.bundleDir, manifestSignatureKey(args.dateKey)), signature, "utf8");
      if (remote) {
        await publishImmutableBackup({
          ...remote,
          manifestBytes,
          artifactBytes: await readFile(args.artifactPath),
        });
        const verified = await verifyPublished();
        if (verified.artifactSha256 !== artifact.sha256) {
          console.log(
            JSON.stringify({
              ok: true,
              dateKey: args.dateKey,
              alreadyPublished: true,
              sha256: verified.artifactSha256,
            }),
          );
          return;
        }
      }
    }
    console.log(
      JSON.stringify(
        {
          ok: true,
          dateKey: args.dateKey,
          bundleDir: args.bundleDir,
          mediaSource: args.mediaSource,
          tables: manifest.tables.length,
          media: manifest.media.length,
          artifact: artifact.name,
          artifactBytes: artifact.bytes,
          casDir: args.casDir,
          casObjects: cas.objects,
          casBytes: cas.bytes,
          sha256: artifact.sha256,
          codec: artifact.codec,
          encrypted: artifact.encrypted,
          signed: Boolean(signingKey),
          published: Boolean(remote),
        },
        null,
        2,
      ),
    );
  } finally {
    client.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
