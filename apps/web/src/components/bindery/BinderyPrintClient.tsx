"use client";

import { BreadcrumbBar } from "@/components/editorial/BreadcrumbBar";
import { useExtraCopy, useSiteCopy } from "@/lib/ui/site-copy-context";
import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import type { AnthologyBundleDto } from "@powlshaw/contracts";
import { PDFDocument } from "pdf-lib";
import { fetchAnthologyBundleAction } from "@/app/(editorial)/search/actions";
import {
  ArictiaButton,
  EmptyState,
  Icon,
  PaperButton,
  PaperDialog,
  StatusNotice,
} from "@/components/primitives";
import { formatSiteCopy } from "@/config/site-copy";
import { useBinderyBasket } from "@/lib/ui/bindery-basket";
import { buildAnthologyEpubBlob } from "@/lib/ui/book-anthology-epub";
import { downloadBlob } from "@/lib/ui/download-blob";
import {
  computeSaddleStitchSheetOrder,
  imposeSaddleStitchA4Pdf,
  type SaddleStitchSheetSpec,
} from "@/lib/ui/saddle-stitch-pdf";

export interface BinderyPrintClientProps {
  readonly querySlugs: readonly string[];
}

const PAGEDJS_A5_CSS = `
@page {
  size: A5 portrait;
  margin: 16mm 14mm 18mm 14mm;
  @bottom-center {
    content: counter(page);
    font-size: 9pt;
    color: #53504a;
  }
}
@page :first {
  @bottom-center {
    content: none;
  }
}
.ps-bindery-prose, .ps-bindery-prose * {
  writing-mode: horizontal-tb;
  text-orientation: mixed;
}
.ps-bindery-prose p {
  text-indent: 2em;
  margin: 0 0 0.55em 0;
  line-height: 1.82;
}
.ps-bindery-chapter {
  break-before: page;
  page-break-before: always;
}
`;

/**
 * Pure A5 Print Layer (`/bindery/print`, `09 §3 R2`, `D21`, `D50`, `D75`):
 * - Uses dynamic `pagedjs` `Previewer` to paginate works into true A5 (`148mm × 210mm`) folios
 *   with automatic `quiet_poetry` horizontal normalization and safe native `@page` fallback.
 * - Includes direct `fflate` EPUB 3.0 export and local `pdf-lib` A4 double-sided saddle-stitch
 *   booklet imposition (`(8,1),(2,7),(6,3),(4,5)` for 8 pages) right beside `window.print()`.
 */
