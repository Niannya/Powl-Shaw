#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, readdir } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { createLibsqlClient } from "../../../packages/db/src/client";
import {
  backupArtifactStorageKey,
  backupDateKey,
  casFileName,
  dumpDatabase,
  manifestSignatureKey,
  sanitizeSovereignDump,
  verifyDailyBackup,
  writeSovereignArchive,
  type DisasterManifest,
} from "../src/server/backup/bundle";
import { LocalStorageProvider } from "../src/server/storage/local-storage";

function readArg(name: string): string | undefined {
  const index = process.argv.indexOf("--" + name);
  if (index < 0) return undefined;
  return process.argv[index + 1];
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function copyRemoteFile(remote: string, relativeKey: string, destRoot: string): boolean {
  const remoteBase = remote.replace(/\/+$/u, "");
  const target = join(destRoot, relativeKey);
  const result = spawnSync(
    "rclone",
    ["copyto", `${remoteBase}/${relativeKey}`, target, "--immutable", "--checksum"],
    { stdio: "inherit" },
  );
  if (result.error) throw new Error(`rclone copyto failed: ${result.error.message}`);
  return result.status === 0;
}

async function copyLocalFile(
  sourceRoot: string,
  relativeKey: string,
  destRoot: string,
): Promise<boolean> {
  const src = join(sourceRoot, relativeKey);
  const dst = join(destRoot, relativeKey);
  try {
    await mkdir(dirname(dst), { recursive: true });
    await copyFile(src, dst);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

async function syncReferencedBackupObjects(input: {
  dateKey: string;
  backupRoot: string;
  remote?: string;
  sourceDir?: string;
}): Promise<void> {
  const manifestKey = `manifest-${input.dateKey}.json`;
  const manifestPath = join(input.backupRoot, manifestKey);
  const resolvedRoot = resolve(input.backupRoot);
  const resolveContainedTarget = (key: string): string => {
    const target = resolve(resolvedRoot, key);
    if (target === resolvedRoot || !target.startsWith(resolvedRoot + sep)) {
      throw new Error(`unsafe backup object path: ${key}`);
    }
    return target;
  };
  const syncKey = async (key: string, required: boolean): Promise<void> => {
    const target = resolveContainedTarget(key);
    await mkdir(dirname(target), { recursive: true });
    const ok = input.remote
      ? copyRemoteFile(input.remote, key, resolvedRoot)
      : await copyLocalFile(resolve(input.sourceDir!), key, resolvedRoot);
    if (!ok && required) {
      throw new Error(`failed to sync backup object: ${key}`);
    }
  };

  if (input.sourceDir && !input.remote) {
    // Also support flat legacy local directories before parsing the manifest.
    const source = resolve(input.sourceDir);
    for (const name of await readdir(source)) {
      if (!name.includes(input.dateKey)) continue;
      await copyLocalFile(source, name, input.backupRoot);
    }
  }

  await syncKey(manifestKey, true);
  const manifestBytes = await readFile(manifestPath);
  const manifest = JSON.parse(manifestBytes.toString("utf8")) as DisasterManifest;
  const isImmutable = manifest.publication === "immutable-v1";

  if (manifest.artifact) {
    await syncKey(backupArtifactStorageKey(manifest.artifact, isImmutable), true);
  }
  const sigKey = manifestSignatureKey(
    input.dateKey,
    isImmutable ? sha256Hex(manifestBytes) : undefined,
  );
  await syncKey(sigKey, isImmutable);

  const casKeys = new Set<string>();
  for (const entry of manifest.media ?? []) {
    if (entry.casKey) {
      casKeys.add(`cas/${casFileName(entry.casKey)}`);
    }
  }
  for (const casKey of casKeys) {
    await syncKey(casKey, true);
  }
}

async function main(): Promise<void> {
  const dateKey = readArg("date") ?? backupDateKey();
  const dest = resolve(readArg("dest") ?? join(".local-backups", "sovereign"));
  const backupRoot = join(dest, "backups");
  await mkdir(backupRoot, { recursive: true });

  const remote = readArg("remote") ?? process.env["SOVEREIGN_RCLONE_REMOTE"];
  const sourceDir = readArg("source-dir");
  const explicitDatabaseUrl = readArg("database-url");
  const databaseUrl = explicitDatabaseUrl ?? process.env["TURSO_DATABASE_URL"];
  if (!remote && !sourceDir && !databaseUrl) {
    throw new Error("provide --remote <rclone:path>, --source-dir <dir> or --database-url <url>");
  }

  const summary: Record<string, unknown> = { dateKey, dest };

  if (remote || sourceDir) {
    await syncReferencedBackupObjects({
      dateKey,
      backupRoot,
      ...(remote ? { remote } : {}),
      ...(sourceDir ? { sourceDir } : {}),
    });
    const provider = new LocalStorageProvider(dest);
    const gate = await verifyDailyBackup({ provider, dateKey });
    summary["backup"] = {
      ok: gate.ok,
      reason: gate.reason,
      artifact: gate.artifactKey,
      manifest: gate.manifestKey,
    };
    if (!gate.ok) process.exitCode = 1;
  }

  if (databaseUrl) {
    const useEnvToken =
      explicitDatabaseUrl === undefined ||
      explicitDatabaseUrl === process.env["TURSO_DATABASE_URL"];
    const authToken = useEnvToken
      ? (process.env["TURSO_READONLY_AUTH_TOKEN"] ?? process.env["TURSO_AUTH_TOKEN"])
      : undefined;
    const client = createLibsqlClient({
      url: databaseUrl,
      ...(authToken ? { authToken } : {}),
    });
    try {
      const dump = await dumpDatabase(client);
      const archive = sanitizeSovereignDump(dump, dateKey);
      const written = await writeSovereignArchive(archive, dest);
      summary["sovereign"] = {
        path: written.path,
        sha256: written.sha256,
        bytes: written.bytes,
        tables: archive.tables.length,
        rows: archive.tables.reduce((total, table) => total + table.rows.length, 0),
      };
    } finally {
      client.close();
    }
  }

  console.log(JSON.stringify({ ok: process.exitCode !== 1, ...summary }, null, 2));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
