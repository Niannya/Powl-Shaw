import { enforceActionRateLimit } from "../../../../../server/auth/rate-limit";
import { resolveActor } from "../../../../../server/auth/session";
import { getDatabase } from "../../../../../server/db";
import { privateJson } from "../../../../../server/http/private-response";
import { getStorageProvider } from "../../../../../server/storage";
import {
  authorizeUploadTarget,
  verifyReadingBookUploadGuard,
} from "../../../../../server/uploads/authorize";
import {
  createUploadJob,
  isUploadPurpose,
  UploadJobInputError,
} from "../../../../../server/uploads/jobs";

const PRESIGN_TTL_SECONDS = 900;
const PRESIGN_WINDOW_MS = 15 * 60 * 1000;
const PRESIGN_LIMIT = 30;

export async function POST(request: Request): Promise<Response> {
  const handle = await getDatabase();
  const actor = await resolveActor(handle.client, request);
  if (!actor) return privateJson({ error: "unauthorized" }, 401);

  const now = new Date();
  const limited = await enforceActionRateLimit(handle.client, {
    scopeKey: `upload_presign:${actor.id}`,
    actionType: "upload_presign",
    limit: PRESIGN_LIMIT,
    windowMs: PRESIGN_WINDOW_MS,
    now,
  });
  if (!limited.allowed) {
    return privateJson({ error: "rate_limited" }, 429, {
      "retry-after": String(limited.retryAfterSeconds),
    });
  }

  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return privateJson({ error: "invalid_request" }, 400);
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return privateJson({ error: "invalid_json" }, 400);
  }
  const purpose = typeof body["purpose"] === "string" ? body["purpose"] : "";
  const expectedMime = typeof body["mimeType"] === "string" ? body["mimeType"] : "";
  const declaredBytes = Number(body["byteLength"]);
  const targetEntityId = typeof body["targetEntityId"] === "string" ? body["targetEntityId"] : null;
  if (!isUploadPurpose(purpose) || expectedMime.length === 0 || !Number.isFinite(declaredBytes)) {
    return privateJson({ error: "invalid_request" }, 400);
  }
  const authorization = await authorizeUploadTarget(handle.client, actor, purpose, targetEntityId);
  if (!authorization.ok) {
    const status =
      authorization.reason === "target_required"
        ? 400
        : authorization.reason === "target_not_found"
          ? 404
          : 403;
    return privateJson({ error: authorization.reason }, status);
  }

  let progressJson: string | null = null;
  if (purpose === "reading_book" && targetEntityId !== null) {
    const expectedBookSlug =
      typeof body["expectedBookSlug"] === "string" ? body["expectedBookSlug"].trim() : undefined;
    const allowOverwrite =
      typeof body["allowOverwrite"] === "boolean" ? body["allowOverwrite"] : undefined;
    const guard = await verifyReadingBookUploadGuard(handle.client, {
      bookId: targetEntityId,
      expectedBookSlug: expectedBookSlug ?? null,
      allowOverwrite,
    });
    if (!guard.ok) {
      return privateJson({ error: guard.code }, guard.status);
    }
    if (expectedBookSlug !== undefined || allowOverwrite !== undefined) {
      progressJson = JSON.stringify({
        readingGuard: {
          ...(expectedBookSlug !== undefined ? { expectedBookSlug } : {}),
          ...(allowOverwrite !== undefined ? { allowOverwrite } : {}),
        },
      });
    }
  }

  try {
    const job = await createUploadJob(handle.client, {
      uploaderUserId: actor.id,
      purpose,
      targetEntityId,
      expectedMime,
      declaredBytes,
      progressJson,
    });
    const uploadUrl = await getStorageProvider().signPutUrl("staging", job.stagingKey, {
      expiresInSeconds: PRESIGN_TTL_SECONDS,
      contentLength: declaredBytes,
      contentType: expectedMime,
    });
    return privateJson(
      { jobId: job.jobId, uploadUrl, maxBytes: job.maxBytes, expiresAt: job.expiresAt },
      201,
    );
  } catch (error) {
    if (error instanceof UploadJobInputError) {
      return privateJson({ error: error.code, message: error.message }, 400);
    }
    throw error;
  }
}