export function BinderyPrintClient({ querySlugs }: Readonly<BinderyPrintClientProps>) {
  const catalog = useSiteCopy();
  const p3Copy = useExtraCopy("p3");
  const p6Copy = useExtraCopy("p6");

  const basket = useBinderyBasket();
  const p3 = p3Copy.search;
  const p6 = p6Copy.salon;
  const searchCopy = catalog.pages.search;

  const targetSlugs = querySlugs.length > 0 ? querySlugs : basket.slugs;
  const slugsKey = targetSlugs.filter(Boolean).join(",");

  const [attempt, setAttempt] = useState(0);
  // A retry or a return to a previous selection starts with no settled result.
  const request = useMemo(() => ({ slugsKey, attempt }), [slugsKey, attempt]);
  const [bundleState, setBundleState] = useState<
    | {
        readonly request: typeof request;
        readonly state: "loaded";
        readonly data: AnthologyBundleDto;
      }
    | { readonly request: typeof request; readonly state: "failed" }
    | null
  >(null);

  const [pagedMode, setPagedMode] = useState<"paged" | "raw">("paged");
  const [pagedResult, setPagedResult] = useState<
    | { readonly request: typeof request; readonly state: "ready"; readonly pageCount: number }
    | { readonly request: typeof request; readonly state: "fallback" }
    | null
  >(null);
  const [actionNotice, setActionNotice] = useState<{
    readonly variant: "info" | "success" | "error";
    readonly text: string;
  } | null>(null);
  const [exportingEpub, setExportingEpub] = useState(false);
  const [saddleOpen, setSaddleOpen] = useState(false);
  const [imposingPdf, setImposingPdf] = useState(false);
  const [imposedSheets, setImposedSheets] = useState<readonly SaddleStitchSheetSpec[]>([]);

  const sourceArticleRef = useRef<HTMLElement | null>(null);
  const pagedMountRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!request.slugsKey) return;
    let active = true;
    void fetchAnthologyBundleAction(request.slugsKey.split(","))
      .then((res) => {
        if (active) setBundleState({ request, state: "loaded", data: res });
      })
      .catch(() => {
        if (active) setBundleState({ request, state: "failed" });
      });
    return () => {
      active = false;
    };
  }, [request]);

  const result = bundleState?.request === request ? bundleState : null;
  const loading = slugsKey.length > 0 && !result;
  const bundle = result?.state === "loaded" ? result.data : null;
  const isOverPagedBudget = Boolean(bundle && bundle.estimatedA5Pages > 120);

  const pagedStatus = useMemo<
    | { readonly state: "idle" }
    | { readonly state: "running" }
    | { readonly state: "ready"; readonly pageCount: number }
    | { readonly state: "fallback" }
  >(() => {
    if (!bundle || bundle.works.length === 0 || pagedMode !== "paged") {
      return { state: "idle" };
    }
    if (isOverPagedBudget) {
      return { state: "fallback" };
    }
    if (pagedResult?.request === request) {
      return pagedResult.state === "ready"
        ? { state: "ready", pageCount: pagedResult.pageCount }
        : { state: "fallback" };
    }
    return { state: "running" };
  }, [bundle, isOverPagedBudget, pagedMode, pagedResult, request]);

  // Run Paged.js A5 Previewer when `pagedMode === "paged"` and bundle fits within interactive budget (`<= 120` est. A5 pages)
  useEffect(() => {
    const sourceEl = sourceArticleRef.current;
    const mountEl = pagedMountRef.current;
    if (
      !bundle ||
      bundle.works.length === 0 ||
      pagedMode !== "paged" ||
      isOverPagedBudget ||
      !sourceEl ||
      !mountEl
    ) {
      mountEl?.replaceChildren();
      return;
    }

    let cancelled = false;
    let activePreviewer: { polisher?: { destroy?: () => void } } | null = null;
    // A cancelled Previewer can still append pages. Give each run its own subtree.
    const previewRoot = document.createElement("div");
    mountEl.replaceChildren(previewRoot);

    void (async () => {
      try {
        const pagedMod = await import("pagedjs");
        await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
        if (cancelled) return;
        const PreviewerCtor = pagedMod.Previewer;
        if (!PreviewerCtor) {
          setPagedResult({ request, state: "fallback" });
          return;
        }
        const clone = sourceEl.cloneNode(true) as HTMLElement;
        clone.classList.remove("hidden", "ps-bindery-source-hidden");
        const fragment = document.createDocumentFragment();
        fragment.appendChild(clone);
        const sheetKey = `${window.location.origin}/bindery-a5.css`;
        const previewer = new PreviewerCtor();
        activePreviewer = previewer;
        // Bypass `event-emitter/pipe.js` (`es5-ext` CJS/ESM interop bug under Turbopack) while registering all native Paged.js handlers.
        if (Array.isArray(pagedMod.registeredHandlers)) {
          previewer.initializeHandlers = () => {
            const instances = pagedMod.registeredHandlers.map(
              (HandlerCtor) => new HandlerCtor(previewer.chunker, previewer.polisher, previewer),
            );
            for (const handler of instances) {
              if (typeof handler.on === "function") {
                handler.on("size", (size: unknown) => {
                  previewer.size = size;
                  previewer.emit?.("size", size);
                });
                handler.on("atpages", (pages: unknown) => {
                  previewer.atpages = pages;
                  previewer.emit?.("atpages", pages);
                });
              }
            }
            return instances;
          };
        }
        const flow = await previewer.preview(
          fragment,
          [{ [sheetKey]: PAGEDJS_A5_CSS }],
          previewRoot,
        );
        if (cancelled) {
          previewer.polisher?.destroy?.();
          return;
        }
        const renderedPages =
          typeof flow?.total === "number" && flow.total > 0
            ? flow.total
            : previewRoot.querySelectorAll(".pagedjs_page").length;
        if (renderedPages > 0) {
          setPagedResult({ request, state: "ready", pageCount: renderedPages });
        } else {
          setPagedResult({ request, state: "fallback" });
        }
      } catch {
        if (!cancelled) {
          previewRoot.remove();
          setPagedResult({ request, state: "fallback" });
        }
      }
    })();

    return () => {
      cancelled = true;
      previewRoot.remove();
      try {
        activePreviewer?.polisher?.destroy?.();
      } catch {
        // Ignore cleanup when polisher did not finish setup
      }
    };
  }, [bundle, isOverPagedBudget, pagedMode, request]);

  const previewPageCount = useMemo(() => {
    if (pagedStatus.state === "ready") return pagedStatus.pageCount;
    return bundle?.estimatedA5Pages ?? 0;
  }, [bundle?.estimatedA5Pages, pagedStatus]);

  const plannedSheets = useMemo(
    () => computeSaddleStitchSheetOrder(previewPageCount),
    [previewPageCount],
  );

  const handleExportEpub = async () => {
    if (!bundle || bundle.works.length === 0 || exportingEpub) return;
    setExportingEpub(true);
    setActionNotice(null);
    try {
      const blob = await buildAnthologyEpubBlob(bundle, p6.binderyCoverTitle);
      downloadBlob(blob, `powlshaw-anthology-${Date.now()}.epub`);
      setActionNotice({ variant: "success", text: p3.binderyEpubDone });
    } catch {
      setActionNotice({ variant: "error", text: catalog.errors.unexpectedErrorDescription });
    } finally {
      setExportingEpub(false);
    }
  };

  const handleSaddlePdfSelect = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setImposingPdf(true);
    setActionNotice(null);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const srcDoc = await PDFDocument.load(bytes);
      setImposedSheets(computeSaddleStitchSheetOrder(srcDoc.getPageCount()));
      const outBytes = await imposeSaddleStitchA4Pdf(bytes);
      const copy = new Uint8Array(outBytes.byteLength);
      copy.set(outBytes);
      downloadBlob(
        new Blob([copy], { type: "application/pdf" }),
        `powlshaw-a4-saddle-stitch-${Date.now()}.pdf`,
      );
      setActionNotice({ variant: "success", text: p3.saddleStitchDone });
    } catch {
      setActionNotice({ variant: "error", text: p3.saddleStitchError });
    } finally {
      setImposingPdf(false);
    }
  };

  const pageLabel = (n: number | null) => (n === null ? p6.binderySaddleBlankPage : String(n));
  const showingPagedSheets = pagedMode === "paged" && pagedStatus.state === "ready";
  const paginating = pagedStatus.state === "running";
  const displaySheets = imposedSheets.length > 0 ? imposedSheets : plannedSheets.slice(0, 8);

  return (
    <main className="ps-bindery-root min-h-dvh overflow-x-clip bg-[var(--bg-page)] px-4 py-6 text-[var(--ink-primary)] sm:px-8">
      <BreadcrumbBar
        className="ps-bindery-controls mx-auto max-w-[780px]"
        items={[{ label: searchCopy.title, href: "/search" }, { label: p3.binderyPrintTitle }]}
      />
      {/* Screen-only control strip (hidden in `@media print`) */}
      <div className="ps-bindery-controls mx-auto mb-6 flex max-w-[780px] flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hair)] pb-4">
        <div className="flex flex-wrap items-center gap-3">
          {bundle && bundle.works.length > 0 ? (
            <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--accent-vermilion-ink)] tabular-nums">
              {formatSiteCopy(p6.binderyCountTemplate, { count: bundle.works.length })}
            </span>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {bundle && bundle.works.length > 0 ? (
            <>
              <PaperButton
                variant="secondary"
                onClick={() => {
                  setPagedResult(null);
                  setPagedMode((prev) => (prev === "paged" ? "raw" : "paged"));
                }}
              >
                <span>
                  {pagedMode === "paged" ? p6.binderyA5ToggleRaw : p6.binderyA5TogglePaged}
                </span>
              </PaperButton>
              <PaperButton
                variant="secondary"
                disabled={exportingEpub}
                onClick={() => void handleExportEpub()}
              >
                <Icon name="download" size={14} />
                <span>{exportingEpub ? p3.binderyExporting : searchCopy.exportEpubAction}</span>
              </PaperButton>
              <PaperButton variant="secondary" onClick={() => setSaddleOpen(true)}>
                <Icon name="book-open" size={14} />
                <span>{searchCopy.openSaddleStitchTool}</span>
              </PaperButton>
            </>
          ) : null}

          <ArictiaButton
            tone="zone"
            disabled={!bundle || bundle.works.length === 0 || paginating}
            onClick={() => window.print()}
          >
            <Icon name="printer" size={14} />
            <span>{p3.binderyPrintAction}</span>
          </ArictiaButton>
        </div>
      </div>

      {/* Status & Paged.js feedback strip */}
      <div className="ps-bindery-controls mx-auto mb-5 flex max-w-[780px] flex-col gap-2.5">
        {bundle && actionNotice ? (
          <StatusNotice variant={actionNotice.variant}>{actionNotice.text}</StatusNotice>
        ) : null}
        {bundle && bundle.skippedSlugs.length > 0 ? (
          <StatusNotice variant="info">
            {formatSiteCopy(p3.binderySkippedTemplate, { count: bundle.skippedSlugs.length })}
          </StatusNotice>
        ) : null}
        {bundle && previewPageCount > 100 ? (
          <StatusNotice variant="info">{searchCopy.overPageLimitWarning}</StatusNotice>
        ) : null}
        {bundle && bundle.works.length > 0 && pagedMode === "paged" ? (
          <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)] tabular-nums">
            {pagedStatus.state === "running"
              ? p6.binderyA5PreviewRunning
              : pagedStatus.state === "ready"
                ? formatSiteCopy(p6.binderyA5PreviewReadyTemplate, {
                    pages: pagedStatus.pageCount,
                  })
                : pagedStatus.state === "fallback"
                  ? p6.binderyA5PreviewFallback
                  : null}
          </p>
        ) : null}
      </div>

      {loading ? (
        <p className="mx-auto max-w-[148mm] py-10 text-center font-[family-name:var(--font-body-serif)] text-[0.95rem] text-[var(--ink-muted)]">
          {catalog.chrome.status.loadingDelayed}
        </p>
      ) : result?.state === "failed" ? (
        <div className="ps-bindery-controls mx-auto flex max-w-[148mm] flex-wrap items-center gap-3">
          <StatusNotice variant="error">{catalog.errors.serviceUnavailableTitle}</StatusNotice>
          <PaperButton type="button" variant="secondary" onClick={() => setAttempt((n) => n + 1)}>
            {catalog.errors.retryAction}
          </PaperButton>
        </div>
      ) : !bundle || bundle.works.length === 0 ? (
        <div className="mx-auto max-w-[148mm]">
          <EmptyState message={catalog.empty.binderyNoEligible} />
        </div>
      ) : (
        <>
          {/* Keep measurement out of the manuscript flow without hiding it from layout. */}
          <div
            ref={pagedMountRef}
            data-component="bindery-pagedjs-mount"
            inert={!showingPagedSheets}
            aria-hidden={!showingPagedSheets}
            className={`ps-pagedjs-mount mx-auto w-full max-w-full overflow-x-auto ${
              showingPagedSheets
                ? "block"
                : paginating
                  ? "invisible fixed inset-0 block print:hidden"
                  : "hidden"
            }`}
          />

          {/* Canonical Source Folio (cloned into Paged.js or printed directly in raw/fallback mode) */}
          <article
            ref={sourceArticleRef}
            className={`ps-bindery-sheet mx-auto w-full max-w-[148mm] min-w-0 overflow-x-clip break-words border border-[var(--border-hair)] bg-[var(--bg-sheet)] px-4 py-8 sm:px-8 sm:py-12 ${
              showingPagedSheets ? "ps-bindery-source-hidden hidden" : "block"
            }`}
          >
            {/* Cover & TOC */}
            <header className="mb-10 border-b-2 border-[var(--ink-primary)] pb-6">
              <p
                lang="en"
                className="m-0 font-[family-name:var(--font-mono)] text-[11px] tracking-[0.14em] text-[var(--ink-muted)]"
              >
                POWLSHAW · EST. 2017 · A5 BINDERY
              </p>
              <h1 className="mt-3 mb-2 font-[family-name:var(--font-display-serif)] text-[1.8rem] font-normal tracking-[0.06em]">
                {p6.binderyCoverTitle}
              </h1>
              <ol className="mt-6 flex list-decimal flex-col gap-1.5 pl-5 font-[family-name:var(--font-body-serif)] text-[0.9rem] text-[var(--ink-secondary)]">
                {bundle.works.map((w) => (
                  <li key={w.slug}>
                    <span className="text-[var(--ink-primary)]">{w.title}</span>
                    <span className="mx-2 text-[var(--ink-muted)]">·</span>
                    <span>{w.bylineText}</span>
                  </li>
                ))}
              </ol>
            </header>

            {/* Works (`normalizedHorizontalHtml` already strips custom CSS & normalizes vertical poetry) */}
            {bundle.works.map((work) => (
              <section key={work.slug} className="ps-bindery-chapter mb-12">
                <header className="mb-6 border-b border-[var(--border-hair)] pb-3">
                  <h2 className="m-0 font-[family-name:var(--font-display-serif)] text-[1.35rem] font-normal">
                    {work.title}
                  </h2>
                  <p className="mt-1.5 mb-0 font-[family-name:var(--font-marginalia)] text-[0.88rem] text-[var(--ink-secondary)]">
                    {work.bylineText}
                    {work.publishedYearMonth ? ` · ${work.publishedYearMonth}` : ""}
                  </p>
                </header>

                <div
                  className="ps-prose ps-bindery-prose font-[family-name:var(--font-body-serif)] text-[0.96rem] leading-[1.85]"
                  data-paragraph-mode="cjk_indent"
                  dangerouslySetInnerHTML={{ __html: work.normalizedHorizontalHtml }}
                />

                {work.sidenotes.length > 0 ? (
                  <aside className="mt-6 border-t border-[var(--border-hair)] pt-4 font-[family-name:var(--font-marginalia)] text-[0.85rem] text-[var(--ink-secondary)]">
                    <h3 className="m-0 mb-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                      {p6.binderySidenotesHeading}
                    </h3>
                    <ol className="m-0 flex list-decimal flex-col gap-1.5 pl-5">
                      {work.sidenotes.map((sn) => (
                        <li key={sn.id} dangerouslySetInnerHTML={{ __html: sn.contentHtml }} />
                      ))}
                    </ol>
                  </aside>
                ) : null}
              </section>
            ))}
          </article>
        </>
      )}

      {/* A4 Saddle-Stitch Local PDF Imposition Dialog */}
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

          {displaySheets.length > 0 ? (
            <div className="border-t border-[var(--border-hair)] pt-3">
              <p className="m-0 mb-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                {p6.binderySaddleOrderHeading}
              </p>
              <ol className="m-0 list-none space-y-1 p-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)] tabular-nums">
                {displaySheets.map((sheet) => (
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
    </main>
  );
}
