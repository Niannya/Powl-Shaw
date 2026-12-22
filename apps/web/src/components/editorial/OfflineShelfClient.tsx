"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import Link from "next/link";
import { RoomHeading } from "@/components/editorial/RoomHeading";
import { EmptyState, Icon, PaperButton, StatusNotice } from "@/components/primitives";
import { DayNightToggle } from "@/components/primitives/DayNightToggle";
import { PaperSchemePopover } from "@/components/primitives/PaperSchemePopover";
import { ExcerptShareDialog, type ExcerptShareSeed } from "@/components/reading/ExcerptShareDialog";
import { SelectionFloatBar } from "@/components/reading/SelectionFloatBar";
import { syncClientAccountScope, useAccountScope } from "@/lib/ui/auth-cookie";
import type { CapturedProseSelection } from "@/lib/ui/bubble-anchors";
import { useExtraCopy } from "@/lib/ui/site-copy-context";
import {
  clearOfflineReadingEntries,
  isOfflineAutoCacheEnabled,
  listOfflineReadingEntries,
  OFFLINE_CHANGE_EVENT,
  readOfflineReadingEntry,
  removeOfflineReadingEntry,
  setOfflineAutoCacheEnabled,
  upsertOfflineReadingEntry,
  type OfflineReadingEntry,
  type OfflineReadingMeta,
} from "@/lib/ui/offline-cache";
import { FONT_SIZE_STEPS_PX, useReaderPrefs, writeFontStep } from "@/lib/ui/reader-prefs";

function subscribeOfflineSettings(onStoreChange: () => void): () => void {
  window.addEventListener(OFFLINE_CHANGE_EVENT, onStoreChange);
  return () => window.removeEventListener(OFFLINE_CHANGE_EVENT, onStoreChange);
}

const getAutoCacheServer = () => true;

