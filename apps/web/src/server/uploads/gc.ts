import type { LibsqlClient } from "../../../../../packages/db/src/client";
import type { StorageProvider } from "../storage/types";
import { assertSafeKey } from "../storage/types";

/** 01 §R8 — every destructive cleanup pass is bounded by the same LIMIT. */
export const UPLOAD_GC_BATCH_SIZE = 500;
/** Safety rail against a pathological queue; a normal run drains far below this. */
export const UPLOAD_GC_MAX_BATCHES = 200;

export interface UploadGcInput {
  client: LibsqlClient;
  provider: StorageProvider;
  now?: Date;
  batchSize?: number;
  /**
   * Extra grace after `expires_at` before a row is swept. Defaults to 0: the
   * presigned PUT itself lives 15 minutes and the row TTL is one hour, so a
   * job that is still `pending_upload` past its expiry can never be committed.
   */
  retentionMs?: number;
}

export interface UploadGcResult {
  deletedJobs: number;
  deletedObjects: number;
  batches: number;
  /** Staging objects whose DELETE failed; their rows stay for the next run. */
  objectErrors: number;
}

/**
 * 01 §R8 / M9 — reclaim `upload_jobs` whose presigned upload was abandoned and
 * the staging objects they still point at.
 *
 * Invariants:
 * - only `pending_upload` / `failed` rows are touched; a committed row (and
 *   therefore every `media_assets` row it produced) is never deleted here;
 * - `processing` rows belong to a live lease and are excluded;
 * - an expired pending row is first fenced to `failed` atomically, so a worker
 *   can never claim it between selection and object deletion;
 * - a staging DELETE failure keeps the row as the only pointer for a retry on
 *   the next pass, exactly like `pruneStagedMedia`;
 * - a missing object is a successful delete on both providers, so the pass is
 *   idempotent and safe to re-run.
 */
export async function runUploadJobGc(input: UploadGcInput): Promise<UploadGcResult> {
  const now = input.now ?? new Date();
  const batchSize = input.batchSize ?? UPLOAD_GC_BATCH_SIZE;
  if (!Number.isInteger(batchSize) || batchSize < 1) {
    throw new Error("upload_gc_invalid_batch_size");
  }
  const cutoff = new Date(now.getTime() - (input.retentionMs ?? 0)).toISOString();
  const timestamp = now.toISOString();

  let deletedJobs = 0;
  let deletedObjects = 0;
  let batches = 0;
  let objectErrors = 0;

  for (let index = 0; index < UPLOAD_GC_MAX_BATCHES; index += 1) {
    // Fence abandoned uploads before selecting them. A concurrent worker may
    // still own the row until this UPDATE commits; whichever statement wins,
    // the row is in exactly one terminal state and the worker cannot pick a
    // `failed` row up again.
    await input.client.execute({
      sql: `UPDATE upload_jobs
               SET status = 'failed', error_message = 'expired', updated_at = ?
             WHERE rowid IN (
               SELECT rowid FROM upload_jobs
                WHERE status = 'pending_upload' AND expires_at < ?
                LIMIT ?
             )`,
      args: [timestamp, cutoff, batchSize],
    });

    const pending = await input.client.execute({
      sql: `SELECT id, staging_key FROM upload_jobs
             WHERE status = 'failed' AND expires_at < ?
             ORDER BY expires_at ASC
             LIMIT ?`,
      args: [cutoff, batchSize],
    });
    if (pending.rows.length === 0) break;

    const removable: string[] = [];
    for (const row of pending.rows) {
      const id = String(row["id"]);
      const stagingKey = String(row["staging_key"]);
      try {
        // The key is generated server-side, but a row is not a trust boundary:
        // never let a corrupted/tampered row address outside the staging bucket.
        assertSafeKey(stagingKey);
        await input.provider.deleteObject("staging", stagingKey);
        removable.push(id);
        deletedObjects += 1;
      } catch {
        objectErrors += 1;
      }
    }

    if (removable.length > 0) {
      const placeholders = removable.map(() => "?").join(", ");
      const result = await input.client.execute({
        sql: `DELETE FROM upload_jobs
               WHERE id IN (${placeholders}) AND status = 'failed'`,
        args: removable,
      });
      deletedJobs += result.rowsAffected;
    }
    batches += 1;

    // Stop on the first failed batch and let the next scheduled pass retry the
    // leftovers; a persistent storage error must not spin through all batches
    // re-deleting the same keys.
    if (objectErrors > 0 || pending.rows.length < batchSize) break;
  }

  return { deletedJobs, deletedObjects, batches, objectErrors };
}
