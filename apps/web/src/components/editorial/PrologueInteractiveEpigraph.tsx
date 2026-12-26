"use client";

import { useState, useSyncExternalStore } from "react";
import { PROLOGUE_EPIGRAPH_LEAD } from "@powlshaw/contracts";

export interface PrologueInteractiveEpigraphProps {
  readonly pool: readonly string[];
  readonly initialLine: string;
}

const noopSubscribe = () => () => {};

function readPrePaintIndexClient(): number | null {
  if (typeof document === "undefined") return null;
  const el = document.getElementById("ps-epigraph");
  const rawIdx = el?.getAttribute("data-epigraph-index");
  if (rawIdx === null || rawIdx === undefined) return 0;
  const parsed = Number.parseInt(rawIdx, 10);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : 0;
}

function readPrePaintIndexServer(): number | null {
  return null;
}

function splitDualInk(line: string): { readonly lead: string; readonly body: string } {
  const normalized = line.startsWith(`“${PROLOGUE_EPIGRAPH_LEAD}”`)
    ? `${PROLOGUE_EPIGRAPH_LEAD}${line.slice(PROLOGUE_EPIGRAPH_LEAD.length + 2)}`
    : line;
  if (normalized.startsWith(PROLOGUE_EPIGRAPH_LEAD)) {
    return {
      lead: PROLOGUE_EPIGRAPH_LEAD,
      body: normalized.slice(PROLOGUE_EPIGRAPH_LEAD.length),
    };
  }
  return { lead: "", body: line };
}

/**
 * V6 Prologue Dual-Ink Epigraph (`09 §2.1`, `D66`, `D74`, `D75`):
 * - SSR outputs `pool[0]` so crawlers and no-JS environments paint immediately with zero CLS.
 * - Frozen `PROLOGUE_EPIGRAPH_INIT_SCRIPT` synchronously swaps to a random pool index before first paint
 *   and stamps `data-epigraph-index` on `#ps-epigraph`.
 * - After hydration, `useSyncExternalStore` reads `data-epigraph-index` cleanly (zero flash, zero effect cascade)
 *   and click/keyboard cycling triggers a `240ms` fade-in (`prefers-reduced-motion: reduce` switches instantly).
 */
export function PrologueInteractiveEpigraph({
  pool,
  initialLine,
}: Readonly<PrologueInteractiveEpigraphProps>) {
  const prePaintIndex = useSyncExternalStore(
    noopSubscribe,
    readPrePaintIndexClient,
    readPrePaintIndexServer,
  );
  const [manualIndex, setManualIndex] = useState<number | null>(null);
  const [cycleSeq, setCycleSeq] = useState<number>(0);

  const effectiveIndex =
    manualIndex !== null
      ? manualIndex
      : prePaintIndex !== null && prePaintIndex < pool.length
        ? prePaintIndex
        : 0;
  const activeLine =
    manualIndex !== null || prePaintIndex !== null
      ? (pool[effectiveIndex] ?? initialLine)
      : initialLine;
  const { lead, body } = splitDualInk(activeLine);

  const handleCycle = () => {
    if (pool.length < 2) return;
    let next = (effectiveIndex + 1) % pool.length;
    if (pool.length > 2) {
      const candidate = Math.floor(Math.random() * pool.length);
      next = candidate === effectiveIndex ? (effectiveIndex + 1) % pool.length : candidate;
    }
    setManualIndex(next);
    setCycleSeq((seq) => seq + 1);
  };

  return (
    <button
      type="button"
      onClick={handleCycle}
      disabled={pool.length < 2}
      aria-label="轻点切换下一句门廊短句"
      className="group m-0 mt-7 flex min-h-[calc(2*var(--lh))] max-w-[26rem] cursor-pointer items-center justify-center border-0 bg-transparent px-2 py-1 text-center font-[family-name:var(--font-marginalia)] text-[1rem] leading-[1.85] tracking-[0.02em] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--ink-primary)] disabled:cursor-default sm:mt-8"
    >
      <span
        id="ps-epigraph"
        data-epigraph-index={String(effectiveIndex)}
        suppressHydrationWarning
        className="ps-epigraph-balance"
      >
        <span key={cycleSeq} className={cycleSeq > 0 ? "ps-epigraph-fade inline" : "inline"}>
          <span
            id="ps-epigraph-lead"
            className="text-[var(--ink-muted)] transition-colors duration-[180ms] group-hover:text-[var(--ink-secondary)]"
            suppressHydrationWarning
          >
            {lead}
          </span>
          <span
            id="ps-epigraph-body"
            className="text-[var(--ink-primary)]"
            suppressHydrationWarning
          >
            {body}
          </span>
        </span>
      </span>
    </button>
  );
}
