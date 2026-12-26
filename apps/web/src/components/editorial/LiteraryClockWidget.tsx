"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import type { LiteraryClockQuoteDto } from "@powlshaw/contracts";

/**
 * Per-minute memo shared across mounts. Caching the in-flight promise (not just
 * the response) is what keeps React StrictMode's near-simultaneous double mount
 * down to a single request.
 */
let clockMemo: { hhmm: string; promise: Promise<readonly LiteraryClockQuoteDto[]> } | null = null;

function loadClockQuotes(hhmm: string): Promise<readonly LiteraryClockQuoteDto[]> {
  if (clockMemo?.hhmm === hhmm) return clockMemo.promise;
  const promise = (async () => {
    const clockInit: RequestInit & { priority?: "high" | "low" | "auto" } = {
      priority: "low",
    };
    const res = await fetch(`/api/literary-clock?hhmm=${encodeURIComponent(hhmm)}`, clockInit);
    if (!res.ok) throw new Error(`Literary clock request failed with ${res.status}`);
    const payload = (await res.json()) as { quotes?: readonly LiteraryClockQuoteDto[] };
    return payload.quotes ?? ([] as readonly LiteraryClockQuoteDto[]);
  })();
  clockMemo = { hhmm, promise };
  void promise.catch(() => {
    if (clockMemo?.promise === promise) clockMemo = null;
  });
  return promise;
}

export interface LiteraryClockWidgetProps {
  readonly initialQuote: LiteraryClockQuoteDto | null;
}

type ClockLoadState = "pending" | "ready" | "empty" | "error";

function formatCurrentHhmm(date: Date): { readonly hhmm: string; readonly display: string } {
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return { hhmm: `${hours}${minutes}`, display: `${hours}:${minutes}` };
}

function isSiteWorkQuote(entry: LiteraryClockQuoteDto): boolean {
  return (
    entry.workSlug !== null &&
    entry.workSlug.length > 0 &&
    (entry.quoteBefore.length > 0 ||
      entry.matchedTimePhrase.length > 0 ||
      entry.quoteAfter.length > 0)
  );
}

function pickSiteWorkQuote(quotes: readonly LiteraryClockQuoteDto[]): LiteraryClockQuoteDto | null {
  const siteQuotes = quotes.filter(isSiteWorkQuote);
  if (siteQuotes.length === 0) return null;
  const matched = siteQuotes.filter((entry) => entry.kind === "matched");
  const pool = matched.length > 0 ? matched : siteQuotes;
  const index = Math.floor(Math.random() * pool.length);
  return pool[index] ?? pool[0] ?? null;
}

/**
 * Pure-Whitespace Literary Clock (`09 §2.2`, `09 §3 R1`):
 * - Queries `GET /api/literary-clock?hhmm=HHMM` on client mount and every minute boundary.
 * - Strictly displays published in-site works only (exact ±15 min match first, otherwise a random in-site work).
 * - Never displays off-site fallback lines; keeps a stable row when the visible site corpus is empty.
 */
