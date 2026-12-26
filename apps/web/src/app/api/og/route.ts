/**
 * 09 §3 R3 — `GET /api/og?type=work|event|author&slug=…`.
 *
 * Public titles are cacheable for a day (callers append `?v=<hash>`); sealed,
 * members-only, missing and malformed requests render the generic sheet with
 * `private, no-store`. Rendering, font failure and unexpected errors all end in
 * a valid PNG — this route must never answer 500.
 */
import { getDatabase } from "../../../server/db";
import { withPrivateNoStore } from "../../../server/http/private-response";
import {
  buildOgModel,
  OG_CACHE_CONTROL_PUBLIC,
  OG_FALLBACK_PNG,
  ogParamsFromSearch,
  resolveOgRequest,
} from "../../../server/seo/og";
import { renderOgPng } from "../../../server/seo/og-render";

function pngResponse(png: Uint8Array, headers: Headers): Response {
  return new Response(new Uint8Array(png).buffer as ArrayBuffer, { status: 200, headers });
}

function baseHeaders(isPublic: boolean): Headers {
  const headers = new Headers({
    "Content-Type": "image/png",
    "Cache-Control": isPublic ? OG_CACHE_CONTROL_PUBLIC : "private, no-store",
  });
  return isPublic ? headers : withPrivateNoStore(headers);
}

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  let isPublic = false;
  let png: Uint8Array = OG_FALLBACK_PNG;

  try {
    const handle = await getDatabase();
    const resolution = await resolveOgRequest(handle.client, ogParamsFromSearch(url.searchParams));
    isPublic = resolution.kind === "public";
    const model =
      resolution.kind === "public"
        ? buildOgModel("public", resolution.title, resolution.subtitle)
        : buildOgModel("missing");
    png = await renderOgPng(model, null);
  } catch {
    // Any failure (bad slug, satori crash, unreadable font) is the generic sheet.
    isPublic = false;
    png = OG_FALLBACK_PNG;
  }

  return pngResponse(png, baseHeaders(isPublic));
}
