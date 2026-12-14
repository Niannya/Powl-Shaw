import type { LibsqlClient } from "../../../../../packages/db/src/client";

/** 01 §4 R4 — a processing lease expires after 330 seconds. */
export const UPLOAD_LEASE_SECONDS = 330;
export const MAX_UPLOAD_ATTEMPTS = 3;

export type ClaimResult =
  | { claimed: true; attemptCount: number }
  | { claimed: false; reason: "not_found" | "lease_active" | "attempts_exhausted" | "terminal" };

export function leaseCutoff(now: Date, seconds = UPLOAD_LEASE_SECONDS): string {
  return new Date(now.getTime() - seconds * 1000).toISOString();
}

/**
 * Atomic claim: pending jobs or orphaned processing jobs (lease older than
 * 330s, attempts < 3). attempt_count+1 becomes the fencing token.
 */
export async function claimUploadJob(
  client: LibsqlClient,
  jobId: string,
  now = new Date(),
): Promise<ClaimResult> {
  const iso = now.toISOString();
  const cutoff = leaseCutoff(now);
  const update = await client.execute({
    sql: `UPDATE upload_jobs
             SET status = 'processing',
                 processing_started_at = ?,
                 attempt_count = attempt_count + 1,
                 updated_at = ?
           WHERE id = ?
             AND attempt_count < ?
             AND (status = 'pending_upload'
                  OR (status = 'processing' AND processing_started_at <= ?))
           RETURNING attempt_count`,
    args: [iso, iso, jobId, MAX_UPLOAD_ATTEMPTS, cutoff],
  });
  // Read the token from the claiming statement, not a later worker's version of the row.
  const claimed = update.rows[0];
  if (claimed) return { claimed: true, attemptCount: Number(claimed["attempt_count"]) };

  const result = await client.execute({
    sql: "SELECT status, attempt_count, processing_started_at FROM upload_jobs WHERE id = ?",
    args: [jobId],
  });
  const job = result.rows[0];
  if (!job) return { claimed: false, reason: "not_found" };
  if (job["status"] === "processing") {
    const startedAt = job["processing_started_at"];
    const expired = typeof startedAt === "string" && startedAt <= cutoff;
    const exhausted = Number(job["attempt_count"]) >= MAX_UPLOAD_ATTEMPTS;
    if (expired && exhausted) {
      // Terminal, not merely busy: no worker may ever take this job over again.
      // The same statement re-checks the fence token and the expiry condition, so
      // a concurrent renewal after the SELECT can never be marked failed.
      const terminal = await client.execute({
        sql: `UPDATE upload_jobs
                 SET status = 'failed', error_message = 'attempts_exhausted', updated_at = ?
               WHERE id = ? AND status = 'processing' AND attempt_count = ?
                 AND processing_started_at <= ?`,
        args: [iso, jobId, MAX_UPLOAD_ATTEMPTS, cutoff],
      });
      if (terminal.rowsAffected === 1) return { claimed: false, reason: "attempts_exhausted" };
      return { claimed: false, reason: "lease_active" };
    }
    return { claimed: false, reason: "lease_active" };
  }
  if (job["status"] === "pending_upload") return { claimed: false, reason: "attempts_exhausted" };
  return { claimed: false, reason: "terminal" };
}

export async function renewUploadLease(
  client: LibsqlClient,
  jobId: string,
  fence: number,
  now = new Date(),
): Promise<boolean> {
  const result = await client.execute({
    sql: `UPDATE upload_jobs SET processing_started_at = ?, updated_at = ?
           WHERE id = ? AND status = 'processing' AND attempt_count = ?`,
    args: [now.toISOString(), now.toISOString(), jobId, fence],
  });
  return result.rowsAffected === 1;
}

/**
 * Fenced terminal transition. Returns false when another worker took over
 * (attempt_count changed), so the caller must not write media_assets.
 */
export async function completeUploadJob(
  client: LibsqlClient,
  jobId: string,
  fence: number,
  resultJson: string,
  now = new Date(),
): Promise<boolean> {
  const result = await client.execute({
    sql: `UPDATE upload_jobs
             SET status = 'committed', result_json = ?, error_message = NULL, updated_at = ?
           WHERE id = ? AND status = 'processing' AND attempt_count = ?`,
    args: [resultJson, now.toISOString(), jobId, fence],
  });
  return result.rowsAffected === 1;
}

export async function failUploadJob(
  client: LibsqlClient,
  jobId: string,
  fence: number,
  message: string,
  now = new Date(),
): Promise<boolean> {
  const result = await client.execute({
    sql: `UPDATE upload_jobs
             SET status = 'failed', error_message = ?, updated_at = ?
           WHERE id = ? AND status = 'processing' AND attempt_count = ?`,
    args: [message.slice(0, 500), now.toISOString(), jobId, fence],
  });
  return result.rowsAffected === 1;
}

export interface UploadJobRow {
  id: string;
  uploaderUserId: string | null;
  purpose: string;
  targetEntityId: string | null;
  stagingKey: string;
  expectedMime: string;
  declaredBytes: number;
  maxBytes: number;
  status: string;
  attemptCount: number;
  progressJson: string | null;
}

export async function getUploadJob(
  client: LibsqlClient,
  jobId: string,
): Promise<UploadJobRow | null> {
  const result = await client.execute({
    sql: "SELECT * FROM upload_jobs WHERE id = ?",
    args: [jobId],
  });
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: String(row["id"]),
    uploaderUserId: row["uploader_user_id"] === null ? null : String(row["uploader_user_id"]),
    purpose: String(row["purpose"]),
    targetEntityId: row["target_entity_id"] === null ? null : String(row["target_entity_id"]),
    stagingKey: String(row["staging_key"]),
    expectedMime: String(row["expected_mime"]),
    declaredBytes: Number(row["declared_bytes"]),
    maxBytes: Number(row["max_bytes"]),
    status: String(row["status"]),
    attemptCount: Number(row["attempt_count"]),
    progressJson: typeof row["progress_json"] === "string" ? row["progress_json"] : null,
  };
}
