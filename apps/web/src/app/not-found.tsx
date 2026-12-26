import { BreadcrumbBar } from "@/components/editorial/BreadcrumbBar";
import { getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";
import Link from "next/link";
import { BrandMark } from "@/components/primitives/BrandMark";
import { TowerPlate } from "@/components/primitives/TowerPlate";
import { ArictiaButton } from "@/components/primitives/ArictiaButton";

export default async function NotFound() {
  const { errors } = await getResolvedSiteCopyCached();

  return (
    <main className="mx-auto flex min-h-dvh max-w-[46rem] flex-col justify-center bg-[var(--bg-page)] px-6 py-[var(--spacing-3)] text-[var(--ink-primary)]">
      <BreadcrumbBar items={[{ label: "404" }]} />
      <div className="relative border-t-2 border-[var(--ink-primary)] pt-[var(--spacing-2)]">
        <TowerPlate tone="mist" size="masthead" placement="overhang" />

        <div className="relative z-[1] pr-[7.25rem] sm:pr-[8.75rem] lg:pr-[10rem]">
          <div className="mb-[var(--spacing-1)] inline-flex items-center gap-[var(--spacing-h)]">
            <BrandMark size={24} interactiveHover={false} />
            <span
              lang="en"
              className="font-[family-name:var(--font-mono)] text-[12px] tracking-[0.14em] text-[var(--ink-muted)] tabular-nums"
            >
              404
            </span>
          </div>

          <h1 className="m-0 font-[family-name:var(--font-display-serif)] text-[clamp(1.5rem,3vw,2.05rem)] leading-[1.35] font-normal tracking-[0.04em] text-[var(--ink-primary)]">
            {errors.notFoundTitle}
          </h1>
        </div>

        <div className="relative z-[1] mt-[var(--spacing-2)] flex flex-wrap items-center gap-6">
          <ArictiaButton href="/wander" tone="ink" leadingGlyph="✥">
            {errors.notFoundWanderAction}
          </ArictiaButton>
          <Link href="/home" className="ps-spine-action">
            <span>{errors.notFoundHomeAction}</span>
            <span aria-hidden="true" className="ps-spine-action__arrow">
              →
            </span>
          </Link>
        </div>
      </div>
    </main>
  );
}
