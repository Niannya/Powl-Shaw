import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  r2BackupReadConfigFromEnv,
  r2ConfigFromEnv,
} from "../../../../../apps/web/src/server/storage/r2-storage";

const repoRoot = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../../../..");
const envExamplePath = resolve(repoRoot, "apps/web/.env.example");

function parseEnvExample(text: string): Record<string, string> {
  const parsed: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) continue;
    const separator = trimmed.indexOf("=");
    if (separator <= 0) continue;
    parsed[trimmed.slice(0, separator)] = trimmed.slice(separator + 1);
  }
  return parsed;
}

const documented = parseEnvExample(readFileSync(envExamplePath, "utf8"));

function productionEnv(): NodeJS.ProcessEnv {
  return {
    ...documented,
    NODE_ENV: "test",
    R2_ENDPOINT: "https://account.r2.cloudflarestorage.com",
    R2_BUCKET_STAGING: "powlshaw-staging",
    R2_BUCKET_MEDIA: "powlshaw-media",
    R2_BUCKET_BACKUPS: "powlshaw-backups",
    R2_STAGING_ACCESS_KEY_ID: "staging-id",
    R2_STAGING_SECRET_ACCESS_KEY: "staging-secret",
    R2_MEDIA_ACCESS_KEY_ID: "media-id",
    R2_MEDIA_SECRET_ACCESS_KEY: "media-secret",
    R2_BACKUPS_ACCESS_KEY_ID: "backups-write-id",
    R2_BACKUPS_SECRET_ACCESS_KEY: "backups-write-secret",
    R2_BACKUPS_READONLY_ACCESS_KEY_ID: "backups-readonly-id",
    R2_BACKUPS_READONLY_SECRET_ACCESS_KEY: "backups-readonly-secret",
  };
}

/**
 * Regression (P1-08/P1-09): .env.example advertised the V5 names
 * R2_STAGING_BUCKET / R2_MEDIA_BUCKET / R2_BACKUPS_BUCKET and
 * R2_BACKUPS_WRITE_*, none of which the runtime reads. A deployment that
 * filled in the documented file silently fell back to the local provider.
 */
describe("apps/web/.env.example deployment contract", () => {
  it("documents the bucket names read by r2ConfigFromEnv", () => {
    expect(documented).toMatchObject({
      R2_BUCKET_STAGING: "",
      R2_BUCKET_MEDIA: "",
      R2_BUCKET_BACKUPS: "",
    });
    expect(documented).not.toHaveProperty("R2_STAGING_BUCKET");
    expect(documented).not.toHaveProperty("R2_MEDIA_BUCKET");
    expect(documented).not.toHaveProperty("R2_BACKUPS_BUCKET");
  });

  it("documents the backups credential actually read by backup-disaster", () => {
    expect(documented).toMatchObject({
      R2_BACKUPS_ACCESS_KEY_ID: "",
      R2_BACKUPS_SECRET_ACCESS_KEY: "",
      R2_BACKUPS_READONLY_ACCESS_KEY_ID: "",
      R2_BACKUPS_READONLY_SECRET_ACCESS_KEY: "",
    });
    expect(documented).not.toHaveProperty("R2_BACKUPS_WRITE_ACCESS_KEY_ID");
    expect(documented).not.toHaveProperty("R2_BACKUPS_WRITE_SECRET_ACCESS_KEY");
  });

  it("documents the backup signing and cleanup gate switches", () => {
    expect(documented).toMatchObject({
      BACKUP_MANIFEST_SIGNING_KEY: "",
      BACKUP_MANIFEST_PUBLIC_KEY: "",
      CLEANUP_ENABLED: "",
      R2_ENDPOINT: "",
    });
  });

  it("produces a complete R2 config with the documented names", () => {
    const config = r2ConfigFromEnv(productionEnv());
    expect(config).not.toBeNull();
    expect(config?.endpoint).toBe("https://account.r2.cloudflarestorage.com");
    expect(config?.buckets.staging).toEqual({
      name: "powlshaw-staging",
      credentials: { accessKeyId: "staging-id", secretAccessKey: "staging-secret" },
    });
    expect(config?.buckets.backups).toEqual({
      name: "powlshaw-backups",
      credentials: { accessKeyId: "backups-write-id", secretAccessKey: "backups-write-secret" },
    });

    const read = r2BackupReadConfigFromEnv(productionEnv());
    expect(read?.buckets.backups).toEqual({
      name: "powlshaw-backups",
      credentials: {
        accessKeyId: "backups-readonly-id",
        secretAccessKey: "backups-readonly-secret",
      },
    });
  });

  it("still returns null when only the legacy bucket names are present", () => {
    const legacy = productionEnv();
    delete legacy["R2_BUCKET_STAGING"];
    delete legacy["R2_BUCKET_MEDIA"];
    delete legacy["R2_BUCKET_BACKUPS"];
    legacy["R2_STAGING_BUCKET"] = "powlshaw-staging";
    legacy["R2_MEDIA_BUCKET"] = "powlshaw-media";
    legacy["R2_BACKUPS_BUCKET"] = "powlshaw-backups";
    expect(r2ConfigFromEnv(legacy)).toBeNull();
  });
});
