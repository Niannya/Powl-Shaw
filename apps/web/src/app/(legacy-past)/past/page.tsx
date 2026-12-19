import type { Metadata } from "next";
import { RetroPostList } from "@/components/time-machine/RetroPostList";
import { RetroShell } from "@/components/time-machine/RetroShell";
import { getResolvedExtraCopyCached } from "@/lib/ui/site-copy-server";
import { getPastHomeFeed } from "@/server/queries/time-machine";

export const instant = false;

interface PastHomePageProps {
  readonly searchParams: Promise<{
    readonly page?: string | string[];
    readonly s?: string | string[];
  }>;
}

function readSingleParam(value: string | string[] | undefined): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value[0] ?? "";
  return "";
}

export async function generateMetadata({ searchParams }: PastHomePageProps): Promise<Metadata> {
  const [sp, tmCopy] = await Promise.all([searchParams, getResolvedExtraCopyCached("timeMachine")]);
  const query = readSingleParam(sp.s).trim();
  return {
    title: query ? `${tmCopy.feed.searchHeadingPrefix}${query}` : tmCopy.site.title,
    robots: { index: false, follow: false },
  };
}

export default async function PastHomePage({ searchParams }: PastHomePageProps) {
  const [sp, tmCopy] = await Promise.all([searchParams, getResolvedExtraCopyCached("timeMachine")]);
  const rawPage = Number.parseInt(readSingleParam(sp.page), 10);
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : 1;
  const query = readSingleParam(sp.s).trim();

  const { sidebar, feed, query: resolvedQuery } = await getPastHomeFeed(page, query);
  const feedCopy = tmCopy.feed;

  return (
    <RetroShell sidebar={sidebar} searchQuery={resolvedQuery}>
      <RetroPostList
        heading={
          resolvedQuery ? `${feedCopy.searchHeadingPrefix}“${resolvedQuery}”` : feedCopy.homeHeading
        }
        feed={feed}
        baseHref="/past"
        {...(resolvedQuery ? { extraParams: { s: resolvedQuery } } : {})}
        emptyMessage={resolvedQuery ? feedCopy.emptySearch : feedCopy.emptyFeed}
        showBackToHome={resolvedQuery.length > 0}
      />
    </RetroShell>
  );
}
