import { cacheTag } from "@powlshaw/contracts";
import { hasGrant } from "../../../../../../server/auth/management";
import { authenticateRequest } from "../../../../../../server/auth/session-store";
import { schedulePendingTagDrain } from "../../../../../../server/cache/drain";
import { getDatabase } from "../../../../../../server/db";
import { privateJson } from "../../../../../../server/http/private-response";
import { getStorageProvider } from "../../../../../../server/storage";
import {
  clearReadingBookCover,
  publicReadingCoverUrl,
  ReadingCoverValidationError,
  saveReadingBookCover,
} from "../../../../../../server/reading/covers";
import { readingPublicSql } from "../../../../../../server/reading/permissions";

const MAX_READING_COVER_BYTES = 8 * 1024 * 1024;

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
  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof Blob)) return privateJson({ error: "invalid_input" }, 400);
  if (file.size < 1) return privateJson({ error: "invalid_input" }, 400);
  if (file.size > MAX_READING_COVER_BYTES) {
    return privateJson({ error: "payload_too_large" }, 413);
  }
  try {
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
