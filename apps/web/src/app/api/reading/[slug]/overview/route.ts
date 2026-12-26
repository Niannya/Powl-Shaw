/**
 * P5.2 — `GET /api/reading/[slug]/overview`.
 *
 * Public and cache-safe: never contains member names or individual progress
 * rows, so it may be shared between guests (`07 §3.2`).
 */
import { NextResponse } from "next/server";

import { getDatabase } from "../../../../../server/db";
import { PRIVATE_VARY } from "../../../../../server/http/private-response";
import { loadReadingBookOverview } from "../../../../../server/reading/queries";

// A cached overview must not outlive the live book status after a takedown.
export const OVERVIEW_CACHE_CONTROL = "public, max-age=0, s-maxage=0, must-revalidate";

export async function GET(
  _request: Request,
  context: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const { slug } = await context.params;
  const handle = await getDatabase();
  const overview = await loadReadingBookOverview(handle.client, slug);
  if (!overview) {
    return NextResponse.json(
      { error: "not_found" },
      { status: 404, headers: { "cache-control": "no-store", vary: PRIVATE_VARY } },
    );
  }
  return NextResponse.json(overview, {
    headers: { "cache-control": OVERVIEW_CACHE_CONTROL, vary: PRIVATE_VARY },
  });
}
