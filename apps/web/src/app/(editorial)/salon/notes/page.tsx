import type { Metadata } from "next";
import { connection } from "next/server";
import { loadSalonNotesPageData } from "@/app/(editorial)/salon/_data";
import { SalonNotesClient } from "@/components/salon/SalonNotesClient";
import { getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const copy = await getResolvedSiteCopyCached();
  return {
    title: `${copy.pages.salon.notesHeading} · ${copy.pages.salon.title}`,
    description: copy.pages.salon.lead,
    robots: { index: false, follow: false },
  };
}

interface SalonNotesPageProps {
  readonly searchParams: Promise<{
    readonly month?: string | string[];
    readonly cursor?: string | string[];
  }>;
}

function firstParam(value: string | string[] | undefined): string | null {
  if (typeof value === "string" && value.trim().length > 0) return value.trim();
  if (Array.isArray(value) && typeof value[0] === "string" && value[0].trim().length > 0) {
    return value[0].trim();
  }
  return null;
}

export default async function SalonNotesPage({ searchParams }: Readonly<SalonNotesPageProps>) {
  await connection();
  const sp = await searchParams;
  const { view, viewer } = await loadSalonNotesPageData({
    month: firstParam(sp.month),
    cursor: firstParam(sp.cursor),
  });
  return (
    <SalonNotesClient
      view={view}
      isLoggedIn={viewer.actor !== null}
      ownAuthors={viewer.ownAuthors}
    />
  );
}
