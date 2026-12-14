import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { loadEventVolumePageBundle } from "@/app/(editorial)/_lib/events-data";
import { EventVolumeClient } from "@/components/events/EventVolumeClient";
import { getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";

export const instant = false;

export async function generateMetadata({
  params,
}: Readonly<{ params: Promise<{ edition: string }> }>): Promise<Metadata> {
  const { edition } = await params;
  const [siteCopy, bundle] = await Promise.all([
    getResolvedSiteCopyCached(),
    loadEventVolumePageBundle({ category: "powlshaw_main", targetParam: edition }),
  ]);
  if (!bundle) {
    return { title: siteCopy.pages.powlshaw.title, robots: { index: false, follow: false } };
  }
  return {
    title: bundle.volume.event.title,
    description: siteCopy.pages.powlshaw.lead,
    robots: { index: false, follow: false },
  };
}

export default async function PowlshawEditionPage({
  params,
}: Readonly<{ params: Promise<{ edition: string }> }>) {
  await connection();
  const { edition } = await params;
  const [siteCopy, bundle] = await Promise.all([
    getResolvedSiteCopyCached(),
    loadEventVolumePageBundle({ category: "powlshaw_main", targetParam: edition }),
  ]);

  if (!bundle) {
    notFound();
  }

  if (bundle.editionActive || bundle.volume.event.status !== "archived") {
    redirect(`/powlshaw/current?${new URLSearchParams({ e: bundle.volume.event.slug })}`);
  }

  const numeral =
    bundle.volume.event.editionNumber !== null
      ? String(bundle.volume.event.editionNumber)
      : undefined;

  return (
    <EventVolumeClient
      category="powlshaw_main"
      volume={bundle.volume}
      wheelItems={bundle.wheelItems}
      activeWheelId={bundle.activeWheelId}
      anthologySlugs={bundle.anthologySlugs}
      askboxItems={bundle.askboxItems}
      workOptions={bundle.workOptions}
      isBlindImmediate={bundle.isBlindImmediate}
      focusViewTransitionName={numeral ? `ps-edition-${numeral}` : undefined}
      siteCopy={siteCopy}
    />
  );
}
