import { LocalStorageProvider } from "./local-storage";
import { r2BackupReadConfigFromEnv, r2ConfigFromEnv, R2StorageProvider } from "./r2-storage";
import type { StorageProvider } from "./types";

export * from "./types";
export { LocalStorageProvider, DEFAULT_LOCAL_STORAGE_ROOT } from "./local-storage";
export { R2StorageProvider, r2ConfigFromEnv, r2BackupReadConfigFromEnv } from "./r2-storage";

let shared: StorageProvider | undefined;
let backupRead: StorageProvider | undefined;

export function localStorageAllowed(): boolean {
  return process.env["NODE_ENV"] !== "production" && !process.env["R2_ENDPOINT"];
}

/** 01 §3.2 — only local development may use the three-bucket simulator. */
export function getStorageProvider(): StorageProvider {
  if (shared) return shared;
  const config = r2ConfigFromEnv();
  if (!config && !localStorageAllowed()) throw new Error("storage_not_configured");
  shared = config ? new R2StorageProvider(config) : new LocalStorageProvider();
  return shared;
}

/**
 * 01 §3.2 / R8 — the cleanup gate reads backups with a read-only credential so
 * the token that purges data can never fabricate the evidence it consumes.
 */
export function getBackupReadProvider(): StorageProvider {
  if (backupRead) return backupRead;
  const config = r2BackupReadConfigFromEnv();
  if (config) {
    backupRead = new R2StorageProvider(config);
    return backupRead;
  }
  if (
    process.env["NODE_ENV"] === "production" ||
    process.env["R2_ENDPOINT"] ||
    getStorageProvider().mode === "r2"
  ) {
    // 01 §3.2 / R8 — without a dedicated read-only backups credential the gate
    // cannot produce independent evidence, so cleanup stays disabled.
    throw new Error("backup_read_credentials_required");
  }
  // Local/new tests: the read-only deployment override does not exist, so the
  // gate reads the same store as the app. Never cache this fallback — callers
  // swap the shared provider between test cases.
  return getStorageProvider();
}

export function setStorageProvider(provider: StorageProvider | undefined): void {
  shared = provider;
}

export function setBackupReadProvider(provider: StorageProvider | undefined): void {
  backupRead = provider;
}
