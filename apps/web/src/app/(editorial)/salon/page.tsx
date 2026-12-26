import type { Metadata } from "next";
import { connection } from "next/server";
import { loadSalonPortalPageData } from "@/app/(editorial)/salon/_data";
import { SalonFoliosPreviewBlock } from "@/components/salon/SalonFoliosPreviewBlock";
import { SalonPortalClient } from "@/components/salon/SalonPortalClient";
import { getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const copy = await getResolvedSiteCopyCached();
  return {
    title: copy.pages.salon.title,
    description: copy.pages.salon.lead,
    robots: { index: false, follow: false },
  };
}

async function SalonPortalStream() {
  const { view, viewer, folios } = await loadSalonPortalPageData();
  return (
    <SalonPortalClient
      view={view}
      foliosSlot={<SalonFoliosPreviewBlock preview={folios} canPin={viewer.canPin} />}
    />
  );
}

export default async function SalonPortalPage() {
  await connection();
  return <SalonPortalStream />;
}
