/**
 * 09 §2.4 / T3.6 — `GET /api/search`.
 *
 * Query parsing is delegated to the directory owner (`parseSearchFilter`) so
 * the hit groups and the `/search` listing page can never drift apart. The
 * response is the 6+1 `SearchResponseDto` (D73: no `lore` group).
 */
import { SEARCH_PUBLIC_GROUPS, type SearchResponseDto } from "@powlshaw/contracts";
import { NextResponse } from "next/server";

import { getDatabase } from "../../../server/db";
import { resolveActor } from "../../../server/auth/session";
import { PRIVATE_VARY, privateJson } from "../../../server/http/private-response";
import { searchMyBubbles, searchPublicGroups } from "../../../server/queries/search";
import { parseSearchFilter } from "../../../server/queries/search-directory";

export const SEARCH_CACHE_CONTROL_PUBLIC = "public, s-maxage=30, stale-while-revalidate=120";

export async function GET(request: Request): Promise<Response> {
  const handle = await getDatabase();
  const url = new URL(request.url);
  const filter = parseSearchFilter(url.searchParams);
  const actor = await resolveActor(handle.client, request);

  const scope = url.searchParams.get("scope") === "works" ? "works" : "all";
  const groups = await searchPublicGroups(handle.client, actor, filter.query, undefined, scope);
  const myBubbles =
    actor === null || scope === "works"
      ? null
      : await searchMyBubbles(handle.client, actor, filter.query);
  const totalCount =
    SEARCH_PUBLIC_GROUPS.reduce((sum, key) => sum + groups[key].length, 0) +
    (myBubbles?.length ?? 0);

  const body: SearchResponseDto = {
    query: filter.query,
    totalCount,
    groups,
    myBubbles,
  };

  if (actor !== null) return privateJson(body);
  return NextResponse.json(body, {
    // This URL also serves a private member response. Partition the public variant by cookie.
    headers: { "Cache-Control": SEARCH_CACHE_CONTROL_PUBLIC, Vary: PRIVATE_VARY },
  });
}
