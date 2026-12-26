import type { Metadata } from "next";
import { connection } from "next/server";
import {
  loadSalonThreadsPageData,
  parseSalonSmartFilter,
  parseSalonSort,
} from "@/app/(editorial)/salon/_data";
import { SalonThreadsClient } from "@/components/salon/SalonThreadsClient";
import { getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const copy = await getResolvedSiteCopyCached();
  return {
    title: `${copy.pages.salon.threadsHeading} · ${copy.pages.salon.title}`,
    description: copy.pages.salon.lead,
    robots: { index: false, follow: false },
  };
}

interface SalonThreadsPageProps {
  readonly searchParams: Promise<{
    readonly filter?: string | string[];
    readonly sort?: string | string[];
    readonly cursor?: string | string[];
  }>;
}

function firstParam(value: string | string[] | undefined): string | undefined {
  if (typeof value === "string" && value.trim().length > 0) return value.trim();
  if (Array.isArray(value) && typeof value[0] === "string" && value[0].trim().length > 0) {
    return value[0].trim();
  }
  return undefined;
}

export default async function SalonThreadsPage({ searchParams }: Readonly<SalonThreadsPageProps>) {
  await connection();
  const sp = await searchParams;
  const { view, viewer } = await loadSalonThreadsPageData({
    smartFilter: parseSalonSmartFilter(firstParam(sp.filter)),
    sort: parseSalonSort(firstParam(sp.sort)),
    cursor: firstParam(sp.cursor) ?? null,
  });
  return (
    <SalonThreadsClient
      view={view}
      isLoggedIn={viewer.actor !== null}
      ownAuthors={viewer.ownAuthors}
    />
  );
}
