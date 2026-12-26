import { randomUUID } from "node:crypto";
import type { LibsqlClient } from "../../../../../packages/db/src/client";
import { policyForPurpose } from "./validation";

export const UPLOAD_JOB_TTL_SECONDS = 3600;

export const UPLOAD_PURPOSES = [
  "work_docx",
  "work_media",
  "work_pdf",
  "reading_book",
  "reviews_xlsx",
] as const;

export type UploadPurpose = (typeof UPLOAD_PURPOSES)[number];

export function isUploadPurpose(value: string): value is UploadPurpose {
  return (UPLOAD_PURPOSES as readonly string[]).includes(value);
}

export class UploadJobInputError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "UploadJobInputError";
    this.code = code;
  }
}

export interface CreateUploadJobInput {
  uploaderUserId: string;
  purpose: UploadPurpose;
  targetEntityId?: string | null;
  expectedMime: string;
  declaredBytes: number;
  progressJson?: string | null;
  pro?: boolean;
  now?: Date;
}

export interface CreatedUploadJob {
  jobId: string;
  stagingKey: string;
  maxBytes: number;
  expiresAt: string;
}

/** 01 §5.4 — /presign persists the exact declared size before any bytes move. */
export async function createUploadJob(
  client: LibsqlClient,
  input: CreateUploadJobInput,
): Promise<CreatedUploadJob> {
  if (input.expectedMime === "image/svg+xml") {
    throw new UploadJobInputError("svg_forbidden", "image/svg+xml is forbidden");
  }
  const policy = policyForPurpose(input.purpose, input.pro === undefined ? {} : { pro: input.pro });
  if (policy.allowed.length === 0) {
    throw new UploadJobInputError("invalid_purpose", `unknown upload purpose: ${input.purpose}`);
  }
  if (!policy.allowed.includes(input.expectedMime)) {
    throw new UploadJobInputError(
      "mime_not_allowed",
      `${input.expectedMime} is not allowed for ${input.purpose}`,
    );
  }
  if (!Number.isInteger(input.declaredBytes) || input.declaredBytes <= 0) {
    throw new UploadJobInputError("invalid_length", "declaredBytes must be a positive integer");
  }
  if (input.declaredBytes > policy.maxBytes) {
    throw new UploadJobInputError("too_large", `declared size exceeds ${policy.maxBytes} bytes`);
  }

  const now = input.now ?? new Date();
  const jobId = randomUUID();
  const stagingKey = `uploads/${input.uploaderUserId}/${jobId}`;
  const expiresAt = new Date(now.getTime() + UPLOAD_JOB_TTL_SECONDS * 1000).toISOString();
  await client.execute({
    sql: `INSERT INTO upload_jobs
            (id, uploader_user_id, purpose, target_entity_id, staging_key, expected_mime,
             declared_bytes, max_bytes, status, attempt_count, progress_json, expires_at, updated_at, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending_upload', 0, ?, ?, ?, ?)`,
    args: [
      jobId,
      input.uploaderUserId,
      input.purpose,
      input.targetEntityId ?? null,
      stagingKey,
      input.expectedMime,
      input.declaredBytes,
      policy.maxBytes,
      input.progressJson ?? null,
      expiresAt,
      now.toISOString(),
      now.toISOString(),
    ],
  });
  return { jobId, stagingKey, maxBytes: policy.maxBytes, expiresAt };
}
