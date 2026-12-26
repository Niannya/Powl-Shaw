"use client";
import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { PenList } from "@/server/works/pen-names";
import { useExtraCopy } from "@/lib/ui/site-copy-context";
import { fieldClass, lineClass } from "@/lib/ui/account-profile";
import { ArictiaButton } from "@/components/primitives/ArictiaButton";

type Pen = PenList["pens"][number];
type Target = { action: "merge" | "replace"; pen: string; work?: string; target: string };
type Operation = Record<string, string | boolean>;
export function PenNamesClient({ initial }: { initial: PenList }) {
  const copy = useExtraCopy("profile");
  const [list, setList] = useState(initial);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [choice, setChoice] = useState<Target | null>(null);
  const [deletingPen, setDeletingPen] = useState<string | null>(null);
  const router = useRouter();
  async function apply(op: Operation, form?: HTMLFormElement) {
    if (busy) return;
    setNotice("");
    setBusy(true);
    try {
      const response = await fetch("/api/desk/pen-names", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...op, version: list.version }),
      });
      const result: { error?: string; list?: PenList; historical?: boolean } =
        await response.json();
      if (!response.ok || !result.list) {
        setNotice(
          result.error === "duplicate"
            ? copy.duplicate
            : result.error === "version_conflict"
              ? copy.conflict
              : result.error === "locked"
                ? copy.locked
                : result.error === "in_use"
                  ? copy.inUse
                  : result.error === "invalid_input"
                    ? copy.nameHelp
                    : copy.error,
        );
        return;
      }
      form?.reset();
      setList(result.list);
      setChoice(null);
      setDeletingPen(null);
      setNotice(result.historical ? copy.nameHelp : copy.saved);
      router.refresh();
    } catch {
      setNotice(copy.error);
    } finally {
      setBusy(false);
    }
  }
  function submitName(e: FormEvent<HTMLFormElement>, pen?: Pen) {
    e.preventDefault();
    const form = e.currentTarget;
    const name = String(new FormData(form).get("name") ?? "").trim();
    if (!name || Array.from(name).length > 24) {
      setNotice(copy.nameHelp);
      return;
    }
    void apply(pen ? { action: "rename", name, pen: pen.slug } : { action: "create", name }, form);
  }
  function choose(pen: Pen, work?: string) {
    const available = list.pens.filter(
      (p) => p.slug !== pen.slug && (!work || !p.works.some((w) => w.slug === work)),
    );
    if (!work && !available.length) return null;
    const here = choice?.pen === pen.slug && choice.work === work ? choice : null;
    const label = work ? copy.replaceName : copy.merge;
    return (
      <form
        className="flex min-w-0 flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!here?.target) return;
          const data = new FormData(e.currentTarget);
          if (work && here.target === "__new")
            void apply({
              action: "replaceNew",
              work,
              pen: pen.slug,
              name: String(data.get("name") ?? "").trim(),
            });
          else void apply({ ...here });
        }}
      >
        <select
          aria-label={label}
          className={`${fieldClass} max-w-44 text-sm`}
          value={here?.target ?? ""}
          onChange={(e) => {
            setDeletingPen(null);
            setChoice(
              work
                ? { action: "replace", work, pen: pen.slug, target: e.target.value }
                : { action: "merge", pen: pen.slug, target: e.target.value },
            );
          }}
        >
          <option value="">{label}</option>
          {available.map((p) => (
            <option key={p.slug} value={p.slug}>
              {p.name}
            </option>
          ))}
          {work ? <option value="__new">{copy.penAdd}</option> : null}
        </select>
        {here?.target === "__new" ? (
          <input
            name="name"
            required
            className={`${fieldClass} max-w-36`}
            aria-label={copy.name}
            placeholder={copy.name}
          />
        ) : null}
        {here?.target ? (
          <>
            {!work ? (
              <p className="basis-full text-sm text-[var(--ink-secondary)]">{copy.mergeWarn}</p>
            ) : null}
            <button className="ps-spine-action" type="submit">
              {work ? copy.apply : copy.confirmMerge}
            </button>
            <button type="button" className="ps-spine-action" onClick={() => setChoice(null)}>
              {copy.cancel}
            </button>
          </>
        ) : null}
      </form>
    );
  }
  return (
    <div className="mx-auto w-full max-w-[66rem] border border-[var(--border-hair)] bg-[var(--bg-sheet)] p-5 sm:p-9">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-[family-name:var(--font-display-serif)] text-3xl">{copy.penTitle}</h1>
        <Link href="/authors/me/profile" className="ps-spine-action">
          {copy.edit}
        </Link>
      </header>
      <p className="mt-4 text-sm text-[var(--ink-secondary)]">{copy.hiddenHint}</p>
      <p className="my-2 text-sm text-[var(--ink-secondary)]">
        {copy.nameHelp}　
        <Link href="/desk/claims" className="ps-spine-action">
          {copy.toClaim}
        </Link>
      </p>
      <p
        className="sticky top-[calc(var(--header-main-h)+var(--safe-area-top))] z-10 min-h-7 bg-[var(--bg-sheet)] text-sm font-medium text-[var(--accent-vermilion-ink)]"
        role="status"
      >
        {busy ? copy.busy : notice}
      </p>
      <fieldset disabled={busy} className="min-w-0">
        <form className="mb-8 flex flex-wrap items-center gap-4" onSubmit={(e) => submitName(e)}>
          <input
            className={`${fieldClass} max-w-60`}
            required
            name="name"
            aria-label={copy.penAdd}
            placeholder={copy.name}
          />
          <ArictiaButton type="submit">{copy.penAdd}</ArictiaButton>
        </form>
        {list.pens.map((pen) => (
          <section key={pen.slug} className="border-t border-[var(--border-control)] py-6">
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
              <form
                key={pen.name}
                onSubmit={(e) => submitName(e, pen)}
                className="flex items-center gap-3"
              >
                <input
                  className={`${fieldClass} max-w-52 font-[family-name:var(--font-display-serif)] text-xl`}
                  name="name"
                  aria-label={copy.name}
                  defaultValue={pen.name}
                  required
                />
                <button type="submit" className="ps-spine-action shrink-0">
                  {copy.rename}
                </button>
              </form>
              <label className={lineClass}>
                <input
                  type="checkbox"
                  checked={pen.shown}
                  onChange={(e) =>
                    void apply({ action: "showPen", pen: pen.slug, shown: e.target.checked })
                  }
                />
                {copy.show}
              </label>
              {choose(pen)}
              {pen.canDelete ? (
                deletingPen === pen.slug ? (
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <p className="basis-full text-sm text-[var(--ink-secondary)]">
                      {copy.deleteWarn}
                    </p>
                    <button
                      type="button"
                      className="ps-spine-action"
                      onClick={() => void apply({ action: "delete", pen: pen.slug })}
                    >
                      {copy.confirmDelete}
                    </button>
                    <button
                      type="button"
                      className="ps-spine-action"
                      onClick={() => setDeletingPen(null)}
                    >
                      {copy.cancel}
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="ps-spine-action"
                    onClick={() => {
                      setChoice(null);
                      setDeletingPen(pen.slug);
                    }}
                  >
                    {copy.deletePen}
                  </button>
                )
              ) : null}
            </div>
            <div className="mt-4 divide-y divide-[var(--border-hair)]">
              {!pen.works.length ? (
                <p className="py-3 text-sm text-[var(--ink-muted)]">{copy.noWorks}</p>
              ) : null}
              {pen.works.map((w) => (
                <div
                  key={w.slug}
                  className="grid gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center"
                >
                  <span className="break-words font-[family-name:var(--font-display-serif)] text-lg">
                    {w.title}
                  </span>
                  <div className="flex min-w-0 flex-wrap items-center gap-x-5">
                    <label className={lineClass}>
                      <input
                        type="checkbox"
                        checked={w.shown}
                        onChange={(e) =>
                          void apply({
                            action: "showWork",
                            pen: pen.slug,
                            work: w.slug,
                            shown: e.target.checked,
                          })
                        }
                      />
                      {copy.show}
                    </label>
                    {w.owner ? (
                      <label className={lineClass}>
                        <input
                          type="checkbox"
                          checked={w.folio}
                          onChange={(e) =>
                            void apply({
                              action: "folio",
                              pen: pen.slug,
                              work: w.slug,
                              shown: e.target.checked,
                            })
                          }
                        />
                        {copy.folio}
                      </label>
                    ) : null}
                    {w.locked ? (
                      <span className="text-sm">{copy.locked}</span>
                    ) : (
                      choose(pen, w.slug)
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>
        ))}
      </fieldset>
    </div>
  );
}