function formatCachedDate(timestamp: number): string {
  try {
    return new Intl.DateTimeFormat("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(timestamp));
  } catch {
    return "";
  }
}

/**
 * Local Offline Reading Shelf & Self-Contained Prose Reader (`/offline`).
 * Reads strictly from device IndexedDB / Capacitor Filesystem (zero server queries, works completely offline).
 */
export function OfflineShelfClient({
  accountScope = null,
}: Readonly<{ accountScope?: string | null }> = {}) {
  const mobileAppCopy = useExtraCopy("mobileApp");
  const p5Reading = useExtraCopy("p5").reading;
  const clientScope = useAccountScope();
  const effectiveScope = accountScope ?? clientScope;
  useEffect(() => {
    if (accountScope) syncClientAccountScope(accountScope);
  }, [accountScope]);
  const [entries, setEntries] = useState<readonly OfflineReadingMeta[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const autoCache = useSyncExternalStore(
    subscribeOfflineSettings,
    isOfflineAutoCacheEnabled,
    getAutoCacheServer,
  );
  const [activeEntry, setActiveEntry] = useState<OfflineReadingEntry | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [latchedSelection, setLatchedSelection] = useState<CapturedProseSelection | null>(null);
  const [selectionClearSeq, setSelectionClearSeq] = useState(0);
  const [shareSeed, setShareSeed] = useState<ExcerptShareSeed | null>(null);
  const proseRef = useRef<HTMLDivElement | null>(null);
  const { fontStepIndex, activeFontSizePx } = useReaderPrefs(null);

  useEffect(() => {
    let generation = 0;
    const loadEntries = () => {
      const request = ++generation;
      void listOfflineReadingEntries(effectiveScope).then((items) => {
        if (request === generation) {
          setLoadFailed(items === null);
          if (items) setEntries(items);
          setLoaded(true);
        }
      });
    };
    loadEntries();
    window.addEventListener(OFFLINE_CHANGE_EVENT, loadEntries);
    window.addEventListener("ps-auth-change", loadEntries);
    return () => {
      generation++;
      window.removeEventListener(OFFLINE_CHANGE_EVENT, loadEntries);
      window.removeEventListener("ps-auth-change", loadEntries);
    };
  }, [effectiveScope, reload]);

  const handleOpenEntry = async (key: string) => {
    const full = await readOfflineReadingEntry(key, effectiveScope);
    if (full) {
      setActiveEntry(full);
      window.scrollTo({ top: 0, behavior: "auto" });
    } else {
      setNotice(mobileAppCopy.offlineFailureNotice);
    }
  };

  const handleTogglePin = async (meta: OfflineReadingMeta) => {
    const full = await readOfflineReadingEntry(meta.key, effectiveScope);
    const result =
      full && (await upsertOfflineReadingEntry(full, { mode: meta.pinned ? "unpin" : "pin" }));
    setNotice(
      !result
        ? mobileAppCopy.offlineFailureNotice
        : result.pinned
          ? mobileAppCopy.offlineSavedNotice
          : mobileAppCopy.offlineUnsavedNotice,
    );
  };

  const handleRemove = async (key: string) => {
    const removed = await removeOfflineReadingEntry(key);
    setNotice(removed ? null : mobileAppCopy.offlineFailureNotice);
  };

  const handleClear = async (scope: "recent" | "all") => {
    const cleared = await clearOfflineReadingEntries(scope);
    setNotice(cleared ? null : mobileAppCopy.offlineFailureNotice);
  };

  const pinnedEntries = entries.filter((item) => item.pinned);
  const recentEntries = entries.filter((item) => !item.pinned);

  if (activeEntry) {
    const openOfflineExcerptShare = (quoteText: string) => {
      const origin = typeof window !== "undefined" ? window.location.origin : "";
      const safePublicUrl =
        activeEntry.kind === "work" &&
        activeEntry.accessScope === "public" &&
        activeEntry.href.startsWith("/") &&
        !activeEntry.href.startsWith("//")
          ? `${origin}${activeEntry.href}`
          : null;
      setShareSeed({
        quoteText,
        sourceTitle: activeEntry.title,
        sourceAuthor: activeEntry.authorLabel ?? "",
        chapterTitle: activeEntry.subtitle ?? null,
        sourceKind: activeEntry.kind === "reading" ? "reading_book" : "work",
        publicUrlLabel: safePublicUrl,
        dateLabel: new Date().toISOString().slice(0, 10),
      });
    };

    return (
      <div className="mx-auto max-w-[46rem]">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hair)] pb-3 font-[family-name:var(--font-ui)] text-[12px] font-medium">
          <button
            type="button"
            onClick={() => {
              setLatchedSelection(null);
              setShareSeed(null);
              setActiveEntry(null);
            }}
            className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 border-0 bg-transparent px-1 text-[var(--ink-primary)] underline-offset-4 hover:underline"
          >
            <Icon name="arrow-left" size={14} />
            <span>{mobileAppCopy.offlineBackToShelfAction}</span>
          </button>

          <div className="flex flex-wrap items-center gap-2">
            {latchedSelection ? (
              <button
                type="button"
                onClick={() => {
                  const quote = latchedSelection.quoteText;
                  setLatchedSelection(null);
                  setSelectionClearSeq((n) => n + 1);
                  openOfflineExcerptShare(quote);
                }}
                className="inline-flex min-h-[44px] cursor-pointer items-center gap-1 border border-[var(--accent-vermilion)] bg-[var(--surface-mark-reading)] px-2.5 text-[var(--accent-vermilion-ink)]"
              >
                <Icon name="image" size={13} />
                <span>{p5Reading.shareCardActionShort}</span>
              </button>
            ) : null}
            <button
              type="button"
              disabled={fontStepIndex <= 0}
              onClick={() => writeFontStep(fontStepIndex - 1)}
              className="inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center border border-[var(--border-control)] bg-[var(--bg-sheet)] font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-primary)] disabled:opacity-45"
            >
              A-
            </button>
            <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
              {activeFontSizePx}px
            </span>
            <button
              type="button"
              disabled={fontStepIndex >= FONT_SIZE_STEPS_PX.length - 1}
              onClick={() => writeFontStep(fontStepIndex + 1)}
              className="inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center border border-[var(--border-control)] bg-[var(--bg-sheet)] font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-primary)] disabled:opacity-45"
            >
              A+
            </button>
            <PaperSchemePopover variant="eyebrow" showReadingPaper />
            <DayNightToggle variant="eyebrow" />
            <Link
              href={
                activeEntry.href.startsWith("/") && !activeEntry.href.startsWith("//")
                  ? activeEntry.href
                  : "/home"
              }
              className="inline-flex min-h-[44px] items-center border border-[var(--border-hair)] px-3 text-[var(--ink-secondary)] no-underline hover:border-[var(--border-control)] hover:text-[var(--ink-primary)]"
            >
              {mobileAppCopy.offlineOpenOnlineAction}
            </Link>
          </div>
        </div>

        <StatusNotice variant="info">{mobileAppCopy.offlineReadBanner}</StatusNotice>

        <article
          data-reading-surface="true"
          className="mt-4 border border-[var(--border-hair)] bg-[var(--bg-sheet)] px-5 py-7 text-[var(--ink-primary)] sm:px-10 sm:py-10"
          style={
            {
              "--book-font-size": `${activeFontSizePx}px`,
              fontSize: "var(--book-font-size)",
            } as CSSProperties
          }
        >
          <header className="mb-6 border-b border-[var(--border-hair)] pb-5">
            <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
              {activeEntry.kind === "reading"
                ? mobileAppCopy.offlineKindReading
                : mobileAppCopy.offlineKindWork}
              {activeEntry.authorLabel ? ` · ${activeEntry.authorLabel}` : ""}
            </p>
            <h1 className="mt-2 mb-0 font-[family-name:var(--font-display-serif)] text-[1.45rem] font-normal tracking-[0.03em] text-[var(--ink-primary)]">
              {activeEntry.title}
            </h1>
            {activeEntry.subtitle ? (
              <p className="mt-1.5 mb-0 text-[0.95rem] text-[var(--ink-secondary)]">
                {activeEntry.subtitle}
              </p>
            ) : null}
          </header>

          <div
            ref={proseRef}
            data-paragraph-mode={
              activeEntry.paragraphMode ??
              (activeEntry.kind === "reading" ? "cjk_indent" : "modern_block")
            }
            className="ps-prose ps-reading-chapter-prose mx-auto max-w-[var(--measure-book)] text-[var(--ink-primary)]"
            dangerouslySetInnerHTML={{ __html: activeEntry.contentHtml }}
          />
        </article>

        <SelectionFloatBar
          proseRef={proseRef}
          enabled={activeEntry.contentHtml.trim().length > 0}
          suppressed={shareSeed !== null}
          showBubbleActions={false}
          onCaptureChange={setLatchedSelection}
          clearSignal={selectionClearSeq}
          onShareExcerpt={(selection) => openOfflineExcerptShare(selection.quoteText)}
        />

        <ExcerptShareDialog seed={shareSeed} onClose={() => setShareSeed(null)} />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <RoomHeading
        id="offline-shelf-heading"
        eyebrow={mobileAppCopy.offlineShelfEyebrow}
        title={mobileAppCopy.offlineShelfTitle}
      />
      <p className="m-0 max-w-[44rem] text-[0.94rem] leading-[1.82] text-[var(--ink-secondary)]">
        {mobileAppCopy.offlineShelfDescription}
      </p>

      <section className="flex flex-wrap items-center justify-between gap-3 border border-[var(--border-hair)] bg-[var(--bg-sheet)] px-4 py-3 font-[family-name:var(--font-ui)] text-[12.5px] font-medium">
        <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2.5 text-[var(--ink-primary)]">
          <input
            type="checkbox"
            checked={autoCache}
            onChange={(e) => {
              setOfflineAutoCacheEnabled(e.target.checked);
            }}
            className="size-4 accent-[var(--accent-vermilion)]"
          />
          <span>{mobileAppCopy.offlineAutoCacheLabel}</span>
        </label>

        {entries.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2">
            {recentEntries.length > 0 ? (
              <PaperButton
                type="button"
                variant="secondary"
                onClick={() => void handleClear("recent")}
              >
                {mobileAppCopy.offlineClearRecentAction}
              </PaperButton>
            ) : null}
            <PaperButton type="button" variant="secondary" onClick={() => void handleClear("all")}>
              {mobileAppCopy.offlineClearAllAction}
            </PaperButton>
          </div>
        ) : null}
      </section>

      {notice ? (
        <div role="status" aria-live="polite">
          <StatusNotice
            variant={notice === mobileAppCopy.offlineFailureNotice ? "error" : "success"}
          >
            {notice}
          </StatusNotice>
        </div>
      ) : null}

      {loadFailed ? (
        <div className="flex flex-wrap items-center gap-3">
          <div role="alert">
            <StatusNotice variant="error">{mobileAppCopy.offlineShelfReadError}</StatusNotice>
          </div>
          <PaperButton type="button" variant="secondary" onClick={() => setReload((n) => n + 1)}>
            {mobileAppCopy.offlineRetryAction}
          </PaperButton>
        </div>
      ) : loaded && entries.length === 0 ? (
        <EmptyState
          eyebrow={mobileAppCopy.offlineShelfEyebrow}
          message={mobileAppCopy.offlineEmptyTitle}
          hint={mobileAppCopy.offlineEmptyDescription}
        />
      ) : null}

      {[
        { title: mobileAppCopy.offlinePinnedSection, items: pinnedEntries },
        { title: mobileAppCopy.offlineRecentSection, items: recentEntries },
      ]
        .filter((group) => group.items.length > 0)
        .map((group) => (
          <section key={group.title} className="space-y-3">
            <h2 className="m-0 border-b border-[var(--border-hair)] pb-2 font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.12em] text-[var(--ink-muted)]">
              {group.title} ({group.items.length})
            </h2>
            <div className="divide-y divide-[var(--border-hair)] border border-[var(--border-hair)] bg-[var(--bg-sheet)]">
              {group.items.map((item) => (
                <div
                  key={item.key}
                  className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between"
                >
                  <button
                    type="button"
                    onClick={() => void handleOpenEntry(item.key)}
                    className="min-w-0 flex-1 cursor-pointer border-0 bg-transparent p-0 text-left"
                  >
                    <div className="font-[family-name:var(--font-display-serif)] text-[1.05rem] text-[var(--ink-primary)] hover:text-[var(--accent-vermilion-ink)]">
                      {item.title}
                      {item.subtitle ? (
                        <span className="ml-2 text-[0.88rem] text-[var(--ink-secondary)]">
                          · {item.subtitle}
                        </span>
                      ) : null}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                      <span>
                        {item.kind === "reading"
                          ? mobileAppCopy.offlineKindReading
                          : mobileAppCopy.offlineKindWork}
                      </span>
                      {item.authorLabel ? <span>· {item.authorLabel}</span> : null}
                      <span>
                        · {mobileAppCopy.offlineCachedAtPrefix} {formatCachedDate(item.updatedAt)}
                      </span>
                    </div>
                  </button>

                  <div className="flex shrink-0 flex-wrap items-center gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium">
                    <button
                      type="button"
                      onClick={() => void handleTogglePin(item)}
                      className={`inline-flex min-h-[44px] cursor-pointer items-center gap-1 border px-3 ${
                        item.pinned
                          ? "border-[var(--accent-vermilion)] bg-[var(--surface-mark-reading)] text-[var(--accent-vermilion-ink)]"
                          : "border-[var(--border-control)] bg-transparent text-[var(--ink-primary)]"
                      }`}
                    >
                      <Icon name={item.pinned ? "pin-off" : "pin"} size={13} />
                      <span>
                        {item.pinned
                          ? mobileAppCopy.offlineSavedAction
                          : mobileAppCopy.offlineSaveAction}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleRemove(item.key)}
                      className="inline-flex min-h-[44px] cursor-pointer items-center border border-[var(--border-hair)] bg-transparent px-3 text-[var(--ink-muted)] hover:border-[var(--border-control)] hover:text-[var(--ink-primary)]"
                    >
                      {mobileAppCopy.offlineRemoveAction}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        ))}
    </div>
  );
}
