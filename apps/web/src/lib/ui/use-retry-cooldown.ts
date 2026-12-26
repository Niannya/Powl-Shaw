"use client";

import { useCallback, useEffect, useState } from "react";
import { normalizeRetryAfterSeconds } from "@/lib/ui/rate-limit-notice";

/**
 * Client countdown state for 429 rate-limit cooldowns (`M7` / `R6`).
 * Ticks down once per second without synchronous `setState` inside an effect.
 */
export function useRetryCooldown() {
  const [cooldownSeconds, setCooldownSeconds] = useState(0);

  useEffect(() => {
    if (cooldownSeconds <= 0) return;
    const timer = window.setTimeout(() => {
      setCooldownSeconds((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [cooldownSeconds]);

  const startCooldown = useCallback((seconds: number | null | undefined) => {
    const normalized = normalizeRetryAfterSeconds(seconds);
    if (normalized !== null) {
      setCooldownSeconds(normalized);
    }
  }, []);

  const clearCooldown = useCallback(() => {
    setCooldownSeconds(0);
  }, []);

  return { cooldownSeconds, startCooldown, clearCooldown } as const;
}
