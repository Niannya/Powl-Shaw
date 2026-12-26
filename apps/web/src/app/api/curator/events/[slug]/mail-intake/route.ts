/** D81. Direct, authenticated intake of edited HTML or plain text, one result per row. */
import { getDatabase } from "../../../../../../server/db";
import { authenticateRequest } from "../../../../../../server/auth/session-store";
import { canManageEvent } from "../../../../../../server/auth/management";
import { privateJson } from "../../../../../../server/http/private-response";
import { revalidateWorkTags } from "../../../../../../server/works/write-cache";
import { schedulePendingTagDrain } from "../../../../../../server/cache/drain";
import { scheduleSearchReindex } from "../../../../../../server/events/reveal-drain";
import {
  createMailIntakeBatch,
  loadIntakeEvent,
  MAIL_INTAKE_MAX_BATCH_CHARS,
  MAIL_INTAKE_MAX_ROWS,
} from "../../../../../../server/works/intake";

const MAX_INTAKE_BODY_BYTES = 12 * 1024 * 1024;

function tooLarge(request: Request): boolean {
  const header = request.headers.get("content-length");
  if (header === null) return false;
  const bytes = Number(header);
  return Number.isFinite(bytes) && bytes > MAX_INTAKE_BODY_BYTES;
}

function readBatchTrackSlug(raw: unknown): string | null | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const value = (raw as Record<string, unknown>).trackSlug;
  if (value === undefined) return undefined;
  if (value === null) return null;
  return typeof value === "string" ? value : undefined;
}

export async function POST(
  request: Request,
  context: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const { slug } = await context.params;
  if (tooLarge(request)) {
    return privateJson({ error: "payload_too_large", maxBytes: MAX_INTAKE_BODY_BYTES }, 413);
  }
  const handle = await getDatabase();
  const { actor } = await authenticateRequest(handle.client, request);
  if (!actor) return privateJson({ error: "unauthorized" }, 401);
  if (actor.status !== "active") return privateJson({ error: "forbidden" }, 403);

  const event = await loadIntakeEvent(handle.client, slug);
  if (!event) return privateJson({ error: "event_not_found" }, 404);
  if (!(await canManageEvent(handle.client, actor.id, event.id))) {
    return privateJson({ error: "forbidden" }, 403);
  }

  let rawInput: unknown;
  try {
    rawInput = await request.json();
  } catch {
    return privateJson({ error: "invalid_json" }, 400);
  }
  if (typeof rawInput !== "object" || rawInput === null || Array.isArray(rawInput)) {
    return privateJson({ error: "invalid_body" }, 400);
  }
  const rows = (rawInput as Record<string, unknown>).rows;
  if (!Array.isArray(rows) || rows.length === 0) {
    return privateJson({ error: "rows_required", maxRows: MAIL_INTAKE_MAX_ROWS }, 400);
  }

  const rawTrackSlug = (rawInput as Record<string, unknown>).trackSlug;
  if (rawTrackSlug !== undefined && rawTrackSlug !== null && typeof rawTrackSlug !== "string") {
    return privateJson({ error: "invalid_body", message: "trackSlug 必须是字符串" }, 400);
  }
  const batchId = (rawInput as Record<string, unknown>).batchId;
  if (
    batchId !== undefined &&
    (typeof batchId !== "string" || !batchId.trim() || batchId.length > 128)
  )
    return privateJson({ error: "invalid_body" }, 400);
  const batchTrackSlug = readBatchTrackSlug(rawInput);
  const outcome = await createMailIntakeBatch(
    handle.client,
    {
      operatorId: actor.id,
      ...(typeof batchId === "string" ? { batchId } : {}),
      eventSlug: slug,
      ...(batchTrackSlug !== undefined ? { batchTrackSlug } : {}),
      now: new Date(),
    },
    rows,
  );

  if (!outcome.ok) {
    const status =
      outcome.code === "forbidden"
        ? 403
        : outcome.code === "event_not_found"
          ? 404
          : outcome.code === "intake_closed"
            ? 409
            : outcome.code === "batch_too_large"
              ? 413
              : 400;
    return privateJson({ error: outcome.code, message: outcome.message }, status);
  }

  if (outcome.result.createdCount > 0) {
    await revalidateWorkTags([...outcome.result.cacheTags]);
    schedulePendingTagDrain();
    scheduleSearchReindex(handle.client);
  }
  return privateJson(
    {
      ...outcome.result,
      limits: {
        maxRows: MAIL_INTAKE_MAX_ROWS,
        maxBatchChars: MAIL_INTAKE_MAX_BATCH_CHARS,
      },
    },
    200,
  );
}
