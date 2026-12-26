/**
 * P5.3 — reply under a margin bubble (07 §3.3), supporting optional nesting
 * under an existing reply in the same bubble. Replies bump the parent counter
 * inside the same transaction and raise `bubble_replied` notifications.
 */
import { authenticateRequest } from "../../../../../../../server/auth/session-store";
import { getDatabase } from "../../../../../../../server/db";
import { privateJson } from "../../../../../../../server/http/private-response";
import { addMarginBubbleReply } from "../../../../../../../server/reading/bubbles";
import { schedulePendingTagDrain } from "../../../../../../../server/cache/drain";

function readContentText(body: unknown): unknown {
  if (typeof body !== "object" || body === null) return undefined;
  const record = body as Record<string, unknown>;
  return record["contentText"] ?? record["content_text"];
}

function readParentReplyRef(body: unknown): { ok: true; value: string | null } | { ok: false } {
  if (typeof body !== "object" || body === null) return { ok: true, value: null };
  const record = body as Record<string, unknown>;
  const raw = record["parentReplyRef"] ?? record["parentReplyId"] ?? record["parent_reply_id"];
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== "string" || raw.trim().length === 0) return { ok: false };
  return { ok: true, value: raw.trim() };
}

export async function POST(
  request: Request,
  context: { params: Promise<{ slug: string; bubbleId: string }> },
): Promise<Response> {
  const { bubbleId } = await context.params;
  const handle = await getDatabase();
  const { actor } = await authenticateRequest(handle.client, request);
  if (actor === null) return privateJson({ error: "unauthorized" }, 401);

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return privateJson({ error: "invalid_json" }, 400);
  }
  const contentText = readContentText(raw);
  if (typeof contentText !== "string" || contentText.trim().length === 0) {
    return privateJson({ error: "invalid_input" }, 400);
  }
  const parentParsed = readParentReplyRef(raw);
  if (!parentParsed.ok) {
    return privateJson({ error: "invalid_parent" }, 400);
  }

  const outcome = await addMarginBubbleReply(
    handle.client,
    actor.id,
    bubbleId,
    contentText,
    new Date(),
    parentParsed.value,
  );
  if (!outcome.ok) {
    return outcome.retryAfterSeconds === undefined
      ? privateJson({ error: outcome.code }, outcome.status)
      : privateJson(
          { error: outcome.code, retryAfterSeconds: outcome.retryAfterSeconds },
          outcome.status,
          { "retry-after": String(outcome.retryAfterSeconds) },
        );
  }
  schedulePendingTagDrain();
  return privateJson({ ok: true, replyRef: outcome.replyRef }, 200);
}
