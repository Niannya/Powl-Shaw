#!/usr/bin/env node
import { mkdir, mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { readEncryptedArtifact } from "../src/server/backup/archive";
import { restoreDisasterBundle } from "../src/server/backup/bundle";

function readArg(name: string): string | undefined {
  const index = process.argv.indexOf("--" + name);
  if (index < 0) return undefined;
  return process.argv[index + 1];
}

async function readIdentity(): Promise<string> {
  const direct = readArg("identity") ?? process.env["AGE_SECRET_KEY"];
  if (direct && /age-secret-key-/i.test(direct)) return direct;
  const file = readArg("identity-file") ?? process.env["AGE_SECRET_KEY_FILE"] ?? direct;
  if (file) return readFile(resolve(file), "utf8");
  throw new Error(
    "--identity, --identity-file or AGE_SECRET_KEY is required with --artifact or --cas-dir",
  );
}

async function main(): Promise<void> {
  const artifactArg = readArg("artifact");
  const bundleDirArg = readArg("bundle-dir");
  const casDirArg = readArg("cas-dir");
  if (!artifactArg && !bundleDirArg) throw new Error("--bundle-dir or --artifact is required");
  const identity = artifactArg || casDirArg ? await readIdentity() : undefined;
  const workDir = resolve(
    readArg("work-dir") ?? (await mkdtemp(join(tmpdir(), "powlshaw-restore-"))),
  );
  await mkdir(workDir, { recursive: true });

  let bundleDir: string;
  let artifactInfo: { bytes: number; sha256: string } | null = null;
  if (artifactArg) {
    bundleDir = join(workDir, "decrypted-bundle");
    artifactInfo = await readEncryptedArtifact({
      artifactPath: resolve(artifactArg),
      identity: identity!,
      targetDir: bundleDir,
    });
  } else {
    bundleDir = resolve(bundleDirArg!);
  }

  const databaseUrl =
    readArg("database-url") ?? "file:" + join(workDir, "restore.db").replaceAll("\\", "/");
  const mediaDir = resolve(readArg("media-dir") ?? join(workDir, "media"));
  const casDir = casDirArg ? resolve(casDirArg) : undefined;
  const report = await restoreDisasterBundle({
    bundleDir,
    databaseUrl,
    mediaDir,
    cleanMediaDir: process.argv.includes("--clean"),
    ...(identity ? { identity } : {}),
    ...(casDir ? { casDir } : {}),
  });
  console.log(
    JSON.stringify(
      {
        ...report,
        workDir,
        databaseUrl,
        mediaDir,
        ...(casDir ? { casDir } : {}),
        ...(artifactInfo ? { artifact: artifactInfo } : {}),
      },
      null,
      2,
    ),
  );
  if (!report.ok) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
