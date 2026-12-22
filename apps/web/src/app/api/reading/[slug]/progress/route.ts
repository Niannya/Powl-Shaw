/**
 * P5.2 — `POST /api/reading/[slug]/progress`.
 *
 * The reading room flushes with `navigator.sendBeacon`, so payloads can arrive
 * out of order and with a `text/plain` content type. Parsing tolerates both;
 * the service keeps `last_chapter_index` monotonic and unions the completed set.
 */
import { syncReadingProgressInputSchema } from "@powlshaw/contracts";

import { getDatabase } from "../../../../../server/db";
import { opaqueAccountScope } from "../../../../../server/auth/session";
import { authenticateRequest } from "../../../../../server/auth/session-store";
import { privateJson } from "../../../../../server/http/private-response";
import { syncReadingProgress } from "../../../../../server/reading/enroll";

async function readBody(request: Request): Promise<unknown> {
  const raw = await request.text().catch(() => "");
  if (raw.trim() === "") return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const { slug } = await context.params;
  const handle = await getDatabase();
  const { actor } = await authenticateRequest(handle.client, request);
  if (!actor) return privateJson({ error: "unauthorized" }, 401);

  const body = await readBody(request);
  if (body === null || typeof body !== "object") {
    return privateJson({ error: "invalid_input" }, 400);
  }
  const { accountScope: claimed, ...rest } = body as Record<string, unknown>;
  if (typeof claimed !== "string" || claimed !== opaqueAccountScope(actor.id)) {
    return privateJson({ error: "account_mismatch" }, 409);
  }
  const parsed = syncReadingProgressInputSchema.safeParse({
    // A time-only beacon need not serialize the reader's completion history.
    ...(rest["timeOnly"] === true
      ? { lastChapterIndex: 1, lastScrollParagraph: 0, completedChapterIndices: [] }
      : {}),
    ...rest,
    bookSlug: slug,
  });
  if (!parsed.success) return privateJson({ error: "invalid_input" }, 400);

  const result = await syncReadingProgress(handle.client, actor.id, parsed.data);
  if (!result.ok) return privateJson({ error: result.code }, result.status);
  return privateJson(result, 200);
}
