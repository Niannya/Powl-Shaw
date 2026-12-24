/*
 * Refactoring UI Step 1-3 Constraint Brief (ConflictMergeSheet):
 * - Content Ranking: Primary = Vertical stacked Local vs Cloud version cards (NEVER cramped 2-col at 360px!) with `<del>/<ins>` dual-coded diff | Secondary = `保留本机` / `保留云端`
 * - Safety-First Action (`V-27 / A8`): `两版都保留` is the SOLE primary emphasized safe button!
 * - Modern Web Guidance: Native modal `<dialog>` with `overscroll-behavior: contain` and StrictMode-safe cancel handling
 */
import { useEffect, useRef, useState } from "react";
import { ArictiaButton, Icon } from "@/components/primitives";

export interface ConflictItem {
  readonly id: string;
  readonly entityKind?: "mark" | "memo" | "other";
  readonly entityRef: string;
  readonly rawEntityRef?: string;
  readonly incomingRowJson?: string;
  readonly bookTitle: string;
  readonly localText: string;
  readonly localUpdatedAt: string;
  readonly remoteText: string;
  readonly remoteUpdatedAt: string;
}

export type ConflictResolution = "keep_both" | "keep_local" | "keep_cloud";

function renderWordDiff(localText: string, remoteText: string) {
  // Simple safe prefix/suffix word-boundary diff with `<del>` + `<ins>` dual coding
  let prefix = 0;
  while (
    prefix < localText.length &&
    prefix < remoteText.length &&
    localText[prefix] === remoteText[prefix]
  ) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < localText.length - prefix &&
    suffix < remoteText.length - prefix &&
    localText[localText.length - 1 - suffix] === remoteText[remoteText.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  const commonHead = localText.slice(0, prefix);
  const removed = localText.slice(prefix, localText.length - suffix);
  const added = remoteText.slice(prefix, remoteText.length - suffix);
  const commonTail = localText.slice(localText.length - suffix);
  return { commonHead, removed, added, commonTail };
}

export function ConflictMergeSheet({
  item,
  onResolve,
  onClose,
}: Readonly<{
  item: ConflictItem;
  onResolve: (id: string, resolution: ConflictResolution) => void;
  onClose: () => void;
}>) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [viewMode, setViewMode] = useState<"diff" | "raw">("diff");

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    const handleCancel = (e: Event) => {
      e.preventDefault();
      onClose();
    };
    dialog.addEventListener("cancel", handleCancel);
    return () => {
      dialog.removeEventListener("cancel", handleCancel);
      if (dialog.open) dialog.close();
    };
  }, [onClose]);

  const diff = renderWordDiff(item.localText, item.remoteText);

  return (
    <dialog
      ref={dialogRef}
      aria-label="合并笔记冲突"
      className="fixed inset-0 flex h-dvh w-screen items-end justify-center bg-transparent p-0 sm:items-center sm:p-4"
    >
      <div className="flex max-h-[90dvh] w-full max-w-[540px] flex-col border border-[var(--border-control)] bg-[var(--bg-page)] text-[var(--ink-primary)]">
        <header className="flex h-[52px] shrink-0 items-center justify-between border-b border-[var(--border-hair)] px-4">
          <div className="min-w-0">
            <h2 className="m-0 truncate font-[family-name:var(--font-display-serif)] text-[16px] font-normal">
              合并笔记冲突 · {item.bookTitle}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="暂不处理"
            className="inline-flex h-[44px] w-[44px] shrink-0 items-center justify-center border-0 bg-transparent text-[var(--ink-muted)] cursor-pointer"
          >
            <Icon name="x" size={16} />
          </button>
        </header>

        <div className="ps-drawer-scroll flex flex-1 flex-col gap-3 p-4">
          {/* Diff / Raw switcher */}
          <div className="flex items-center justify-between">
            <span className="ps-ui-micro text-[var(--ink-muted)]">
              为防误删笔记，推荐默认选择「两版都保留」
            </span>
            <div className="grid grid-cols-2 bg-[var(--bg-whisper)] p-0.5">
              {(
                [
                  ["diff", "看差异"],
                  ["raw", "看原文"],
                ] as const
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={viewMode === mode}
                  onClick={() => setViewMode(mode)}
                  className={`min-h-[44px] border-0 px-2.5 ps-ui-micro cursor-pointer ${
                    viewMode === mode
                      ? "bg-[var(--bg-sheet)] text-[var(--ink-primary)]"
                      : "bg-transparent text-[var(--ink-muted)]"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {viewMode === "diff" ? (
            <div className="border border-[var(--border-hair)] bg-[var(--bg-sheet)] p-4">
              <div className="ps-ui-micro mb-2 text-[var(--ink-muted)]">差异对照</div>
              <p className="m-0 font-[family-name:var(--font-body-serif)] text-[15px] leading-[1.8]">
                <span>{diff.commonHead}</span>
                {diff.removed ? (
                  <del
                    className="px-0.5 line-through"
                    style={{
                      backgroundColor:
                        "color-mix(in oklab, var(--accent-vermilion) 14%, transparent)",
                      color: "var(--ink-primary)",
                    }}
                  >
                    {diff.removed}
                  </del>
                ) : null}
                {diff.added ? (
                  <ins
                    className="px-0.5 underline underline-offset-4"
                    style={{
                      backgroundColor:
                        "color-mix(in oklab, var(--zone-salon-accent) 16%, transparent)",
                      color: "var(--ink-primary)",
                    }}
                  >
                    {diff.added}
                  </ins>
                ) : null}
                <span>{diff.commonTail}</span>
              </p>
            </div>
          ) : null}

          {/* Vertical Stacked Dual Cards (Indigo left silk = Local, Celadon left silk = Cloud) */}
          <div className="flex flex-col gap-3">
            <article
              className="border border-[var(--border-hair)] bg-[var(--bg-sheet)] p-3.5"
              style={{ borderLeft: "2px solid var(--palette-shiqing)" }}
            >
              <div className="flex items-center justify-between ps-ui-micro text-[var(--ink-muted)]">
                <span>本机版本</span>
                <span className="ps-tabular font-[family-name:var(--font-mono)] text-[11px]">
                  {item.localUpdatedAt}
                </span>
              </div>
              <p className="mt-1.5 mb-0 text-[14.5px] leading-[1.7] text-[var(--ink-primary)]">
                {item.localText}
              </p>
            </article>

            <article
              className="border border-[var(--border-hair)] bg-[var(--bg-sheet)] p-3.5"
              style={{ borderLeft: "2px solid var(--zone-salon-accent)" }}
            >
              <div className="flex items-center justify-between ps-ui-micro text-[var(--ink-muted)]">
                <span>云端版本</span>
                <span className="ps-tabular font-[family-name:var(--font-mono)] text-[11px]">
                  {item.remoteUpdatedAt}
                </span>
              </div>
              <p className="mt-1.5 mb-0 text-[14.5px] leading-[1.7] text-[var(--ink-primary)]">
                {item.remoteText}
              </p>
            </article>
          </div>
        </div>

        {/* Sticky Footer: SOLE emphasized safe primary box = `两版都保留` */}
        <footer
          className="flex shrink-0 flex-col gap-2.5 border-t border-[var(--border-hair)] bg-[var(--bg-sheet)] p-4"
          style={{ paddingBottom: "calc(14px + var(--safe-area-bottom))" }}
        >
          <div className="flex justify-center">
            <ArictiaButton tone="zone" onClick={() => onResolve(item.id, "keep_both")}>
              两版都保留
            </ArictiaButton>
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => onResolve(item.id, "keep_local")}
              className="min-h-[44px] border border-[var(--border-control)] bg-transparent ps-ui-micro text-[var(--ink-secondary)] cursor-pointer"
            >
              保留本机
            </button>
            <button
              type="button"
              onClick={() => onResolve(item.id, "keep_cloud")}
              className="min-h-[44px] border border-[var(--border-control)] bg-transparent ps-ui-micro text-[var(--ink-secondary)] cursor-pointer"
            >
              保留云端
            </button>
          </div>
        </footer>
      </div>
    </dialog>
  );
}
