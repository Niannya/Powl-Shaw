import type { Metadata } from "next";
import { SEARCH_PUBLIC_GROUPS, type SearchResponseDto } from "@powlshaw/contracts";
import { getOptionalServerActor } from "@/app/(editorial)/desk/_data";
import { SearchDirectoryClient } from "@/components/search/SearchDirectoryClient";
import { getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";
import { getDatabase } from "@/server/db";
import { searchMyBubbles, searchPublicGroups } from "@/server/queries/search";
import {
  getPublicSearchDirectory,
  parseSearchFilter,
  searchDirectoryWorksForActor,
} from "@/server/queries/search-directory";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const copy = await getResolvedSiteCopyCached();
  return {
    title: copy.pages.search.title,
    description: copy.pages.search.lead,
    robots: { index: false, follow: false },
  };
}

export default async function SearchPage({
  searchParams,
}: Readonly<{ searchParams: Promise<Record<string, string | string[] | undefined>> }>) {
  const [params, siteCopy, actor] = await Promise.all([
    searchParams,
    getResolvedSiteCopyCached(),
    getOptionalServerActor(),
  ]);
  const filter = parseSearchFilter(params);

  let directory;
  let fullTextResults: SearchResponseDto | null = null;

  if (actor) {
    const handle = await getDatabase();
    directory = await searchDirectoryWorksForActor(handle.client, filter, actor);
    if (filter.query.trim().length > 0) {
      const [groups, myBubbles] = await Promise.all([
        searchPublicGroups(handle.client, actor, filter.query, 24),
        searchMyBubbles(handle.client, actor, filter.query, 24),
      ]);
      const totalCount =
        SEARCH_PUBLIC_GROUPS.reduce((sum, key) => sum + groups[key].length, 0) + myBubbles.length;
      fullTextResults = { query: filter.query, totalCount, groups, myBubbles };
    }
  } else {
    directory = await getPublicSearchDirectory(filter);
    if (filter.query.trim().length > 0) {
      const handle = await getDatabase();
      const groups = await searchPublicGroups(handle.client, null, filter.query, 24);
      const totalCount = SEARCH_PUBLIC_GROUPS.reduce((sum, key) => sum + groups[key].length, 0);
      fullTextResults = { query: filter.query, totalCount, groups, myBubbles: null };
    }
  }

  return (
    <SearchDirectoryClient
      directory={directory}
      fullTextResults={fullTextResults}
      siteCopy={siteCopy}
    />
  );
}
