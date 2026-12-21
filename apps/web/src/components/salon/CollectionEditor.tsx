"use client";
import { useMemo, useState, useSyncExternalStore, type FormEvent } from "react";
import Link from "next/link";
import { ArictiaButton, HairlineInput } from "@/components/primitives";
import { saveCollectionAction } from "@/app/(editorial)/salon/actions";
import {
  COLLECTION_NOTE_MAX_LENGTH,
  CURATED_LIST_TAG,
  PERSONAL_COLLECTION_TAG,
  type collectionDraft,
  type collectionOptions,
} from "@/server/salon/collections";
import { isCapacitorNative } from "@/lib/ui/native-bridge";
import { useExtraCopy } from "@/lib/ui/site-copy-context";

const subscribeNoop = () => () => {};

type Props = {
  personal: boolean;
  options: Awaited<ReturnType<typeof collectionOptions>>;
  draft: Awaited<ReturnType<typeof collectionDraft>>;
};

type SourceFilter = "all" | "powlshaw_main" | "special_event" | "standalone";

const action =
  "ps-tap-44 min-h-[36px] cursor-pointer border-0 bg-transparent px-2 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--zone-accent-ink)] underline underline-offset-4 disabled:opacity-45 disabled:no-underline [@media(pointer:coarse)]:min-h-[44px]";

