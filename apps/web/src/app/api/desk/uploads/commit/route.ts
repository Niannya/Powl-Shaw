import { after } from "next/server";
import { drainPendingTagQueue } from "../../../../../server/cache/drain";
import { getDatabase } from "../../../../../server/db";
import { privateJson } from "../../../../../server/http/private-response";
import { resolveActor } from "../../../../../server/auth/session";
import { getStorageProvider } from "../../../../../server/storage";
import { authorizeUploadTarget } from "../../../../../server/uploads/authorize";
import { getUploadJob } from "../../../../../server/uploads/lease";
import { processUploadJob } from "../../../../../server/uploads/pipeline";

/** 01 §4 R4 — commit returns 202 immediately; processing runs after the response. */
export async function POST(request: Request): Promise<Response> {
  const handle = await getDatabase();
  const actor = await resolveActor(handle.client, request);
  if (!actor) return privateJson({ error: "unauthorized" }, 401);

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return privateJson({ error: "invalid_json" }, 400);
  }
  const jobId = typeof body["jobId"] === "string" ? body["jobId"] : "";
  if (!jobId) return privateJson({ error: "invalid_request" }, 400);

  const job = await getUploadJob(handle.client, jobId);
  if (!job) return privateJson({ error: "not_found" }, 404);
  if (job.uploaderUserId !== actor.id && actor.role !== "admin") {
    return privateJson({ error: "forbidden" }, 403);
  }
  if (job.status === "committed" || job.status === "failed") {
    return privateJson({ error: "already_terminal", status: job.status }, 409);
  }
  // Re-check at commit time: authorisation may have changed since presign.
  const authorization = await authorizeUploadTarget(
    handle.client,
    actor,
    job.purpose as Parameters<typeof authorizeUploadTarget>[2],
    job.targetEntityId,
  );
  if (!authorization.ok) {
    const status =
      authorization.reason === "target_required"
        ? 400
        : authorization.reason === "target_not_found"
          ? 404
          : 403;
    return privateJson({ error: authorization.reason }, status);
  }

  const storage = getStorageProvider();
  const run = async (): Promise<void> => {
    const outcome = await processUploadJob(jobId, { client: handle.client, storage });
    if (outcome.status === "committed" && job.purpose === "reading_book") {
      await drainPendingTagQueue();
    }
  };
  try {
    after(run);
  } catch {
    void run();
  }
  return privateJson({ jobId, status: "processing" }, 202);
}
