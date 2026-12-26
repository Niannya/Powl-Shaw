import type { LibsqlClient } from "../../../../../packages/db/src/client";
import type { StorageProvider } from "../storage/types";
import { pruneExpiredCodes } from "../mobile/session";
import { pruneExpiredMobileReceipts, pruneMobileChanges } from "../mobile/sync";
import { runUploadJobGc } from "../uploads/gc";
import {
  backupDateKey,
  type BackupExpectation,
  type BackupGateResult,
  verifyDailyBackup,
} from "./bundle";

export interface CleanupResult {
  ok: boolean;
  gate: BackupGateResult;
  /** When the daily backup gate passed; null when it did not. */
  verifiedAt: string | null;
  /** When every deletion (including object removal) finished; null on partial failure. */
  completedAt: string | null;
  deleted: Record<string, number>;
  batches: number;
  errors: string[];
}

export interface CleanupInput {
  client: LibsqlClient;
  provider: StorageProvider;
  /** Read-only backups credential; defaults to `provider` for local/legacy setups. */
  gateProvider?: StorageProvider;
  now?: Date;
  batchSize?: number;
  /** Injectable for tests; defaults to 01 §R8 daily Beijing date. */
  dateKey?: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_BATCH_LOOPS = 200;

function isoFrom(now: Date, ageMs = 0): string {
  return new Date(now.getTime() - ageMs).toISOString();
}

/**
 * The gate's independent ground truth: live media objects and when they were
 * created. Row counts are deliberately not compared — legitimate writes
 * between the backup and the cleanup must not invalidate a sound backup — but
 * every object that existed at snapshot time must be in the sealed manifest.
 */
async function snapshotExpectation(client: LibsqlClient): Promise<BackupExpectation> {
  const media = await client.execute({
    sql: "SELECT storage_key, created_at FROM media_assets WHERE status <> 'deleted'",
    args: [],
  });
  return {
    media: media.rows
      .map((row) => ({
        storageKey: String(row["storage_key"] ?? ""),
        createdAt: String(row["created_at"] ?? ""),
      }))
      .filter((entry) => entry.storageKey.length > 0 && entry.createdAt.length > 0),
  };
}

async function deleteBatched(
  client: LibsqlClient,
  table: string,
  where: string,
  args: Array<string | number>,
  batchSize: number,
): Promise<{ deleted: number; batches: number }> {
  if (!/^[a-z_]+$/.test(table)) throw new Error(`unsafe cleanup table: ${table}`);
  let deleted = 0;
  let batches = 0;
  const sql = `DELETE FROM "${table}" WHERE rowid IN (SELECT rowid FROM "${table}" WHERE ${where} LIMIT ?)`;
  for (let index = 0; index < MAX_BATCH_LOOPS; index += 1) {
    const result = await client.execute({ sql, args: [...args, batchSize] });
    const affected = result.rowsAffected;
    deleted += affected;
    batches += 1;
    if (affected < batchSize) break;
  }
  return { deleted, batches };
}

async function pruneStagedMedia(
  client: LibsqlClient,
  provider: StorageProvider,
  cutoff: string,
  batchSize: number,
): Promise<{ deleted: number; batches: number; objectErrors: number }> {
  let deleted = 0;
  let batches = 0;
  let objectErrors = 0;
  for (let index = 0; index < MAX_BATCH_LOOPS; index += 1) {
    const pending = await client.execute({
      sql: "SELECT id, storage_key FROM media_assets WHERE status = 'staged' AND created_at < ? LIMIT ?",
      args: [cutoff, batchSize],
    });
    if (pending.rows.length === 0) break;
    const ids: string[] = [];
    for (const row of pending.rows) {
      const storageKey = String(row["storage_key"]);
      try {
        // Both providers already treat a missing key as a successful DELETE.
        // A failed DELETE is never proof of absence (HEAD may be unavailable too).
        await provider.deleteObject("media", storageKey);
        ids.push(String(row["id"]));
      } catch {
        // Keep the only pointer to a blob that may still exist for the next run.
        objectErrors += 1;
      }
    }
    batches += 1;
    if (!ids.length) break;
    const placeholders = ids.map(() => "?").join(", ");
    const result = await client.execute({
      sql: `DELETE FROM media_assets WHERE status='staged' AND created_at < ? AND id IN (${placeholders})`,
      args: [cutoff, ...ids],
    });
    deleted += result.rowsAffected;
    if (!result.rowsAffected) break;
    if (pending.rows.length < batchSize) break;
  }
  return { deleted, batches, objectErrors };
}

// Visit at most 64 recipients per run. Each lookup skips the previous user's
// entire index range, even if that account has a very large unread inbox.
async function pruneReadNotificationCap(client: LibsqlClient, batchSize: number, now: Date) {
  const recipients = await client.execute(`
    WITH RECURSIVE page(id) AS (
      SELECT COALESCE((SELECT json_extract(value_json,'$') FROM site_settings
                       WHERE key='cleanup.notification_cursor'), '')
      UNION ALL
      SELECT (SELECT recipient_user_id FROM notifications
               WHERE recipient_user_id > page.id ORDER BY recipient_user_id LIMIT 1)
        FROM page WHERE id IS NOT NULL LIMIT 66
    )
    SELECT id FROM page WHERE id IS NOT NULL ORDER BY id LIMIT 65 OFFSET 1`);
  const ids = recipients.rows.slice(0, 64).map((row) => String(row["id"]));
  let cursor = recipients.rows.length > 64 ? ids.at(-1)! : "";
  let deleted = 0;
  if (ids.length) {
    const result = await client.execute({
      sql: `DELETE FROM notifications WHERE rowid IN (
              SELECT rowid FROM (
                SELECT rowid, row_number() OVER (
                  PARTITION BY recipient_user_id ORDER BY created_at DESC, id DESC
                ) AS rn FROM notifications INDEXED BY idx_notifications_user_created
                WHERE recipient_user_id IN (SELECT value FROM json_each(?)) AND read_at IS NOT NULL
              ) WHERE rn > 1000 LIMIT ?
            ) RETURNING recipient_user_id`,
      args: [JSON.stringify(ids), batchSize],
    });
    deleted = result.rows.length;
    if (deleted === batchSize) {
      const touched = new Set(result.rows.map((row) => String(row["recipient_user_id"])));
      const last = ids.findLast((id) => touched.has(id))!;
      if (last !== ids.at(-1)) cursor = last;
    }
  }
  await client.execute({
    sql: `INSERT INTO site_settings(key,value_json,updated_at) VALUES('cleanup.notification_cursor',?,?)
          ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at`,
    args: [JSON.stringify(cursor), now.toISOString()],
  });
  return deleted;
}

/**
 * 01 §R8 — the cleanup job is only allowed to run after the day's disaster
 * backup has been independently verified from the backups bucket.
 */
export function cleanupEnabled(provider?: Pick<StorageProvider, "mode">): boolean {
  return (
    process.env["CLEANUP_ENABLED"] === "1" ||
    (provider?.mode !== "r2" &&
      !process.env["R2_ENDPOINT"] &&
      process.env["NODE_ENV"] !== "production")
  );
}

export async function runCleanupExpired(input: CleanupInput): Promise<CleanupResult> {
  if (!cleanupEnabled(input.provider)) throw new Error("cleanup_disabled");
  if (
    input.provider.mode === "r2" &&
    (input.gateProvider?.mode !== "r2" || input.gateProvider === input.provider)
  ) {
    throw new Error("backup_read_credentials_required");
  }
  const now = input.now ?? new Date();
  const today = backupDateKey(now);
  if (
    input.dateKey &&
    input.dateKey !== today &&
    (input.provider.mode === "r2" ||
      process.env["NODE_ENV"] === "production" ||
      process.env["R2_ENDPOINT"])
  ) {
    throw new Error("cleanup_requires_same_day_backup");
  }
  const batchSize = Math.max(1, Math.min(500, Math.trunc(input.batchSize ?? 500) || 500));
  const expectation = await snapshotExpectation(input.client);
  const gate = await verifyDailyBackup({
    provider: input.gateProvider ?? input.provider,
    dateKey: input.dateKey ?? today,
    expectation,
  });
  const empty: Record<string, number> = {};
  if (!gate.ok) {
    return {
      ok: false,
      gate,
      verifiedAt: null,
      completedAt: null,
      deleted: empty,
      batches: 0,
      errors: [gate.reason],
    };
  }

  const verifiedAt = now.toISOString();
  const deleted: Record<string, number> = {};
  deleted["mobile_session_codes"] = await pruneExpiredCodes(input.client, now);
  const receipts = await pruneExpiredMobileReceipts(input.client, now, {
    maxBatches: 16,
    maxMs: 5000,
  });
  deleted["mobile_mutation_receipts"] = receipts.deleted;
  deleted["mobile_changes"] = await pruneMobileChanges(input.client, now);
  await input.client.execute({
    sql: `INSERT INTO site_settings(key,value_json,updated_at) VALUES('cleanup.mobile_receipts',?,?)
          ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at`,
    args: [JSON.stringify(receipts), verifiedAt],
  });
  let batches = 2 + receipts.batches;

  const sessions = await deleteBatched(
    input.client,
    "sessions",
    "expires_at < ?",
    [isoFrom(now)],
    batchSize,
  );
  deleted["sessions"] = sessions.deleted;
  batches += sessions.batches;

  const invites = await deleteBatched(
    input.client,
    "invite_codes",
    "used_count >= max_uses OR (expires_at IS NOT NULL AND expires_at < ?)",
    [isoFrom(now)],
    batchSize,
  );
  deleted["invite_codes"] = invites.deleted;
  batches += invites.batches;

  deleted["reset_tokens"] = 0;
  let lastUser = "";
  for (let batch = 0; batch < MAX_BATCH_LOOPS; batch++) {
    const reset = await input.client.execute({
      sql: `UPDATE users SET reset_token_hash=NULL, reset_expires_at=NULL
            WHERE id IN (SELECT id FROM users WHERE id > ? AND reset_expires_at < ? ORDER BY id LIMIT ?)
            RETURNING id`,
      args: [lastUser, isoFrom(now), batchSize],
    });
    batches++;
    // The local libSQL driver reports zero rowsAffected on RETURNING statements.
    deleted["reset_tokens"] += reset.rows.length;
    if (reset.rows.length < batchSize) break;
    lastUser = reset.rows
      .map((row) => String(row["id"]))
      .sort()
      .at(-1)!;
  }

  const authLimits = await deleteBatched(
    input.client,
    "auth_rate_limits",
    "updated_at < ?",
    [isoFrom(now, DAY_MS)],
    batchSize,
  );
  deleted["auth_rate_limits"] = authLimits.deleted;
  batches += authLimits.batches;

  const actionLimits = await deleteBatched(
    input.client,
    "action_rate_limits",
    "expires_at < ?",
    [isoFrom(now)],
    batchSize,
  );
  deleted["action_rate_limits"] = actionLimits.deleted;
  batches += actionLimits.batches;

  const readOld = await deleteBatched(
    input.client,
    "notifications",
    "read_at IS NOT NULL AND read_at < ?",
    [isoFrom(now, 180 * DAY_MS)],
    batchSize,
  );
  deleted["notifications_read_180d"] = readOld.deleted;
  batches += readOld.batches;

  deleted["notifications_read_cap"] = await pruneReadNotificationCap(input.client, batchSize, now);
  batches++;

  const unreadOld = await deleteBatched(
    input.client,
    "notifications",
    "read_at IS NULL AND created_at < ?",
    [isoFrom(now, 365 * DAY_MS)],
    batchSize,
  );
  deleted["notifications_unread_365d"] = unreadOld.deleted;
  batches += unreadOld.batches;

  const staged = await pruneStagedMedia(
    input.client,
    input.provider,
    isoFrom(now, 7 * DAY_MS),
    batchSize,
  );
  deleted["media_assets_staged"] = staged.deleted;
  deleted["media_objects_staged"] = staged.deleted;
  batches += staged.batches;

  // 01 §R8 platform extension — reclaim abandoned presigned uploads. The row
  // TTL is 1h while the presigned PUT only lives 15min, so an expired
  // `pending_upload` can never be committed. Runs before the completion marker
  // so a failed R2 delete is retried by the next pass instead of being hidden
  // behind an already-written `backup.last_verified_at`.
  const uploads = await runUploadJobGc({
    client: input.client,
    provider: input.provider,
    now,
    batchSize,
  });
  deleted["upload_jobs_expired"] = uploads.deletedJobs;
  deleted["upload_staging_objects_deleted"] = uploads.deletedObjects;
  batches += uploads.batches;

  const objectErrors = staged.objectErrors + uploads.objectErrors;
  const completedAt = new Date().toISOString();
  if (objectErrors > 0) {
    // 01 §R8 — a verified backup only authorises a *complete* purge. Leave the
    // "last verified" marker untouched so the next run retries the leftovers.
    await input.client.execute({
      sql: `INSERT INTO site_settings (key, value_json, updated_by_id, updated_at)
            VALUES ('cleanup.last_failed_at', ?, NULL, ?)
            ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      args: [JSON.stringify(completedAt), completedAt],
    });
    return {
      ok: false,
      gate,
      verifiedAt,
      completedAt: null,
      deleted,
      batches,
      errors: [
        `${objectErrors} storage objects could not be removed ` +
          `(staged media: ${staged.objectErrors}, upload staging: ${uploads.objectErrors})`,
      ],
    };
  }

  // The marker is evidence of a *completed* verified purge, never a promise.
  // If any deletion above throws, `backup.last_verified_at` stays untouched.
  await input.client.execute({
    sql: `INSERT INTO site_settings (key, value_json, updated_by_id, updated_at)
          VALUES ('backup.last_verified_at', ?, NULL, ?)
          ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    args: [JSON.stringify(verifiedAt), verifiedAt],
  });
  await input.client.execute({
    sql: `INSERT INTO site_settings (key, value_json, updated_by_id, updated_at)
          VALUES ('cleanup.last_completed_at', ?, NULL, ?)
          ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    args: [JSON.stringify(completedAt), completedAt],
  });

  return { ok: true, gate, verifiedAt, completedAt, deleted, batches, errors: [] };
}