export function CollectionEditor({ personal, options, draft }: Props) {
  const c = useExtraCopy("collections");
  const isNative = useSyncExternalStore(subscribeNoop, isCapacitorNative, () => false);
  const kind = personal ? PERSONAL_COLLECTION_TAG : CURATED_LIST_TAG;

  const [title, setTitle] = useState(draft?.title ?? "");
  const [intro, setIntro] = useState(draft?.intro ?? "");
  const [slugs, setSlugs] = useState<string[]>(draft?.slugs ?? []);
  const [notes, setNotes] = useState<Record<string, string>>(draft?.notes ?? {});
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>("all");
  const [eventFilter, setEventFilter] = useState<string>("");
  const [term, setTerm] = useState("");
  const [shown, setShown] = useState(16);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const index = useMemo(() => new Map(options.map((w) => [w.slug, w])), [options]);
  const selected = useMemo(() => slugs.flatMap((slug) => index.get(slug) ?? []), [index, slugs]);
  const members = selected.some((w) => w.members);

  const eventChoices = useMemo(() => {
    const seen = new Map<
      string,
      { slug: string; title: string; category: "powlshaw_main" | "special_event" }
    >();
    for (const w of options) {
      if (!w.eventSlug || !w.eventTitle || !w.eventCategory) continue;
      if (sourceFilter === "powlshaw_main" && w.eventCategory !== "powlshaw_main") continue;
      if (sourceFilter === "special_event" && w.eventCategory !== "special_event") continue;
      if (!seen.has(w.eventSlug)) {
        seen.set(w.eventSlug, {
          slug: w.eventSlug,
          title: w.eventTitle,
          category: w.eventCategory,
        });
      }
    }
    return [...seen.values()];
  }, [options, sourceFilter]);

  const hits = useMemo(() => {
    const q = term.trim().toLowerCase();
    return options.filter((w) => {
      if (sourceFilter === "standalone" && w.eventSlug !== null) return false;
      if (sourceFilter === "powlshaw_main" && w.eventCategory !== "powlshaw_main") return false;
      if (sourceFilter === "special_event" && w.eventCategory !== "special_event") return false;
      if (eventFilter && w.eventSlug !== eventFilter) return false;
      if (!q) return true;
      return [w.title, w.byline, w.slug, w.eventTitle ?? ""].some((s) =>
        s.toLowerCase().includes(q),
      );
    });
  }, [eventFilter, options, sourceFilter, term]);

  function move(i: number, delta: number) {
    const next = [...slugs];
    const [item] = next.splice(i, 1);
    if (item && delta) {
      next.splice(i + delta, 0, item);
    } else if (item && delta === 0) {
      setNotes((prev) => {
        const copy = { ...prev };
        delete copy[item];
        return copy;
      });
    }
    setSlugs(next);
    setError("");
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!title.trim()) {
      setError(c.needTitle);
      return;
    }
    if (!slugs.length) {
      setError(c.needWorks);
      return;
    }
    setBusy(true);
    setError("");
    const cleanedNotes: Record<string, string> = {};
    for (const slug of slugs) {
      const val = (notes[slug] ?? "").trim();
      if (val.length > 0) cleanedNotes[slug] = val.slice(0, COLLECTION_NOTE_MAX_LENGTH);
    }
    try {
      const result = await saveCollectionAction({
        ...(draft ? { postId: draft.id } : {}),
        title,
        intro,
        members,
        selection: {
          kind,
          slugs,
          ...(Object.keys(cleanedNotes).length > 0 ? { notes: cleanedNotes } : {}),
        },
      });
      if (result.ok) {
        // Discard the submitted form, including its busy state, before a new edit.
        window.location.replace("/salon/threads/" + encodeURIComponent(result.postId));
        return;
      }
      setError(
        result.code === "rate_limited"
          ? c.retry
          : result.code === "unauthorized"
            ? c.loggedOut
            : c.fail,
      );
    } catch {
      setError(c.network);
    }
    setBusy(false);
  }

  const filterTabs: readonly { value: SourceFilter; label: string }[] = [
    { value: "all", label: c.filterAll },
    { value: "powlshaw_main", label: c.filterMain },
    { value: "special_event", label: c.filterEvent },
    { value: "standalone", label: c.filterStandalone },
  ];

  return (
    <form onSubmit={submit}>
      <fieldset className="min-w-0 space-y-6 border-0 p-0" disabled={busy}>
        <legend className="sr-only">{personal ? c.personal : c.list}</legend>

        <div className="space-y-4 border border-[var(--border-hair)] border-t-2 border-t-[var(--zone-salon-accent)] bg-[var(--bg-sheet)] p-5 sm:p-6">
          <HairlineInput
            label={c.title}
            value={title}
            maxLength={160}
            required
            onChange={(e) => setTitle(e.target.value)}
          />
          <label className="block font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-secondary)]">
            {c.intro}
            <textarea
              className="mt-2 block w-full border border-[var(--border-control)] bg-[var(--bg-page)] p-3 font-[family-name:var(--font-body-serif)] text-[0.95rem] leading-[1.75] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus-visible:border-[var(--zone-accent)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-control)] max-sm:text-[16px]"
              rows={3}
              value={intro}
              maxLength={2000}
              placeholder={c.introPlaceholder}
              onChange={(e) => setIntro(e.target.value)}
            />
          </label>
        </div>

        <div className="grid gap-6 lg:grid-cols-12">
          <section className="min-w-0 border border-[var(--border-hair)] bg-[var(--bg-sheet)] p-4 sm:p-5 lg:col-span-6">
            <div className="space-y-3 border-b border-[var(--border-hair)] pb-4">
              <div
                role="group"
                aria-label={c.sourceFilterLabel}
                className="flex flex-wrap items-center gap-2"
              >
                {filterTabs.map((tab) => {
                  const active = sourceFilter === tab.value;
                  return (
                    <button
                      key={tab.value}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        setSourceFilter(tab.value);
                        setEventFilter("");
                        setShown(16);
                      }}
                      className={`inline-flex min-h-[34px] cursor-pointer items-center border px-2.5 font-[family-name:var(--font-ui)] text-[12px] font-medium transition-colors duration-[120ms] [@media(pointer:coarse)]:min-h-[44px] ${
                        active
                          ? "border-[var(--zone-salon-accent)] bg-[var(--surface-salon-cite)] text-[var(--zone-accent-ink)]"
                          : "border-[var(--border-hair)] bg-transparent text-[var(--ink-secondary)] hover:border-[var(--border-control)] hover:text-[var(--ink-primary)]"
                      }`}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>

              {sourceFilter !== "standalone" && eventChoices.length > 0 ? (
                <label className="block font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                  <span className="sr-only">{c.eventSelectAll}</span>
                  <select
                    value={eventFilter}
                    onChange={(e) => {
                      setEventFilter(e.target.value);
                      setShown(16);
                    }}
                    className="min-h-[40px] w-full border border-[var(--border-control)] bg-[var(--bg-page)] px-2.5 py-1.5 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-primary)] max-sm:text-[16px]"
                  >
                    <option value="">{c.eventSelectAll}</option>
                    {eventChoices.map((ev) => (
                      <option key={ev.slug} value={ev.slug}>
                        {ev.title}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}

              <HairlineInput
                type="search"
                label={c.query}
                value={term}
                onChange={(e) => {
                  setTerm(e.target.value);
                  setShown(16);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.preventDefault();
                }}
              />
            </div>

            {!hits.length ? (
              <p
                className="my-5 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-muted)]"
                role="status"
              >
                {options.length ? c.missing : c.empty}
              </p>
            ) : null}

            <ul className="m-0 mt-2 max-h-[54dvh] list-none divide-y divide-[var(--border-hair)] overflow-y-auto p-0">
              {hits.slice(0, shown).map((w) => {
                const isAdded = slugs.includes(w.slug);
                return (
                  <li key={w.slug} className="flex items-center justify-between gap-3 py-2.5">
                    <div className="min-w-0 wrap-anywhere">
                      <Link
                        target={isNative ? undefined : "_blank"}
                        rel={isNative ? undefined : "noopener noreferrer"}
                        href={"/works/" + encodeURIComponent(w.slug)}
                        className="font-[family-name:var(--font-display-serif)] text-[0.96rem] text-[var(--ink-primary)] no-underline hover:text-[var(--zone-accent-ink)] hover:underline"
                      >
                        《{w.title}》
                      </Link>
                      <p className="m-0 mt-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                        {[w.byline, w.eventTitle, w.members ? c.memberLabel : ""]
                          .filter(Boolean)
                          .join(" · ")}
                      </p>
                    </div>
                    <button
                      className={action + " shrink-0"}
                      type="button"
                      aria-label={(isAdded ? c.remove : c.add) + w.title}
                      onClick={() => {
                        if (isAdded) return move(slugs.indexOf(w.slug), 0);
                        setError("");
                        setSlugs([...slugs, w.slug]);
                      }}
                    >
                      {isAdded ? c.remove : c.add}
                    </button>
                  </li>
                );
              })}
              {hits.length > shown ? (
                <li className="py-2 text-center">
                  <button className={action} type="button" onClick={() => setShown(shown + 20)}>
                    {c.more}（剩余 {hits.length - shown} 篇）
                  </button>
                </li>
              ) : null}
            </ul>
          </section>

          <section className="min-w-0 border border-[var(--border-hair)] border-t-2 border-t-[var(--zone-salon-accent)] bg-[var(--bg-sheet)] p-4 sm:p-5 lg:col-span-6">
            <div className="mb-3 flex items-baseline justify-between gap-2 border-b border-[var(--border-hair)] pb-2.5">
              <h2
                className="m-0 font-[family-name:var(--font-display-serif)] text-[1.08rem] font-normal text-[var(--ink-primary)]"
                aria-live="polite"
              >
                {c.selected} · {selected.length}
              </h2>
              <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                {personal ? c.personalBadge : c.listBadge}
              </span>
            </div>

            {!selected.length ? (
              <p className="py-4 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-muted)]">
                {c.needWorks}
              </p>
            ) : (
              <ol className="m-0 list-none divide-y divide-[var(--border-hair)] p-0">
                {selected.map((w, i) => (
                  <li key={w.slug} className="space-y-2 py-3 wrap-anywhere">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <span className="mr-2 font-[family-name:var(--font-mono)] text-[12px] text-[var(--zone-accent-ink)] tabular-nums">
                          {String(i + 1).padStart(2, "0")}
                        </span>
                        <span className="font-[family-name:var(--font-display-serif)] text-[0.96rem] text-[var(--ink-primary)]">
                          《{w.title}》
                        </span>
                        {w.byline ? (
                          <span className="ml-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                            {w.byline}
                          </span>
                        ) : null}
                      </div>
                      <div className="flex shrink-0 items-center">
                        {[c.up, c.down, c.remove].map((label, j) => (
                          <button
                            className={action}
                            type="button"
                            aria-label={label + w.title}
                            key={label}
                            disabled={j === 0 ? i === 0 : j === 1 && i === selected.length - 1}
                            onClick={() => move(i, j === 0 ? -1 : j === 1 ? 1 : 0)}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>
                    <label className="block">
                      <span className="sr-only">
                        {c.noteLabel} · {w.title}
                      </span>
                      <input
                        type="text"
                        value={notes[w.slug] ?? ""}
                        maxLength={COLLECTION_NOTE_MAX_LENGTH}
                        placeholder={c.notePlaceholder}
                        onChange={(e) =>
                          setNotes((prev) => ({ ...prev, [w.slug]: e.target.value }))
                        }
                        className="min-h-[38px] w-full border-0 border-b border-[var(--border-hair)] bg-[var(--bg-whisper)] px-2.5 py-1.5 font-[family-name:var(--font-marginalia)] text-[0.86rem] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-[var(--zone-salon-accent)] focus-visible:outline-none max-sm:text-[16px]"
                      />
                    </label>
                  </li>
                ))}
              </ol>
            )}
          </section>
        </div>

        {error ? (
          <p
            role="alert"
            className="font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--accent-vermilion-ink)]"
          >
            {error}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center justify-end gap-4 border-t border-[var(--border-hair)] py-5">
          <span
            role="status"
            className="font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-secondary)]"
          >
            {members ? c.members : c.public}
          </span>
          <ArictiaButton type="submit">
            {busy ? c.saving : draft ? c.save : c.publish}
          </ArictiaButton>
        </div>
      </fieldset>
    </form>
  );
}
