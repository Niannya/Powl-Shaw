#!/usr/bin/env node
import { getDatabase } from "../../../packages/db/src/client";
import { cleanupEnabled, runCleanupExpired } from "../src/server/backup/cleanup";
import { getBackupReadProvider, getStorageProvider } from "../src/server/storage";

function readArg(name: string): string | undefined {
  const index = process.argv.indexOf("--" + name);
  if (index < 0) return undefined;
  return process.argv[index + 1];
}

async function main(): Promise<void> {
  const provider = getStorageProvider();
  if (!cleanupEnabled(provider)) throw new Error("cleanup_disabled");
  const gateProvider = getBackupReadProvider();
  const { client } = await getDatabase();
  const result = await runCleanupExpired({
    client,
    provider,
    gateProvider,
    ...(readArg("date") ? { dateKey: readArg("date") as string } : {}),
  });
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
