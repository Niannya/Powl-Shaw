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
 * Header-right "Time Machine · Travel to the Future" anchor embedded inside the
 * 2021 WordPress retro site (`/past/**`). Spins clockwise on hover/focus/arm and
 * warps back to `/` (the modern PowlShaw prologue).
 */
export function TimeMachineReturnButton() {
  const router = useRouter();
  const rootRef = useRef<HTMLDivElement>(null);
  const timerRef = useRef<number | null>(null);
  const lastPointerTypeRef = useRef<string>("mouse");

  const [armed, setArmed] = useState(false);
  const [warping, setWarping] = useState(false);

  const copy = TIME_MACHINE_COPY.returnAnchor;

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
      if (event.key === "Escape") setArmed(false);
    };
    document.addEventListener("pointerdown", onPointerDownOutside);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDownOutside);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [armed]);

  const prefetchPrologue = () => {
    router.prefetch("/");
  };

  const launchReturnWarp = () => {
    if (warping) return;
    prefetchPrologue();
    if (prefersReducedMotion()) {
      router.push("/");
      return;
    }
    setWarping(true);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      router.push("/");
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
      prefetchPrologue();
      return;
    }
    launchReturnWarp();
  };

  return (
    <div ref={rootRef} className="inline-flex items-center">
      <button
        type="button"
        onPointerDown={handlePointerDown}
        onMouseEnter={prefetchPrologue}
        onFocus={prefetchPrologue}
        onClick={handleClick}
        data-tm-armed={armed ? "true" : "false"}
        data-tm-warping={warping ? "true" : "false"}
        aria-label={copy.ariaLabel}
        aria-expanded={armed}
        aria-busy={warping || undefined}
        title={copy.ariaLabel}
        className="wp-future-anchor"
      >
        <span aria-hidden="true" className="wp-future-anchor__cross">
          <TimeMachineCrossGlyph size={16} />
        </span>
        <span className="wp-future-anchor__labels">
          <span className="wp-future-anchor__idle">{copy.idleLabel}</span>
          <span aria-hidden="true" className="wp-future-anchor__sep" />
          <span className="wp-future-anchor__reveal">
            <span className="wp-future-anchor__reveal-text">{copy.activeLabel} →</span>
          </span>
        </span>
      </button>

      <span role="status" aria-live="polite" className="sr-only">
        {warping ? copy.warpingAnnouncement : armed ? copy.armedHint : ""}
      </span>

      {warping ? (
        <div aria-hidden="true" className="ps-tm-warp-veil ps-tm-warp-veil--to-future" />
      ) : null}
    </div>
  );
}
