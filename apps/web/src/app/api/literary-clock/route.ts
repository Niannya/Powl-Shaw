/**
 * 09 §3 R1 — `GET /api/literary-clock`.
 *
 * `?hhmm=0930` is optional; without it the Asia/Shanghai wall clock is used.
 * Malformed values are a 400 (never silently coerced), and the endpoint always
 * returns three quotes — a cold corpus degrades to the built-in static set.
 */
import type { LiteraryClockQuoteDto } from "@powlshaw/contracts";
import { NextResponse } from "next/server";

import {
  getPublishedClockCatalog,
  formatShanghaiClock,
  isValidClockValue,
  loadLiteraryClock,
  staticFallbackQuotes,
} from "../../../server/queries/literary-clock";

export const CLOCK_CACHE_CONTROL = "public, s-maxage=60, stale-while-revalidate=300";

export async function GET(request: Request): Promise<Response> {
  const hhmm = new URL(request.url).searchParams.get("hhmm");
  if (hhmm !== null && !isValidClockValue(hhmm)) {
    return NextResponse.json(
      { error: "invalid_hhmm" },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  let quotes: readonly LiteraryClockQuoteDto[];
  try {
    const catalog = await getPublishedClockCatalog();
    quotes = await loadLiteraryClock(null, hhmm, catalog);
  } catch {
    quotes = staticFallbackQuotes(hhmm ?? formatShanghaiClock(new Date()));
  }
  return NextResponse.json({ quotes }, { headers: { "Cache-Control": CLOCK_CACHE_CONTROL } });
}
