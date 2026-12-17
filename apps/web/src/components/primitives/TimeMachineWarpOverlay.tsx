"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { TimeMachineCrossGlyph } from "@/components/primitives/TimeMachineCrossGlyph";

export type WarpDirection = "to-past" | "to-future";

export interface TimeMachineWarpOverlayProps {
  readonly active: boolean;
  readonly direction: WarpDirection;
  readonly caption: string;
  readonly durationMs?: number;
  readonly onComplete: () => void;
}

const ORIGIN_YEAR = 2026;
const PAST_YEAR = 2021;
const TICK_INDICES = [0, 1, 2, 3, 4, 5] as const;

/**
 * Scheme 1 — Chronicle Year Dial + Fine Progress Rail (`docs/specs/time-machine/design.md §6.2`).
 *
 * - Smoothly eases the B1 summer-fan rotor, chronicle year readout (`2026 ⇄ 2021`),
 *   and 2px vermilion progress track from 0% -> 100%, then triggers `onComplete`.
 * - Zero high-frequency flashing (WCAG 2.3.1 compliant).
 * - Cleans up RAF & portal immediately when deactivated or when Next.js 16 `<Activity>`
 *   hides the originating route tree, eliminating stuck-veil regressions.
 */
export function TimeMachineWarpOverlay({
  active,
  direction,
  caption,
  durationMs = 920,
  onComplete,
}: Readonly<TimeMachineWarpOverlayProps>) {
  const fromYear = direction === "to-past" ? ORIGIN_YEAR : PAST_YEAR;
  const toYear = direction === "to-past" ? PAST_YEAR : ORIGIN_YEAR;

  const [progress, setProgress] = useState(0);
  const [displayYear, setDisplayYear] = useState(fromYear);
  const onCompleteRef = useRef(onComplete);

  useEffect(() => {
    onCompleteRef.current = onComplete;
  }, [onComplete]);

  useEffect(() => {
    if (!active) {
      return;
    }

    let rafId: number | null = null;
    let completed = false;
    const start = window.performance.now();

    const tick = (now: number) => {
      const elapsed = now - start;
      const ratio = Math.min(1, elapsed / durationMs);
      const eased = 1 - Math.pow(1 - ratio, 3);
      setProgress(eased);
      setDisplayYear(Math.round(fromYear + (toYear - fromYear) * eased));

      if (ratio < 1) {
        rafId = window.requestAnimationFrame(tick);
      } else if (!completed) {
        completed = true;
        onCompleteRef.current();
      }
    };

    rafId = window.requestAnimationFrame(tick);

    return () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [active, durationMs, fromYear, toYear]);

  if (!active || typeof document === "undefined") {
    return null;
  }

  const pct = Math.round(progress * 100);
  const modeClass =
    direction === "to-past" ? "ps-tm-warp-stage--to-past" : "ps-tm-warp-stage--to-future";
  const spinClass = direction === "to-past" ? "ps-tm-warp-rotor--ccw" : "ps-tm-warp-rotor--cw";

  return createPortal(
    <div
      role="status"
      aria-live="polite"
      aria-label={caption}
      className={`ps-tm-warp-stage ${modeClass}`}
    >
      <div className="ps-tm-warp-card">
        <span aria-hidden="true" className={`ps-tm-warp-rotor ${spinClass}`}>
          <TimeMachineCrossGlyph size={32} />
        </span>

        <div aria-hidden="true" className="ps-tm-warp-year">
          {displayYear}
        </div>

        <div className="ps-tm-warp-rail-wrap">
          <div
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={pct}
            aria-label={caption}
            className="ps-tm-warp-track"
          >
            <div className="ps-tm-warp-fill" style={{ width: `${pct}%` }} />
            <div aria-hidden="true" className="ps-tm-warp-ticks">
              {TICK_INDICES.map((idx) => (
                <span key={idx} className="ps-tm-warp-tick" />
              ))}
            </div>
          </div>
          <div aria-hidden="true" className="ps-tm-warp-endpoints">
            <span>{fromYear}</span>
            <span>{toYear}</span>
          </div>
        </div>

        <p className="ps-tm-warp-caption">{caption}</p>
      </div>
    </div>,
    document.body,
  );
}
