import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { getDatabase } from "../../../../../server/db";
import { PRIVATE_MEDIA_CACHE_CONTROL } from "../../../../../server/storage";
import { resolvePrologueAudio } from "../../../../../server/media/prologue-audio";

const AUDIO_HEADERS = {
  "cache-control": PRIVATE_MEDIA_CACHE_CONTROL,
  pragma: "no-cache",
  "accept-ranges": "bytes",
  vary: "Range",
} as const;

function jsonError(status: 404 | 503, error: string): NextResponse {
  return new NextResponse(JSON.stringify({ error }), {
    status,
    headers: { ...AUDIO_HEADERS, "content-type": "application/json" },
  });
}

/** 01 §3 — GET /api/media/prologue/audio: 307 to a 120s Range-preserving source. */
export async function GET(request: NextRequest): Promise<Response> {
  let decision: Awaited<ReturnType<typeof resolvePrologueAudio>>;
  try {
    decision = await resolvePrologueAudio((await getDatabase()).client, {
      requestUrl: request.url,
      range: request.headers.get("range"),
    });
  } catch {
    return jsonError(503, "unavailable");
  }
  if (decision.kind === "not_found") return jsonError(404, "not_found");
  if (decision.kind === "unavailable") return jsonError(503, "unavailable");
  return new NextResponse(null, {
    status: 307,
    headers: { ...AUDIO_HEADERS, location: decision.location },
  });
}
