/**
 * P5.3 — 07 §3.3 co-reading bubble list + create for `/reading/[slug]/[chapter]`.
 *
 * `GET ?chapterIndex=N` lists the drawer contents through the same I-08 gate as
 * the chapter page. `POST` accepts the frozen `createMarginBubbleInputSchema`;
 * for `book_chapter` targets the public chapter index is resolved to the stable
 * `reading_chapters.id` here, so a re-split chapter keeps its bubbles and a
 * `work` / `work_chapter` ref is passed through untouched.
 */
import { createMarginBubbleInputSchema } from "@powlshaw/contracts";

import { authenticateRequest } from "../../../../../server/auth/session-store";
import { getDatabase } from "../../../../../server/db";
import { privateJson } from "../../../../../server/http/private-response";
import { createMarginBubble } from "../../../../../server/reading/bubbles";
import { listMarginBubbles } from "../../../../../server/reading/bubble-queries";
import { findReadingBookBySlug } from "../../../../../server/reading/permissions";
import { schedulePendingTagDrain } from "../../../../../server/cache/drain";

async function findChapterIdByIndex(
  client: Parameters<typeof findReadingBookBySlug>[0],
  bookId: string,
  chapterIndex: number,
): Promise<string | null> {
  const result = await client.execute({
    sql: "SELECT id FROM reading_chapters WHERE book_id = ? AND chapter_index = ? LIMIT 1",
    args: [bookId, chapterIndex],
  });
  const row = result.rows[0];
  if (!row) return null;
  const id = row["id"];
  return typeof id === "string" ? id : String(id ?? "");
}

function respondFailure(outcome: {
  code: string;
  status: number;
  retryAfterSeconds?: number | undefined;
}): Response {
  const seconds = outcome.retryAfterSeconds;
  if (seconds === undefined) return privateJson({ error: outcome.code }, outcome.status);
  return privateJson({ error: outcome.code, retryAfterSeconds: seconds }, outcome.status, {
    "retry-after": String(seconds),
  });
}

/** Chapter index the client addressed: body field first, then `?chapterIndex=`. */
function readChapterIndex(raw: unknown, request: Request): number {
  const param = new URL(request.url).searchParams.get("chapterIndex");
  if (typeof raw === "number" || typeof raw === "string") {
    const value = Number(raw);
    if (Number.isInteger(value)) return value;
  }
  return param === null ? Number.NaN : Number(param);
}

export async function GET(
  request: Request,
  context: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const { slug } = await context.params;
  const handle = await getDatabase();
  const { actor } = await authenticateRequest(handle.client, request);
  if (actor === null) return privateJson({ error: "unauthorized" }, 401);

  const chapterIndex = readChapterIndex(undefined, request);
  if (!Number.isInteger(chapterIndex) || chapterIndex < 1) {
    return privateJson({ error: "invalid_input" }, 400);
  }

  const outcome = await listMarginBubbles(handle.client, actor.id, {
    bookSlug: slug,
    chapterIndex,
  });
  if (!outcome.ok) return privateJson({ error: outcome.code }, outcome.status);
  return privateJson({ ok: true, bubbles: outcome.bubbles }, 200);
}

export async function POST(
  request: Request,
  context: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const { slug } = await context.params;
  const handle = await getDatabase();
  const { actor } = await authenticateRequest(handle.client, request);
  if (actor === null) return privateJson({ error: "unauthorized" }, 401);

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return privateJson({ error: "invalid_json" }, 400);
  }
  const record =
    typeof raw === "object" && raw !== null && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const parsed = createMarginBubbleInputSchema.safeParse({
    ...record,
    chapterIndex: readChapterIndex(record["chapterIndex"], request),
  });
  if (!parsed.success) return privateJson({ error: "invalid_input" }, 400);
  const input = parsed.data;

  if (input.targetType !== "book_chapter") {
    const outcome = await createMarginBubble(handle.client, actor.id, input);
    if (!outcome.ok) return respondFailure(outcome);
    schedulePendingTagDrain();
    return privateJson(
      { ok: true, bubbleRef: outcome.bubbleRef, isChapterNote: outcome.isChapterNote },
      200,
    );
  }

  const chapterIndex = readChapterIndex(record["chapterIndex"], request);
  if (!Number.isInteger(chapterIndex) || chapterIndex < 1) {
    return privateJson({ error: "invalid_input" }, 400);
  }
  const book = await findReadingBookBySlug(handle.client, slug);
  if (book === null) return privateJson({ error: "not_found" }, 404);
  if (book.status === "taken_down") return privateJson({ error: "taken_down" }, 404);
  const chapterId = await findChapterIdByIndex(handle.client, book.id, chapterIndex);
  if (chapterId === null) return privateJson({ error: "not_found" }, 404);
  // The path slug + index is the authority; a mismatched ref is a client bug.
  if (input.targetRef !== chapterId && input.targetRef !== slug) {
    return privateJson({ error: "invalid_input" }, 400);
  }

  const outcome = await createMarginBubble(handle.client, actor.id, {
    ...input,
    targetRef: chapterId,
  });
  if (!outcome.ok) return respondFailure(outcome);
  schedulePendingTagDrain();
  return privateJson(
    { ok: true, bubbleRef: outcome.bubbleRef, isChapterNote: outcome.isChapterNote },
    200,
  );
}
