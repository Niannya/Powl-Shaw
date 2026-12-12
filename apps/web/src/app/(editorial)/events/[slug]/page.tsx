import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import {
  loadEventVolumePageBundle,
  loadMainEditionEntry,
} from "@/app/(editorial)/_lib/events-data";
import { EventVolumeClient } from "@/components/events/EventVolumeClient";
import { getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";
import { getDatabase } from "@/server/db";
import { loadEventRowBySlug } from "@/server/events/queries";

export const instant = false;

export async function generateMetadata({
  params,
}: Readonly<{ params: Promise<{ slug: string }> }>): Promise<Metadata> {
  const { slug } = await params;
  const [siteCopy, bundle] = await Promise.all([
    getResolvedSiteCopyCached(),
    loadEventVolumePageBundle({ category: "special_event", targetParam: slug }),
  ]);
  if (!bundle) {
    return { title: siteCopy.pages.events.title, robots: { index: false, follow: false } };
  }
  return {
    title: bundle.volume.event.title,
    description: siteCopy.pages.events.lead,
    robots: { index: false, follow: false },
  };
}

export default async function EventSlugPage({
  params,
}: Readonly<{ params: Promise<{ slug: string }> }>) {
  await connection();
  const { slug } = await params;
  const [siteCopy, bundle] = await Promise.all([
    getResolvedSiteCopyCached(),
    loadEventVolumePageBundle({ category: "special_event", targetParam: slug }),
  ]);

  if (!bundle) {
    const handle = await getDatabase();
    const fallbackRow = await loadEventRowBySlug(handle.client, slug);
    if (fallbackRow && fallbackRow.category === "powlshaw_main") {
      if (fallbackRow.status !== "archived") {
        redirect(`/powlshaw/current?${new URLSearchParams({ e: fallbackRow.slug })}`);
      }
      let target = fallbackRow.slug;
      if (fallbackRow.edition_number !== null) {
        const editionEntry = await loadMainEditionEntry(fallbackRow.edition_number);
        target = editionEntry === null ? fallbackRow.slug : String(fallbackRow.edition_number);
      }
      redirect(`/powlshaw/${encodeURIComponent(target)}`);
    }
    notFound();
  }

  // `/events/:slug` is an archive permalink now; a live event always lives at
  // the current-period URL so the archive index never shows an in-progress run.
  if (bundle.volume.event.status !== "archived") {
    redirect(`/events/current?${new URLSearchParams({ e: bundle.volume.event.slug })}`);
  }

  return (
    <EventVolumeClient
      category="special_event"
      volume={bundle.volume}
      wheelItems={bundle.wheelItems}
      activeWheelId={bundle.activeWheelId}
      anthologySlugs={bundle.anthologySlugs}
      askboxItems={bundle.askboxItems}
      workOptions={bundle.workOptions}
      isBlindImmediate={bundle.isBlindImmediate}
      siteCopy={siteCopy}
    />
  );
}
