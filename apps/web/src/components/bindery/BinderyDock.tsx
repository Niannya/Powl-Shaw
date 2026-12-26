"use client";

import { useExtraCopy, useSiteCopy } from "@/lib/ui/site-copy-context";
import { useEffect, useState, type ChangeEvent } from "react";
import Link from "next/link";
import { fetchAnthologyBundleAction } from "@/app/(editorial)/search/actions";
import { Icon, PaperButton, PaperDialog, StatusNotice } from "@/components/primitives";
import { formatSiteCopy } from "@/config/site-copy";
import { useBinderyBasket } from "@/lib/ui/bindery-basket";
import { buildAnthologyEpubBlob } from "@/lib/ui/book-anthology-epub";
import { downloadBlob } from "@/lib/ui/download-blob";
import {
  computeSaddleStitchSheetOrder,
  imposeSaddleStitchA4Pdf,
  type SaddleStitchSheetSpec,
} from "@/lib/ui/saddle-stitch-pdf";
import { PDFDocument } from "pdf-lib";

// Keep the reader's restore controls above the dock as actions wrap or notices appear.
function reserveBookDockSpace(dock: HTMLElement | null) {
  const book = dock?.closest<HTMLElement>('[data-shell="book"]');
  if (!dock || !book) return;

  const update = () => {
    const { height } = dock.getBoundingClientRect();
    // Reuse the dock's CSS bottom expression so nav and safe-area changes stay live.
    book.style.setProperty("--book-dock-offset", `calc(${dock.style.bottom} + ${height}px)`);
  };
  update();
  const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
  observer?.observe(dock, { box: "border-box" });
  return () => {
    observer?.disconnect();
    book.style.removeProperty("--book-dock-offset");
  };
}

/**
 * Shared Sitewide Floating `订书机` Bindery Dock (`09 §3 R2`, `D21`, `D50`, `D75`):
 * - Mounted once in `(editorial)` and `(book)` shells so `/powlshaw`, `/events`, `/authors/[slug]`,
 *   `/salon/threads/[id]`, `/works/[slug]`, and `/search` all light up one consistent bindery dock.
 * - Strictly renders `null` when `basket.count === 0` (zero screen footprint when empty).
 * - Respects `env(safe-area-inset-bottom)` and `pointer: coarse` `>= 44px` hit targets.
 */
