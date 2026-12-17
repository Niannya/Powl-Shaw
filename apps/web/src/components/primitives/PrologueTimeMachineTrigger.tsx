"use client";

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useRouter } from "next/navigation";
import { TIME_MACHINE_COPY } from "@/config/time-machine-copy";
import { TimeMachineCrossGlyph } from "@/components/primitives/TimeMachineCrossGlyph";

const WARP_DURATION_MS = 380;

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function isCoarsePointer(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(pointer: coarse)").matches
  );
}

/**
 * Prologue bottom-left Time Machine trigger (`docs/specs/time-machine/design.md`).
 *
 * - Rests quietly as an engraved hairline cross mirroring `PrologueAudioFeather`.
 * - On fine-pointer hover / keyboard focus: turns vermilion/kiln-red, spins
 *   counter-clockwise at continuous high speed, and slowly glides open 「回到过去」
 *   without shifting the centered `POWLSHAW · EST. 2017` colophon (`CLS = 0`).
 * - On coarse/touch pointers: first tap arms spin + reveals 「回到过去」, second tap
 *   launches the 380ms smooth warp transition to `/past`; outside tap or Escape disarms.
 * - Under `prefers-reduced-motion: reduce`: zero rotation/veil delay, instant jump.
 */
export function PrologueTimeMachineTrigger({ className = "" }: Readonly<{ className?: string }>) {
  const router = useRouter();
  const rootRef = useRef<HTMLDivElement>(null);
  const timerRef = useRef<number | null>(null);
  const lastPointerTypeRef = useRef<string>("mouse");

  const [armed, setArmed] = useState(false);
  const [warping, setWarping] = useState(false);

  const copy = TIME_MACHINE_COPY.prologue;

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!armed) return;
    const onPointerDownOutside = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setArmed(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setArmed(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDownOutside);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDownOutside);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [armed]);

  const prefetchPast = () => {
    router.prefetch("/past");
  };

  const launchWarp = () => {
    if (warping) return;
    prefetchPast();
    if (prefersReducedMotion()) {
      router.push("/past");
      return;
    }
    setWarping(true);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      router.push("/past");
    }, WARP_DURATION_MS);
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    lastPointerTypeRef.current = event.pointerType;
  };

  const handleClick = () => {
    if (warping) return;
    const touchLike = lastPointerTypeRef.current === "touch" || isCoarsePointer();
    if (touchLike && !armed) {
      setArmed(true);
      prefetchPast();
      return;
    }
    launchWarp();
  };

  return (
    <div
      ref={rootRef}
      data-tm-armed={armed ? "true" : "false"}
      data-tm-warping={warping ? "true" : "false"}
      className={`ps-tm-prologue relative inline-flex items-center ${className}`.trim()}
    >
      <button
        type="button"
        onPointerDown={handlePointerDown}
        onMouseEnter={prefetchPast}
        onFocus={prefetchPast}
        onClick={handleClick}
        aria-label={copy.triggerAriaLabel}
        aria-expanded={armed}
        aria-busy={warping || undefined}
        title={copy.triggerLabel}
        className="ps-tm-trigger relative inline-flex h-[34px] w-[34px] items-center justify-center max-sm:h-[44px] max-sm:w-[44px]"
      >
        <span
          aria-hidden="true"
          className="ps-tm-cross-rotor inline-flex items-center justify-center"
        >
          <TimeMachineCrossGlyph size={18} />
        </span>

        {/* Smoothly revealed "回到过去" label — positioned outside the 34px flow box so centered colophon never shifts */}
        <span aria-hidden="true" className="ps-tm-reveal-rail">
          <span className="ps-tm-reveal-inner">
            <span className="ps-tm-reveal-rule" />
            <span className="ps-tm-reveal-text">{copy.triggerLabel}</span>
          </span>
        </span>
      </button>

      <span role="status" aria-live="polite" className="sr-only">
        {warping ? copy.warpingAnnouncement : armed ? copy.triggerArmedHint : ""}
      </span>

      {warping ? (
        <div aria-hidden="true" className="ps-tm-warp-veil ps-tm-warp-veil--to-past" />
      ) : null}
    </div>
  );
}