export function LiteraryClockWidget({ initialQuote }: Readonly<LiteraryClockWidgetProps>) {
  const validInitial = initialQuote && isSiteWorkQuote(initialQuote) ? initialQuote : null;
  const [quote, setQuote] = useState<LiteraryClockQuoteDto | null>(validInitial);
  const [loadState, setLoadState] = useState<ClockLoadState>(validInitial ? "ready" : "pending");
  const [clockDisplay, setClockDisplay] = useState<string>(validInitial?.timeLabel ?? "");
  const quoteStateRef = useRef<LiteraryClockQuoteDto | null>(quote);
  const quoteRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    quoteStateRef.current = quote;
  }, [quote]);

  useLayoutEffect(() => {
    const paragraph = quoteRef.current;
    if (!paragraph) return;

    const updateAlignment = () => {
      const height = paragraph.getBoundingClientRect().height;
      const lineHeight = Number.parseFloat(window.getComputedStyle(paragraph).lineHeight);
      const isSingleLine = lineHeight > 0 && height > 0 && height <= lineHeight * 1.45;
      paragraph.toggleAttribute("data-single-line", isSingleLine);
    };

    updateAlignment();
    if (typeof ResizeObserver === "undefined") return;

    const observer = new ResizeObserver(updateAlignment);
    observer.observe(paragraph);
    return () => observer.disconnect();
  }, [quote, loadState]);

  useEffect(() => {
    let active = true;

    let timeoutId: number | null = null;
    let minute = -1;

    const syncClock = async (requested: number) => {
      const { hhmm, display } = formatCurrentHhmm(new Date());
      if (active) {
        if (quoteStateRef.current === null) setClockDisplay(display);
        setLoadState((current) => (current === "ready" ? current : "pending"));
      }
      try {
        const quotes = await loadClockQuotes(hhmm);
        const picked = pickSiteWorkQuote(quotes);
        if (active && minute === requested) {
          setClockDisplay(display);
          setQuote(picked);
          setLoadState(picked ? "ready" : "empty");
        }
      } catch {
        if (active && minute === requested) {
          if (quoteStateRef.current === null) setClockDisplay(display);
          setLoadState("error");
        }
      }
    };

    const schedule = () => {
      if (timeoutId !== null) window.clearTimeout(timeoutId);
      if (document.visibilityState === "hidden") return;
      const now = Date.now();
      const current = Math.floor(now / 60_000);
      if (minute !== current) {
        minute = current;
        void syncClock(current);
      }
      timeoutId = window.setTimeout(schedule, 60_000 - (now % 60_000) + 50);
    };
    schedule();
    document.addEventListener("visibilitychange", schedule);
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", schedule);
      if (timeoutId !== null) window.clearTimeout(timeoutId);
    };
  }, []);

  const shownTime = clockDisplay || quote?.timeLabel || "";
  const fallbackMessage =
    loadState === "error"
      ? "引句暂时无法载入"
      : loadState === "empty"
        ? "此刻暂无引句"
        : "正在载入引句…";

  return (
    <section aria-label="当刻引句" data-clock-state={loadState} className="relative z-[10]">
      <div aria-hidden="true" className="ps-pierced-hairline-1px w-full" />
      <div className="ps-home-track py-5">
        <blockquote className="m-0 grid min-h-[4.2rem] grid-cols-[auto_minmax(0,1fr)] items-center gap-4 px-4 sm:grid-cols-[8.5rem_minmax(0,1fr)_8.5rem] sm:gap-x-4">
          <span className="justify-self-start border-r border-[var(--border-hair)] pr-4 font-[family-name:var(--font-edition-numeral)] text-[1.45rem] leading-none text-[var(--accent-vermilion-ink)] tabular-nums sm:col-start-1 sm:pr-5 sm:text-[1.65rem]">
            {shownTime}
          </span>
          {/* Column span must not depend on `data-single-line`: changing the span
              re-wraps the quote, flips the attribute, and oscillates forever. */}
          <div className="flex min-w-0 flex-col justify-center gap-1.5 sm:col-start-2">
            {quote ? (
              <>
                <p
                  ref={quoteRef}
                  className="m-0 text-left font-[family-name:var(--font-marginalia)] text-[1.125rem] leading-[1.82] text-[var(--ink-primary)] data-[single-line]:text-center sm:text-[1.18rem]"
                >
                  {quote.quoteBefore}
                  {quote.matchedTimePhrase ? (
                    <strong className="font-semibold text-[var(--ink-primary)]">
                      {quote.matchedTimePhrase}
                    </strong>
                  ) : null}
                  {quote.quoteAfter}
                </p>
                <footer className="flex items-baseline justify-end text-right">
                  <Link
                    href={`/works/${encodeURIComponent(quote.workSlug!)}`}
                    className="font-[family-name:var(--font-marginalia)] text-[0.88rem] text-[var(--ink-secondary)] no-underline underline-offset-[0.22em] hover:text-[var(--accent-vermilion-ink)] hover:underline"
                  >
                    ——《{quote.workTitle}》
                  </Link>
                </footer>
              </>
            ) : (
              <p
                ref={quoteRef}
                className="m-0 text-left font-[family-name:var(--font-marginalia)] text-[1.125rem] leading-[1.82] text-[var(--ink-secondary)] sm:text-[1.18rem]"
              >
                {fallbackMessage}
              </p>
            )}
          </div>
        </blockquote>
      </div>
      {loadState === "error" && quote ? (
        <span className="sr-only" role="status">
          引句暂时无法刷新，仍显示上一条引句
        </span>
      ) : null}
    </section>
  );
}
