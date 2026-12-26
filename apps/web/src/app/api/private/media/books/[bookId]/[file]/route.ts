import type { NextRequest } from "next/server";
import { getDatabase } from "../../../../../../../server/db";
import { resolveActor } from "../../../../../../../server/auth/session";
import { resolveBookMedia } from "../../../../../../../server/media/access";
import { privateJson, withPrivateNoStore } from "../../../../../../../server/http/private-response";
import { getStorageProvider } from "../../../../../../../server/storage";

const MAX_BOOK_MEDIA_BYTES = 32 * 1024 * 1024;
const ALLOWED_BOOK_IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

async function boundedBytes(body: ReadableStream<Uint8Array>): Promise<Uint8Array | null> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return new Uint8Array(Buffer.concat(chunks));
      size += value.byteLength;
      if (size > MAX_BOOK_MEDIA_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } catch {
    await reader.cancel().catch(() => undefined);
    return null;
  }
}

async function fetchPrivateBytes(
  storageKey: string,
  request: NextRequest,
  expectedMime: string,
): Promise<Uint8Array | null> {
  const storage = getStorageProvider();
  if (storage.mode !== "r2") {
    const bytes = await storage.getObject("media", storageKey);
    return bytes && bytes.byteLength <= MAX_BOOK_MEDIA_BYTES ? bytes : null;
  }
  let upstream: Response;
  try {
    const url = await storage.signGetUrl("media", storageKey, 10);
    upstream = await fetch(url, {
      redirect: "error",
      cache: "no-store",
      signal: request.signal,
    });
  } catch {
    return null;
  }
  if (!upstream.ok || !upstream.body) return null;
  const declaredBytes = Number(upstream.headers.get("content-length"));
  if (Number.isFinite(declaredBytes) && declaredBytes > MAX_BOOK_MEDIA_BYTES) {
    await upstream.body.cancel();
    return null;
  }
  const upstreamMime = upstream.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (upstreamMime !== expectedMime) {
    await upstream.body.cancel();
    return null;
  }
  return boundedBytes(upstream.body);
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ bookId: string; file: string }> },
): Promise<Response> {
  const { bookId, file } = await context.params;
  const handle = await getDatabase();
  const actor = await resolveActor(handle.client, request);
  const decision = await resolveBookMedia(handle.client, {
    bookId,
    fileName: file,
    actor,
  });
  if (decision.allow === false) return privateJson({ error: decision.reason }, decision.status);

  const mime = decision.mimeType;
  if (!ALLOWED_BOOK_IMAGE_MIMES.has(mime)) {
    return privateJson({ error: "not_found" }, 404);
  }
  const bytes = await fetchPrivateBytes(decision.storageKey, request, mime);
  if (!bytes) return privateJson({ error: "not_found" }, 404);

  // The storage capability is request-local. Recheck live permission and the
  // exact key and MIME in one query after fetching the bytes.
  const latest = await resolveBookMedia(handle.client, {
    bookId,
    fileName: file,
    actor,
  });
  if (latest.allow === false) {
    return privateJson({ error: latest.reason }, latest.status);
  }
  if (latest.storageKey !== decision.storageKey || latest.mimeType !== mime) {
    return privateJson({ error: "not_found" }, 404);
  }

  const headers = withPrivateNoStore(
    new Headers({
      "Content-Type": mime,
      "Content-Length": String(bytes.byteLength),
      "X-Content-Type-Options": "nosniff",
    }),
  );
  const body = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(body).set(bytes);
  return new Response(body, { headers });
}
