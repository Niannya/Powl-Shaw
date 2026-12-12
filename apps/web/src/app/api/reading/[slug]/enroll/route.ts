/**
 * P5.2 — `POST /api/reading/[slug]/enroll` (`07 §4 R3`).
 *
 * Idempotent: a second enrollment never resets progress, it only refreshes the
 * optional pen name and the spoiler switch. New enrollment is closed with
 * `409 book_suspended` while the program is ordinarily suspended; existing
 * readers keep enrolling/refreshing and keep their progress and spoiler gate.
 */
import { enrollReadingBookInputSchema } from "@powlshaw/contracts";

import { getDatabase } from "../../../../../server/db";
import { authenticateRequest } from "../../../../../server/auth/session-store";
import { privateJson } from "../../../../../server/http/private-response";
import { schedulePendingTagDrain } from "../../../../../server/cache/drain";
import { PendingTagsCapacityError } from "../../../../../server/cache/pending-tags";
import { enrollReadingBook } from "../../../../../server/reading/enroll";

export async function POST(
  request: Request,
  context: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const { slug } = await context.params;
  const handle = await getDatabase();
  const { actor } = await authenticateRequest(handle.client, request);
  if (!actor) return privateJson({ error: "unauthorized" }, 401);

  const body: unknown = await request.json().catch(() => null);
  const parsed = enrollReadingBookInputSchema.safeParse({ ...(body as object), bookSlug: slug });
  if (!parsed.success) return privateJson({ error: "invalid_input" }, 400);

  let result: Awaited<ReturnType<typeof enrollReadingBook>>;
  try {
    result = await enrollReadingBook(handle.client, actor.id, parsed.data);
  } catch (error) {
    if (error instanceof PendingTagsCapacityError) {
      return privateJson({ error: "pending_tags_capacity" }, 503);
    }
    throw error;
  }
  if (!result.ok) return privateJson({ error: result.code }, result.status);
  schedulePendingTagDrain();
  return privateJson(result, 200);
}
