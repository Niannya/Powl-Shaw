"use client";

import { BreadcrumbBar } from "@/components/editorial/BreadcrumbBar";
import { RouteHeadingFocus } from "@/components/primitives/RouteHeadingFocus";
import { useExtraCopy } from "@/lib/ui/site-copy-context";

export function RoomHeading({
  title,
  eyebrow,
  id,
}: Readonly<{ title: string; eyebrow: string; id: string }>) {
  const p3Copy = useExtraCopy("p3");
  return (
    <>
      <RouteHeadingFocus targetId={id} />
      <BreadcrumbBar
        items={[{ label: p3Copy.search.modalQuickHome, href: "/home" }, { label: title }]}
      />
      <header className="flex flex-col gap-2 border-b border-[var(--border-hair)] pb-4">
        <p className="m-0 font-[family-name:var(--font-marginalia)] text-[0.9rem] tracking-[0.08em] text-[var(--zone-wander-ink)]">
          {eyebrow}
        </p>
        <h1
          id={id}
          tabIndex={-1}
          className="m-0 font-[family-name:var(--font-display-serif)] text-[clamp(1.65rem,2.6vw,2.15rem)] leading-[1.25] font-normal tracking-[0.04em] text-[var(--ink-primary)] outline-none"
        >
          {title}
        </h1>
      </header>
    </>
  );
}
