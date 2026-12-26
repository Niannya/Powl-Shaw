"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useRouter } from "next/navigation";
import { useExtraCopy } from "@/lib/ui/site-copy-context";
import { TimeMachineCrossGlyph } from "@/components/primitives/TimeMachineCrossGlyph";
import { TimeMachineWarpOverlay } from "@/components/primitives/TimeMachineWarpOverlay";
import { useClientPathname } from "@/lib/ui/client-pathname";

const WARP_DURATION_MS = 920;
const FAILSAFE_RESET_MS = 1800;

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
 * Scheme H1 — Frameless quiet Time Machine anchor embedded in the top-right of the
 * R1 retro WordPress masthead (`docs/specs/time-machine/design.md §6.5`).
 * Spins the B1 summer-fan clockwise on hover/focus/arm, unveils 「· 穿越未来 →」,
 * and launches the Chronicle Year Dial (`2021 -> 2026`) back to `/`.
 */
export function TimeMachineReturnButton() {
  const router = useRouter();
  const pathname = useClientPathname();
  const rootRef = useRef<HTMLDivElement>(null);
  const failsafeRef = useRef<number | null>(null);
  const lastPointerTypeRef = useRef<string>("mouse");

  const [armedOnPath, setArmedOnPath] = useState<string | null>(null);
  const [warpingFromPath, setWarpingFromPath] = useState<string | null>(null);

  const armed = armedOnPath === pathname;
  const warping = warpingFromPath === pathname;
  const copy = useExtraCopy("timeMachine").returnAnchor;

  const clearFailsafe = useCallback(() => {
    if (failsafeRef.current !== null) {
      window.clearTimeout(failsafeRef.current);
      failsafeRef.current = null;
    }
  }, []);

  // Reset transient state on route change and React 19 `<Activity>` hide cycle.
  useEffect(() => {
    return () => {
      clearFailsafe();
      setWarpingFromPath(null);
      setArmedOnPath(null);
    };
  }, [pathname, clearFailsafe]);

  useEffect(() => {
    if (!armed) return;
    const onPointerDownOutside = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setArmedOnPath(null);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setArmedOnPath(null);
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

  const handleWarpComplete = useCallback(() => {
    clearFailsafe();
    router.push("/");
    failsafeRef.current = window.setTimeout(() => {
      failsafeRef.current = null;
      setWarpingFromPath(null);
      setArmedOnPath(null);
    }, FAILSAFE_RESET_MS);
  }, [clearFailsafe, router]);

  const launchReturnWarp = () => {
    if (warping) return;
    prefetchPrologue();
    if (prefersReducedMotion()) {
      setArmedOnPath(null);
      router.push("/");
      return;
    }
    setWarpingFromPath(pathname);
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    lastPointerTypeRef.current = event.pointerType;
  };

  const handleClick = () => {
    if (warping) return;
    const touchLike = lastPointerTypeRef.current === "touch" || isCoarsePointer();
    if (touchLike && !armed) {
      setArmedOnPath(pathname);
      prefetchPrologue();
      return;
    }
    launchReturnWarp();
  };

  return (
    <div ref={rootRef} className="wp-future-slot">
      {/* Invisible static spacer reserves exact quiet-state footprint so expansion causes zero layout shift. */}
      <span aria-hidden="true" className="wp-future-slot__spacer">
        <span className="wp-future-anchor__cross">
          <TimeMachineCrossGlyph size={17} />
        </span>
        <span>{copy.idleLabel}</span>
      </span>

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
          <TimeMachineCrossGlyph size={17} />
        </span>
        <span className="wp-future-anchor__labels">
          <span className="wp-future-anchor__idle">{copy.idleLabel}</span>
          <span className="wp-future-anchor__reveal">
            <span className="wp-future-anchor__reveal-text">· {copy.activeLabel} →</span>
          </span>
        </span>
      </button>

      <span role="status" aria-live="polite" className="sr-only">
        {warping ? copy.warpingAnnouncement : armed ? copy.armedHint : ""}
      </span>

      <TimeMachineWarpOverlay
        active={warping}
        direction="to-future"
        caption={copy.activeLabel}
        durationMs={WARP_DURATION_MS}
        onComplete={handleWarpComplete}
      />
    </div>
  );
}
