import { getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";
import type { Metadata } from "next";
import { connection } from "next/server";
import { BreadcrumbBar } from "@/components/editorial/BreadcrumbBar";
import { RouteHeadingFocus } from "@/components/primitives/RouteHeadingFocus";
import { getLabHallViewCached } from "@/server/salon";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const { pages } = await getResolvedSiteCopyCached();
  const view = await getLabHallViewCached(pages.lab);
  return {
    title: view.title,
    description: view.lead,
    robots: { index: false, follow: false },
  };
}

/**
 * `/lab` Static Editorial Catalog Hall (`08 §3.4`, `D73`).
 * The sheet displays five upcoming entries and the planning entry as non-clickable catalog items.
 */
export default async function LabHallPage() {
  await connection();
  const { pages } = await getResolvedSiteCopyCached();
  const view = await getLabHallViewCached(pages.lab);
  const items = [
    ...view.items.filter((item) => item.status !== "planning").slice(0, 5),
    ...view.items.filter((item) => item.status === "planning").slice(0, 1),
  ];

  return (
    <div data-zone="core" className="flex w-full flex-col gap-6">
      <RouteHeadingFocus targetId="lab-hall-heading" />

      <BreadcrumbBar items={[{ label: "首页", href: "/home" }, { label: view.title }]} />

      <section
        aria-labelledby="lab-hall-heading"
        className="border border-[var(--border-hair)] border-t-2 border-t-[var(--accent-vermilion)] bg-[var(--bg-sheet)] px-5 py-7 sm:px-9 sm:py-10"
      >
        <header className="border-b border-[var(--border-hair)] pb-6">
          <p className="m-0 mb-2 font-[family-name:var(--font-mono)] text-[12px] tracking-[0.18em] text-[var(--ink-muted)] uppercase">
            {view.eyebrow}
          </p>
          <h1
            id="lab-hall-heading"
            tabIndex={-1}
            className="m-0 font-[family-name:var(--font-display-serif)] text-[clamp(1.7rem,3vw,2.25rem)] leading-[1.28] font-normal tracking-[0.04em] text-[var(--ink-primary)] outline-none"
          >
            {view.title}
          </h1>
          <p className="mt-3 mb-0 max-w-[44rem] font-[family-name:var(--font-marginalia)] text-[0.95rem] leading-[1.86] text-[var(--ink-secondary)]">
            {view.lead}
          </p>
        </header>

        <ol className="m-0 mt-7 grid list-none grid-cols-1 gap-x-6 gap-y-4 p-0 lg:grid-cols-2">
          {items.map((item, idx) => {
            const isPlanning = item.status === "planning";
            const numeral = String(idx + 1).padStart(2, "0");

            return (
              <li
                key={item.id}
                id={`lab-${item.id}`}
                data-lab-id={item.id}
                data-lab-status={item.status}
                className="flex scroll-mt-[calc(var(--header-main-h)+1.5rem)] flex-col justify-between gap-2.5 border border-[var(--border-hair)] bg-[var(--bg-page)] px-4 py-4 select-text target:border-[var(--border-control)] target:shadow-[var(--shadow-sheet-subtle)]"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                  <div className="flex items-baseline gap-3">
                    <span
                      className={`font-[family-name:var(--font-mono)] text-[12px] tabular-nums ${
                        isPlanning
                          ? "text-[var(--accent-vermilion-ink)]"
                          : "text-[var(--ink-muted)]"
                      }`}
                    >
                      {numeral}
                    </span>
                    <h2 className="m-0 font-[family-name:var(--font-display-serif)] text-[1.12rem] font-normal tracking-[0.03em] text-[var(--ink-primary)]">
                      {item.title}
                    </h2>
                  </div>
                  <span
                    className={`shrink-0 border bg-[var(--bg-sheet)] px-1.5 py-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.08em] ${
                      isPlanning
                        ? "border-[var(--accent-vermilion)] text-[var(--accent-vermilion-ink)]"
                        : "border-[var(--border-hair)] text-[var(--ink-muted)]"
                    }`}
                  >
                    {item.statusLabel}
                  </span>
                </div>
                <p className="m-0 pl-[2.15rem] font-[family-name:var(--font-marginalia)] text-[0.9rem] leading-[1.82] text-[var(--ink-secondary)]">
                  {item.lead}
                </p>
              </li>
            );
          })}
        </ol>
      </section>
    </div>
  );
}
