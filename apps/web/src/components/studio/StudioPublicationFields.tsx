"use client";

import Link from "next/link";
import { useEffect, useState, useSyncExternalStore } from "react";
import { findHistoricalPenNamesAction } from "@/app/(editorial)/desk/editor/actions";
import type { StudioInitialData } from "@/app/(editorial)/desk/_data";
import { useExtraCopy } from "@/lib/ui/site-copy-context";
import { isCapacitorNative } from "@/lib/ui/native-bridge";

export interface PublicationSettings {
  names: string[];
  submissions: { eventSlug: string; trackSlug: string }[];
  withdrawEventSlugs: string[];
}
const action =
  "ps-tap-44 inline-flex min-h-[44px] min-w-[44px] items-center justify-center px-2 underline underline-offset-4 hover:text-[var(--ink-primary)]";
const field =
  "min-h-[44px] max-w-full min-w-0 border-b border-[var(--border-control)] bg-[var(--bg-sheet)] px-1 max-sm:text-[16px] text-[var(--ink-primary)]";

export function StudioPublicationFields({
  initialData,
  value,
  onChange,
}: {
  initialData: StudioInitialData;
  value: PublicationSettings;
  onChange: (settings: PublicationSettings) => void;
}) {
  const COPY = useExtraCopy("studio");
  const p2Copy = useExtraCopy("p2");
  const isNative = useSyncExternalStore(
    () => () => {},
    isCapacitorNative,
    () => false,
  );
  const { names, submissions, withdrawEventSlugs } = value;
  const { existingWork: work, events, ownAuthors } = initialData;
  const mutable =
    (!work || work.isOwner) && !work?.hiddenCredits && work?.visibility !== "submitted_sealed";
  const maxPens = 12 - (work?.otherCredits ?? 0);
  const [matches, setMatches] = useState<string[]>([]);
  useEffect(() => {
    if (!mutable) return;
    let active = true;
    const timer = window.setTimeout(() => {
      void findHistoricalPenNamesAction(names.map((name) => name.trim()).filter(Boolean))
        .then((list) => {
          if (active) setMatches(list);
        })
        .catch(() => {
          if (active) setMatches([]);
        });
    }, 350);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [names, mutable]);
  const setNames = (next: string[]) => onChange({ ...value, names: next.length ? next : [""] });
  const setTrack = (eventSlug: string, trackSlug?: string) => {
    const rest = submissions.filter((s) => s.eventSlug !== eventSlug);
    onChange({ ...value, submissions: trackSlug ? [...rest, { eventSlug, trackSlug }] : rest });
  };
  const available = events.filter((e) => !work?.submissions.some((s) => e.slug === s.eventSlug));
  const group =
    "min-w-0 scroll-mt-24 space-y-2 border-t border-[var(--border-hair)] pt-3 font-[family-name:var(--font-ui)] text-[13px] font-medium leading-relaxed text-[var(--ink-secondary)] sm:col-span-2";
  return (
    <>
      <fieldset id="studio-byline" className={group}>
        <legend className="pr-3 text-[var(--ink-primary)]">{p2Copy.studio.bylineLabel}</legend>
        {mutable ? (
          <>
            <p>{COPY.penHint}</p>
            {ownAuthors.length > 0 && (
              <div className="flex flex-wrap gap-x-2">
                {ownAuthors.map((pen) => {
                  const selected = names.some((name) => name.trim() === pen.displayName);
                  return (
                    <button
                      key={pen.slug}
                      type="button"
                      className={action}
                      aria-pressed={selected}
                      disabled={!selected && names.filter((name) => name.trim()).length >= maxPens}
                      onClick={() =>
                        setNames(
                          selected
                            ? names.filter((name) => name.trim() !== pen.displayName)
                            : [...names.filter((name) => name.trim()), pen.displayName],
                        )
                      }
                    >
                      {selected ? "✓ " : "＋ "}
                      {pen.displayName}
                    </button>
                  );
                })}
              </div>
            )}
            {names.map((name, i) => (
              <div className="flex flex-wrap items-center gap-2" key={i}>
                <input
                  aria-label={COPY.penName + " " + (i + 1)}
                  className={field + " flex-1"}
                  value={name}
                  maxLength={24}
                  placeholder={COPY.penPlaceholder}
                  onChange={(event) =>
                    setNames(names.map((n, index) => (index === i ? event.target.value : n)))
                  }
                />
                <button
                  type="button"
                  className={action}
                  aria-label={COPY.removePen + " " + (i + 1)}
                  onClick={() => setNames(names.filter((_, index) => index !== i))}
                >
                  ×
                </button>
              </div>
            ))}
            {names.length < maxPens && (
              <button type="button" className={action} onClick={() => setNames([...names, ""])}>
                {COPY.addPen}
              </button>
            )}
            {matches.length > 0 && (
              <p role="status">
                {matches.join("、")} · {COPY.historical}
                <Link
                  href={`/desk/claims?q=${encodeURIComponent(matches[0] ?? "")}`}
                  {...(isNative ? {} : { target: "_blank", rel: "noopener noreferrer" })}
                  className={action}
                >
                  {COPY.claim}
                </Link>
              </p>
            )}
            {work?.otherCredits ? <p>{COPY.otherPens}</p> : null}
          </>
        ) : (
          <p>{COPY.unchanged}</p>
        )}
      </fieldset>
      <fieldset className={group}>
        <legend className="pr-3 text-[var(--ink-primary)]">{COPY.participation}</legend>
        {mutable && <p>{COPY.eventHint}</p>}
        {work?.submissions.map((s) => {
          const removing = withdrawEventSlugs.includes(s.eventSlug);
          return (
            <div
              key={s.eventSlug}
              className="flex flex-wrap items-center justify-between gap-x-3 border-b border-[var(--border-hair)]"
            >
              <span>
                {s.eventTitle} · {s.trackName} · {COPY.submitted}
              </span>
              {mutable &&
                (s.canWithdraw ? (
                  <button
                    type="button"
                    className={action}
                    onClick={() =>
                      onChange({
                        ...value,
                        withdrawEventSlugs: removing
                          ? withdrawEventSlugs.filter((slug) => slug !== s.eventSlug)
                          : [...withdrawEventSlugs, s.eventSlug],
                      })
                    }
                  >
                    {removing ? COPY.undoWithdraw : COPY.eventWithdraw}
                  </button>
                ) : (
                  <span>{COPY.closed}</span>
                ))}
              {removing && (
                <p role="status" className="w-full pb-2 text-[var(--accent-vermilion-ink)]">
                  {COPY.queuedWithdraw}
                </p>
              )}
            </div>
          );
        })}
        {mutable && available.length === 0 && <p>{COPY.noIntake}</p>}
        {mutable &&
          available.map((event) => {
            const selected = submissions.find((s) => s.eventSlug === event.slug);
            return (
              <div key={event.slug} className="flex flex-wrap items-center justify-between gap-x-3">
                <label className="flex min-h-[44px] min-w-0 cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    className="size-4 accent-[var(--accent-vermilion)]"
                    checked={!!selected}
                    onChange={(e) =>
                      setTrack(event.slug, e.target.checked ? event.tracks[0]?.slug : undefined)
                    }
                  />
                  {event.title}
                </label>
                {selected && (
                  <select
                    className={field}
                    value={selected.trackSlug}
                    aria-label={event.title + " · " + p2Copy.studio.trackLabel}
                    onChange={(e) => setTrack(event.slug, e.target.value)}
                  >
                    {event.tracks.map((track) => (
                      <option key={track.slug} value={track.slug}>
                        {track.name}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            );
          })}
      </fieldset>
    </>
  );
}