export function BinderyDock() {
  const catalog = useSiteCopy();
  const p3Copy = useExtraCopy("p3");
  const p6Copy = useExtraCopy("p6");

  const basket = useBinderyBasket();
  const searchCopy = catalog.pages.search;
  const p3 = p3Copy.search;
  const p6 = p6Copy.salon;

  const [notice, setNotice] = useState<{
    readonly variant: "info" | "success" | "error";
    readonly text: string;
  } | null>(null);
  const [exportingEpub, setExportingEpub] = useState(false);
  const [saddleOpen, setSaddleOpen] = useState(false);
  const [imposingPdf, setImposingPdf] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [lastSheetOrder, setLastSheetOrder] = useState<readonly SaddleStitchSheetSpec[]>([]);

  const dockExpanded = basket.count > 0 && !collapsed;
  const dockPillVisible = basket.count > 0 && collapsed;

  useEffect(() => {
    if (typeof document === "undefined") return;
    if (dockExpanded) {
      document.documentElement.setAttribute("data-bindery-dock-open", "true");
    } else {
      document.documentElement.removeAttribute("data-bindery-dock-open");
    }
    if (dockPillVisible) {
      document.documentElement.setAttribute("data-bindery-dock-pill", "true");
    } else {
      document.documentElement.removeAttribute("data-bindery-dock-pill");
    }
    return () => {
      document.documentElement.removeAttribute("data-bindery-dock-open");
      document.documentElement.removeAttribute("data-bindery-dock-pill");
    };
  }, [dockExpanded, dockPillVisible]);

  if (basket.count === 0) return null;

  const handleExportEpub = async () => {
    if (basket.count === 0 || exportingEpub) return;
    setExportingEpub(true);
    setNotice(null);
    try {
      const bundle = await fetchAnthologyBundleAction(basket.slugs);
      if (bundle.works.length === 0) {
        setNotice({ variant: "error", text: catalog.empty.binderyNoEligible });
        return;
      }
      const blob = await buildAnthologyEpubBlob(bundle, p6.binderyCoverTitle);
      downloadBlob(blob, `powlshaw-anthology-${Date.now()}.epub`);
      const skipNote =
        bundle.skippedSlugs.length > 0
          ? ` ${formatSiteCopy(p3.binderySkippedTemplate, { count: bundle.skippedSlugs.length })}`
          : "";
      setNotice({ variant: "success", text: `${p3.binderyEpubDone}${skipNote}` });
    } catch {
      setNotice({ variant: "error", text: catalog.errors.unexpectedErrorDescription });
    } finally {
      setExportingEpub(false);
    }
  };

  const handleSaddlePdfSelect = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setImposingPdf(true);
    setNotice(null);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const srcDoc = await PDFDocument.load(bytes);
      setLastSheetOrder(computeSaddleStitchSheetOrder(srcDoc.getPageCount()));
      const outBytes = await imposeSaddleStitchA4Pdf(bytes);
      const copy = new Uint8Array(outBytes.byteLength);
      copy.set(outBytes);
      downloadBlob(
        new Blob([copy], { type: "application/pdf" }),
        `powlshaw-a4-saddle-stitch-${Date.now()}.pdf`,
      );
      setNotice({ variant: "success", text: p3.saddleStitchDone });
    } catch {
      setNotice({ variant: "error", text: p3.saddleStitchError });
    } finally {
      setImposingPdf(false);
    }
  };

  const pageLabel = (n: number | null) => (n === null ? p6.binderySaddleBlankPage : String(n));

  return (
    <>
      {collapsed ? (
        <button
          ref={reserveBookDockSpace}
          type="button"
          data-component="bindery-dock-pill"
          onClick={() => setCollapsed(false)}
          className="fixed right-3 z-[106] inline-flex min-h-[44px] cursor-pointer items-center gap-2 border border-[var(--ink-primary)] bg-[var(--bg-sheet)] px-3.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)] shadow-[var(--shadow-popover)] hover:bg-[var(--bg-whisper)]"
          style={{
            bottom: "calc(0.75rem + var(--app-bottom-nav-h, 0px) + var(--safe-area-bottom, 0px))",
          }}
        >
          <Icon name="book-open" size={14} />
          <span>{p3.staplerHeading}</span>
          <span className="font-[family-name:var(--font-mono)] text-[var(--accent-vermilion-ink)] tabular-nums">
            {basket.count}
          </span>
        </button>
      ) : (
        <aside
          ref={reserveBookDockSpace}
          aria-label={p3.staplerHeading}
          data-component="bindery-dock"
          className="fixed inset-x-0 z-[106] border-t border-[var(--ink-primary)] bg-[var(--bg-sheet)] px-4 pt-3 shadow-[0_-8px_24px_color-mix(in_oklab,var(--ink-primary)_12%,transparent)]"
          style={{
            bottom: "var(--app-bottom-nav-h, 0px)",
            paddingBottom: "calc(0.75rem + var(--safe-area-bottom, 0px))",
          }}
        >
          <div className="mx-auto flex max-w-[1200px] flex-col gap-2">
            {notice ? (
              <div className="flex items-center justify-between gap-2">
                <StatusNotice variant={notice.variant}>{notice.text}</StatusNotice>
                <button
                  type="button"
                  aria-label={p6.cancelAction}
                  onClick={() => setNotice(null)}
                  className="inline-flex min-h-[32px] min-w-[32px] shrink-0 cursor-pointer items-center justify-center border-0 bg-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)] [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px]"
                >
                  <Icon name="x" size={14} />
                </button>
              </div>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <span className="font-[family-name:var(--font-display-serif)] text-[0.95rem] text-[var(--ink-primary)]">
                  {p3.staplerHeading}
                </span>
                <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--accent-vermilion-ink)] tabular-nums">
                  {formatSiteCopy(searchCopy.basketStatusTemplate, { count: basket.count })}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    basket.clear();
                    setNotice(null);
                  }}
                  className="min-h-[32px] cursor-pointer border-0 bg-transparent px-1.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)] underline hover:text-[var(--accent-vermilion-ink)] [@media(pointer:coarse)]:min-h-[44px]"
                >
                  {searchCopy.basketClearDanger}
                </button>
                <button
                  type="button"
                  onClick={() => setCollapsed(true)}
                  className="min-h-[32px] cursor-pointer border-0 bg-transparent px-1.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:underline [@media(pointer:coarse)]:min-h-[44px]"
                >
                  {catalog.chrome.nav.mobileDrawerClose}
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <PaperButton
                  variant="primary"
                  disabled={exportingEpub}
                  onClick={() => void handleExportEpub()}
                >
                  <Icon name="download" size={14} />
                  <span>{exportingEpub ? p3.binderyExporting : searchCopy.exportEpubAction}</span>
                </PaperButton>
                <Link
                  href="/bindery/print"
                  className="inline-flex min-h-[38px] items-center gap-1.5 border border-[var(--border-control)] bg-[var(--bg-sheet)] px-3 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)] no-underline hover:border-[var(--ink-primary)] [@media(pointer:coarse)]:min-h-[44px]"
                >
                  <Icon name="printer" size={14} />
                  <span>{searchCopy.printA5Action}</span>
                </Link>
                <PaperButton variant="secondary" onClick={() => setSaddleOpen(true)}>
                  <Icon name="book-open" size={14} />
                  <span>{searchCopy.openSaddleStitchTool}</span>
                </PaperButton>
              </div>
            </div>
          </div>
        </aside>
      )}

      <PaperDialog
        open={saddleOpen}
        onClose={() => setSaddleOpen(false)}
        title={searchCopy.saddleStitchTitle}
      >
        <div className="flex flex-col gap-4">
          <p className="m-0 font-[family-name:var(--font-body-serif)] text-[0.9rem] leading-[1.75] text-[var(--ink-secondary)]">
            {searchCopy.saddleStitchDropHint}
          </p>
          <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium leading-[1.6] text-[var(--ink-muted)]">
            {p6.binderySaddleGuideHint}
          </p>
          <label className="flex min-h-[56px] cursor-pointer items-center justify-center gap-2 border border-dashed border-[var(--border-control)] bg-[var(--bg-page)] px-4 py-3 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-primary)] hover:border-[var(--ink-primary)]">
            <Icon name="upload" size={15} />
            <span>{imposingPdf ? p3.binderyExporting : p3.saddleStitchButton}</span>
            <input
              type="file"
              accept="application/pdf,.pdf"
              disabled={imposingPdf}
              onChange={(e) => void handleSaddlePdfSelect(e)}
              className="sr-only"
            />
          </label>

          {lastSheetOrder.length > 0 ? (
            <div className="border-t border-[var(--border-hair)] pt-3">
              <p className="m-0 mb-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                {p6.binderySaddleOrderHeading}
              </p>
              <ol className="m-0 list-none space-y-1 p-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)] tabular-nums">
                {lastSheetOrder.map((sheet) => (
                  <li key={sheet.sheetNumber}>
                    {formatSiteCopy(p6.binderySaddleSheetTemplate, {
                      sheet: sheet.sheetNumber,
                      frontLeft: pageLabel(sheet.front[0]),
                      frontRight: pageLabel(sheet.front[1]),
                      backLeft: pageLabel(sheet.back[0]),
                      backRight: pageLabel(sheet.back[1]),
                    })}
                  </li>
                ))}
              </ol>
            </div>
          ) : null}
        </div>
      </PaperDialog>
    </>
  );
}
