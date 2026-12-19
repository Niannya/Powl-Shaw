"use client";
import { useState, useSyncExternalStore, type FormEvent } from "react";
import Link from "next/link";
import { ArictiaButton, HairlineInput } from "@/components/primitives";
import { saveCollectionAction } from "@/app/(editorial)/salon/actions";
import type { collectionOptions, collectionDraft, Selection } from "@/server/salon/collections";
import { isCapacitorNative } from "@/lib/ui/native-bridge";
import { useExtraCopy } from "@/lib/ui/site-copy-context";

const subscribeNoop = () => () => {};
type Props = {
  personal: boolean;
  options: Awaited<ReturnType<typeof collectionOptions>>;
  draft: Awaited<ReturnType<typeof collectionDraft>>;
};
const action =
  "ps-tap-44 min-h-[44px] cursor-pointer px-2 text-sm text-[var(--zone-accent-ink)] underline underline-offset-4 disabled:opacity-50 disabled:no-underline";
export function CollectionEditor({ personal, options, draft }: Props) {
  const c = useExtraCopy("collections");
  const isNative = useSyncExternalStore(subscribeNoop, isCapacitorNative, () => false);
  const [title, setTitle] = useState(draft?.title ?? "");
  const [intro, setIntro] = useState(draft?.intro === draft?.kind ? "" : (draft?.intro ?? ""));
  const [kind, setKind] = useState<Selection["kind"]>(
    personal ? "个人合集" : draft?.kind === "文章单" ? "文章单" : "书单",
  );
  const [slugs, setSlugs] = useState(draft?.slugs ?? []);
  const [term, setTerm] = useState("");
  const [shown, setShown] = useState(12);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const index = new Map(options.map((w) => [w.slug, w]));
  const selected = slugs.flatMap((slug) => index.get(slug) ?? []);
  const members = selected.some((w) => w.members);
  const hits = options.filter((w) =>
    [w.title, w.byline, w.slug].some((s) => s.toLowerCase().includes(term.trim().toLowerCase())),
  );
  function move(i: number, delta: number) {
    const next = [...slugs];
    const [item] = next.splice(i, 1);
    if (item && delta) next.splice(i + delta, 0, item);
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
    try {
      const result = await saveCollectionAction({
        ...(draft ? { postId: draft.id } : {}),
        title,
        intro,
        members,
        selection: { kind, slugs },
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
  return (
    <form onSubmit={submit}>
      <fieldset className="min-w-0 space-y-5" disabled={busy}>
        {!personal ? (
          <div className="flex gap-6">
            {(["书单", "文章单"] as const).map((k) => (
              <label key={k} className="inline-flex min-h-[44px] items-center gap-2">
                <input type="radio" name="kind" checked={kind === k} onChange={() => setKind(k)} />
                {k}
              </label>
            ))}
          </div>
        ) : null}
        <HairlineInput
          label={c.title}
          value={title}
          maxLength={160}
          required
          onChange={(e) => setTitle(e.target.value)}
        />
        <label className="block text-sm">
          {c.intro}
          <textarea
            className="mt-2 block w-full border border-[var(--border-control)] bg-[var(--bg-sheet)] p-3"
            rows={3}
            value={intro}
            maxLength={2000}
            onChange={(e) => setIntro(e.target.value)}
          />
        </label>
        <div className="grid gap-6 sm:grid-cols-2">
          <section className="min-w-0">
            <HairlineInput
              type="search"
              label={c.query}
              value={term}
              onChange={(e) => {
                setTerm(e.target.value);
                setShown(12);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.preventDefault();
              }}
            />
            {!hits.length ? (
              <p className="my-4" role="status">
                {options.length ? c.missing : c.empty}
              </p>
            ) : null}
            <ul className="mt-3 max-h-[50dvh] divide-y divide-[var(--border-hair)] overflow-y-auto">
              {hits.slice(0, shown).map((w) => (
                <li key={w.slug} className="flex items-center justify-between gap-3 py-2">
                  <div className="min-w-0 wrap-anywhere">
                    <Link
                      target={isNative ? undefined : "_blank"}
                      rel={isNative ? undefined : "noopener noreferrer"}
                      href={"/works/" + encodeURIComponent(w.slug)}
                    >
                      {w.title}
                    </Link>
                    <p className="mt-1 text-sm text-[var(--ink-secondary)]">
                      {w.byline} {w.members ? c.memberLabel : ""}
                    </p>
                  </div>
                  <button
                    className={action + " shrink-0"}
                    type="button"
                    aria-label={(slugs.includes(w.slug) ? c.remove : c.add) + w.title}
                    onClick={() => {
                      if (slugs.includes(w.slug)) return move(slugs.indexOf(w.slug), 0);
                      setError("");
                      setSlugs([...slugs, w.slug]);
                    }}
                  >
                    {slugs.includes(w.slug) ? c.remove : c.add}
                  </button>
                </li>
              ))}
              {hits.length > shown ? (
                <li>
                  <button className={action} type="button" onClick={() => setShown(shown + 12)}>
                    {c.more}
                  </button>
                </li>
              ) : null}
            </ul>
          </section>
          <section className="min-w-0 border-t border-[var(--border-control)] bg-[var(--bg-sheet)] p-4">
            <h2 className="mb-3 text-lg" aria-live="polite">
              {c.selected} · {selected.length}
            </h2>
            <ol className="list-decimal divide-y divide-[var(--border-hair)] pl-5">
              {selected.map((w, i) => (
                <li key={w.slug} className="py-2 wrap-anywhere">
                  {w.title}
                  <div className="flex flex-wrap justify-end">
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
                </li>
              ))}
            </ol>
            {!selected.length ? (
              <p className="text-sm text-[var(--ink-secondary)]">{c.needWorks}</p>
            ) : null}
          </section>
        </div>
        {error ? (
          <p role="alert" className="text-[var(--accent-vermilion-ink)]">
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center justify-end gap-4 border-t border-[var(--border-hair)] py-5">
          <span role="status" className="text-sm">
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
