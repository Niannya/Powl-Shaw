import { NextResponse } from "next/server";
import {
  applyPrivateNoStore,
  PRIVATE_CACHE_CONTROL,
  PRIVATE_PRAGMA,
} from "../proxy/internal-signature";
import { getStorageProvider } from "../storage";
import type { MediaDecision } from "./access";

export const MEDIA_URL_TTL_SECONDS = 120;

/**
 * 01 §4 R4/R5 — a denied media request is still a private response: it must not
 * be stored by the edge or the browser, because the same URL's answer depends on
 * the viewer's session. `Vary: Cookie` is applied with the shared contract.
 */
export function mediaDenied(decision: Extract<MediaDecision, { allow: false }>): NextResponse {
  return NextResponse.json(
    { error: decision.reason },
    { status: decision.status, headers: applyPrivateNoStore(new Headers()) },
  );
}

/** 01 §4 R4 — 307 to a 120s presigned GET; never cache private media. */
export async function mediaRedirect(
  decision: Extract<MediaDecision, { allow: true }>,
  request: Request,
): Promise<NextResponse> {
  const signed = await getStorageProvider().signGetUrl(
    "media",
    decision.storageKey,
    MEDIA_URL_TTL_SECONDS,
  );
  const location = signed.startsWith("http") ? signed : new URL(signed, request.url).toString();
  return new NextResponse(null, {
    status: 307,
    headers: {
      location,
      "cache-control": PRIVATE_CACHE_CONTROL,
      pragma: PRIVATE_PRAGMA,
      vary: "Cookie",
    },
  });
}
