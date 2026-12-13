import { BreadcrumbBar } from "@/components/editorial/BreadcrumbBar";
import type { Metadata } from "next";
import { loadEventVolumePageBundle } from "@/app/(editorial)/_lib/events-data";
import { EventVolumeClient } from "@/components/events/EventVolumeClient";
import { EmptyState, RouteHeadingFocus } from "@/components/primitives";
import { getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const copy = await getResolvedSiteCopyCached();
  return {
    title: copy.pages.events.title,
    description: copy.pages.events.lead,
    robots: { index: true, follow: true },
  };
}

export default async function EventsIndexPage() {
  const [siteCopy, bundle] = await Promise.all([
    getResolvedSiteCopyCached(),
    loadEventVolumePageBundle({ category: "special_event" }),
  ]);

  if (!bundle) {
    return (
      <div className="w-full border border-[var(--border-hair)] border-t-2 border-t-[var(--accent-vermilion)] bg-[var(--bg-sheet)] px-6 py-10">
        <BreadcrumbBar items={[{ label: siteCopy.pages.events.title }]} />
        <RouteHeadingFocus targetId="events-empty-heading" />
        <h1
          id="events-empty-heading"
          tabIndex={-1}
          className="m-0 mb-6 font-[family-name:var(--font-display-serif)] text-[1.8rem] font-normal text-[var(--ink-primary)] outline-none"
        >
          {siteCopy.pages.events.title}
        </h1>
        <EmptyState message={siteCopy.empty.specialEvents} />
      </div>
    );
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
