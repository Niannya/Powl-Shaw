"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useRouter } from "next/navigation";
import { TIME_MACHINE_COPY } from "@/config/time-machine-copy";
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
 * Prologue bottom-left Time Machine trigger (`docs/specs/time-machine/design.md §6`).
 *
 * - Uses the B1 slender 4-blade summer fan cross matching the bottom-right audio feather.
 * - Hover / focus / coarse-first-tap spins counter-clockwise at continuous high speed and
 *   unveils 「回到过去」 without shifting the centered colophon (`CLS = 0`).
 * - Click launches the Scheme 1 Chronicle Year Dial (`2026 -> 2021`) warp overlay.
 * - Derives active warp state from `pathname` and clears it on `<Activity>` cleanup so
 *   round-trip navigation (`/` <-> `/past`) can never stick on an overlay.
 */
export function PrologueTimeMachineTrigger({ className = "" }: Readonly<{ className?: string }>) {
  const router = useRouter();
  const pathname = useClientPathname();
  const rootRef = useRef<HTMLDivElement>(null);
  const failsafeRef = useRef<number | null>(null);
  const lastPointerTypeRef = useRef<string>("mouse");

  const [armedOnPath, setArmedOnPath] = useState<string | null>(null);
  const [warpingFromPath, setWarpingFromPath] = useState<string | null>(null);

  const armed = armedOnPath === pathname;
  const warping = warpingFromPath === pathname;
  const copy = TIME_MACHINE_COPY.prologue;

  const clearFailsafe = useCallback(() => {
    if (failsafeRef.current !== null) {
      window.clearTimeout(failsafeRef.current);
      failsafeRef.current = null;
    }
  }, []);

  // Cleanup runs when leaving `/` or when React 19 `<Activity>` hides this route tree.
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
      if (event.key === "Escape") {
        setArmedOnPath(null);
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

  const handleWarpComplete = useCallback(() => {
    clearFailsafe();
    router.push("/past");
    failsafeRef.current = window.setTimeout(() => {
      failsafeRef.current = null;
      setWarpingFromPath(null);
      setArmedOnPath(null);
    }, FAILSAFE_RESET_MS);
  }, [clearFailsafe, router]);

  const launchWarp = () => {
    if (warping) return;
    prefetchPast();
    if (prefersReducedMotion()) {
      setArmedOnPath(null);
      router.push("/past");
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
          <TimeMachineCrossGlyph size={19} />
        </span>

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

      <TimeMachineWarpOverlay
        active={warping}
        direction="to-past"
        caption={copy.triggerLabel}
        durationMs={WARP_DURATION_MS}
        onComplete={handleWarpComplete}
      />
    </div>
  );
}
