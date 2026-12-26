import { BreadcrumbBar } from "@/components/editorial/BreadcrumbBar";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { loadCurrentPeriodPage } from "@/app/(editorial)/_lib/events-data";
import { EventVolumeClient } from "@/components/events/EventVolumeClient";
import { EmptyState, RouteHeadingFocus } from "@/components/primitives";
import { getResolvedExtraCopyCached, getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const [copy, p4] = await Promise.all([
    getResolvedSiteCopyCached(),
    getResolvedExtraCopyCached("p4"),
  ]);
  return {
    title: `${p4.events.currentPeriodPowlshawTitle} · ${copy.pages.powlshaw.title}`,
    description: copy.pages.powlshaw.lead,
    robots: { index: true, follow: true },
  };
}

export default async function CurrentPowlshawPage({
  searchParams,
}: Readonly<{ searchParams: Promise<{ e?: string }> }>) {
  const query = await searchParams;
  const targetParam = typeof query.e === "string" ? query.e.trim() : null;
  const [siteCopy, p4, eventCopy, page] = await Promise.all([
    getResolvedSiteCopyCached(),
    getResolvedExtraCopyCached("p4"),
    getResolvedExtraCopyCached("eventsExtra"),
    loadCurrentPeriodPage({ category: "powlshaw_main", targetParam }),
  ]);

  if (page.kind === "missing") notFound();
  if (page.kind === "redirect") redirect(page.href);

  if (page.kind === "empty") {
    return (
      <div className="w-full border border-[var(--border-hair)] border-t-2 border-t-[var(--accent-vermilion)] bg-[var(--bg-sheet)] px-6 py-10">
        <BreadcrumbBar items={[{ label: p4.events.currentPeriodPowlshawTitle }]} />
        <RouteHeadingFocus targetId="current-powlshaw-heading" />
        <h1
          id="current-powlshaw-heading"
          tabIndex={-1}
          className="m-0 mb-6 font-[family-name:var(--font-display-serif)] text-[1.8rem] font-normal text-[var(--ink-primary)] outline-none"
        >
          {p4.events.currentPeriodPowlshawTitle}
        </h1>
        <EmptyState message={siteCopy.empty.currentPeriod} />
        <p className="mt-6 mb-0">
          <Link href={page.latestArchiveHref} className="ps-spine-action ps-tap-44">
            {page.hasArchive ? eventCopy.latestArchive : p4.events.archiveIndexLink}
          </Link>
        </p>
      </div>
    );
  }

  const activeItem = page.bundle.wheelItems.find((item) => item.id === page.bundle.activeWheelId);
  const numeral = page.bundle.volume.event.editionNumber ?? activeItem?.editionNumber ?? null;

  return (
    <EventVolumeClient
      category="powlshaw_main"
      volume={page.bundle.volume}
      wheelItems={page.bundle.wheelItems}
      activeWheelId={page.bundle.activeWheelId}
      anthologySlugs={page.bundle.anthologySlugs}
      askboxItems={page.bundle.askboxItems}
      isBlindImmediate={page.bundle.isBlindImmediate}
      focusViewTransitionName={numeral === null ? undefined : `ps-edition-${numeral}`}
      periodScope="current"
      siteCopy={siteCopy}
    />
  );
}
