import { cacheTag } from "@powlshaw/contracts";
import { hasGrant } from "../../../../../../server/auth/management";
import { authenticateRequest } from "../../../../../../server/auth/session-store";
import { schedulePendingTagDrain } from "../../../../../../server/cache/drain";
import { getDatabase } from "../../../../../../server/db";
import { privateJson } from "../../../../../../server/http/private-response";
import { getStorageProvider } from "../../../../../../server/storage";
import {
  clearReadingBookCover,
  MAX_READING_COVER_BYTES,
  publicReadingCoverUrl,
  ReadingCoverValidationError,
  saveReadingBookCover,
} from "../../../../../../server/reading/covers";
import { readingPublicSql } from "../../../../../../server/reading/permissions";

// Leave room for the multipart headers and boundary, but cap the actual
// stream even if Content-Length is missing or understates the body.
const MAX_COVER_BODY_BYTES = MAX_READING_COVER_BYTES + 16 * 1024;

async function readCoverFile(request: Request): Promise<Blob> {
  const declared = request.headers.get("content-length");
  if (declared !== null && !/^\d+$/u.test(declared))
    throw new ReadingCoverValidationError("invalid length");
  if (Number(declared) > MAX_COVER_BODY_BYTES)
    throw new ReadingCoverValidationError("body too large", 413);
  const contentType = request.headers.get("content-type") ?? "";
  if (!request.body || !/^multipart\/form-data\s*;/iu.test(contentType))
    throw new ReadingCoverValidationError("missing form");
  const reader = request.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_COVER_BODY_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new ReadingCoverValidationError("body too large", 413);
      }
      if (value.byteLength) chunks.push(new Uint8Array(value));
    }
  } finally {
    reader.releaseLock();
  }
  const form = await new Response(new Blob(chunks), { headers: { "content-type": contentType } })
    .formData()
    .catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof Blob) || !file.size) throw new ReadingCoverValidationError("missing file");
  if (file.size > MAX_READING_COVER_BYTES)
    throw new ReadingCoverValidationError("file too large", 413);
  return file;
}

async function invalidateReading(slug: string): Promise<void> {
  try {
    const { revalidateTag } = await import("next/cache");
    revalidateTag(cacheTag.reading(slug), { expire: 0 });
    revalidateTag(cacheTag.readingIndex(), { expire: 0 });
  } catch {
    // The durable pending-tag drain remains the fallback outside Next request scope.
  }
  schedulePendingTagDrain();
}

async function authenticateReadingAdmin(request: Request) {
  const handle = await getDatabase();
  const { actor } = await authenticateRequest(handle.client, request);
  if (!actor) return { handle, response: privateJson({ error: "unauthorized" }, 401) } as const;
  if (!(await hasGrant(handle.client, actor.id, "reading"))) {
    return { handle, response: privateJson({ error: "forbidden" }, 403) } as const;
  }
  return { handle, actor } as const;
}

async function bookIdForSlug(
  client: Awaited<ReturnType<typeof getDatabase>>["client"],
  slug: string,
  action: "upload" | "delete",
) {
  const row = (
    await client.execute({
      sql: `SELECT b.id FROM reading_books b WHERE b.slug=?
            ${action === "upload" ? `AND ${readingPublicSql()}` : ""} LIMIT 1`,
      args: [slug],
    })
  ).rows[0];
  return row ? String(row["id"]) : null;
}

export async function POST(
  request: Request,
  context: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const { slug } = await context.params;
  const auth = await authenticateReadingAdmin(request);
  if ("response" in auth) return auth.response;
  const bookId = await bookIdForSlug(auth.handle.client, slug, "upload");
  if (!bookId) return privateJson({ error: "not_found" }, 404);
  try {
    const file = await readCoverFile(request);
    const cover = await saveReadingBookCover(
      auth.handle.client,
      getStorageProvider(),
      auth.actor.id,
      bookId,
      new Uint8Array(await file.arrayBuffer()),
    );
    await invalidateReading(slug);
    return privateJson({ ok: true, coverUrl: publicReadingCoverUrl(slug, cover.versionTag) });
  } catch (error) {
    if (error instanceof ReadingCoverValidationError) {
      if (error.status === 404) return privateJson({ error: "not_found" }, 404);
      return privateJson(
        { error: error.status === 413 ? "payload_too_large" : "invalid_input" },
        error.status,
      );
    }
    return privateJson({ error: "internal_error" }, 500);
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const { slug } = await context.params;
  const auth = await authenticateReadingAdmin(request);
  if ("response" in auth) return auth.response;
  const bookId = await bookIdForSlug(auth.handle.client, slug, "delete");
  if (!bookId) return privateJson({ error: "not_found" }, 404);
  await clearReadingBookCover(auth.handle.client, getStorageProvider(), bookId);
  await invalidateReading(slug);
  return privateJson({ ok: true });
}
