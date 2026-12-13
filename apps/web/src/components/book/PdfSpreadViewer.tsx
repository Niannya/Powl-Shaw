"use client";

import { useSiteCopy } from "@/lib/ui/site-copy-context";
import { useEffect, useRef, useState } from "react";
import { P2_UI_COPY } from "@/config/site-copy";
import { DelayedLoadingText, Icon, PaperButton, StatusNotice } from "@/components/primitives";

export interface PdfSpreadViewerProps {
  pdfUrl: string;
  fileName: string;
  declaredPageCount?: number | null;
}

/**
 * Scriptless `pdf_spread` Sandbox Viewer (`04 §4 R1`):
 * Uses `pdfjs-dist` with `isEvalSupported: false` and `enableScripting: false` (canvas-only render,
 * zero PDF JavaScript execution) supporting desktop double-page spread (`>= 1024px`) & single-page fallback.
 */
export function PdfSpreadViewer({
  pdfUrl,
  fileName,
  declaredPageCount,
}: Readonly<PdfSpreadViewerProps>) {
  const catalog = useSiteCopy();

  const [numPages, setNumPages] = useState<number>(declaredPageCount ?? 0);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [spreadMode, setSpreadMode] = useState<"double" | "single">("double");
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const leftCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const rightCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const pdfDocRef = useRef<{
    numPages: number;
    getPage: (pageNumber: number) => Promise<{
      getViewport: (opts: { scale: number }) => { width: number; height: number };
      render: (opts: { canvasContext: CanvasRenderingContext2D; viewport: unknown }) => {
        promise: Promise<void>;
        cancel?: () => void;
      };
    }>;
    destroy: () => Promise<void>;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      await Promise.resolve();
      if (cancelled) return;
      setLoading(true);
      setError(null);
      try {
        const pdfjs = await import("pdfjs-dist");
        // Strictly disable PDF JavaScript execution & eval in the sandbox (`04 §4 R1`)
        const loadingTask = pdfjs.getDocument({
          url: pdfUrl,
          isEvalSupported: false,
          enableScripting: false,
          useSystemFonts: false,
        } as unknown as Parameters<typeof pdfjs.getDocument>[0]);
        const doc = await loadingTask.promise;
        const destroyable = doc as unknown as { destroy?: () => Promise<void> };
        if (cancelled) {
          await destroyable.destroy?.();
          return;
        }
        pdfDocRef.current = doc as unknown as typeof pdfDocRef.current;
        setNumPages(doc.numPages);
        setCurrentPage(1);
        setLoading(false);
      } catch {
        if (!cancelled) {
          setError("PDF 加载失败，请刷新或切换到标准版阅读。");
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      const prev = pdfDocRef.current;
      pdfDocRef.current = null;
      if (prev) void prev.destroy();
    };
  }, [pdfUrl]);

  useEffect(() => {
    const doc = pdfDocRef.current;
    if (!doc || loading || error || numPages === 0) return;

    let cancelled = false;
    const renderOne = async (pageNum: number, canvas: HTMLCanvasElement | null) => {
      if (!canvas || pageNum < 1 || pageNum > numPages) return;
      const page = await doc.getPage(pageNum);
      if (cancelled) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const baseViewport = page.getViewport({ scale: 1 });
      const targetCssWidth = spreadMode === "double" ? 360 : 620;
      const scale = (targetCssWidth / Math.max(1, baseViewport.width)) * dpr;
      const viewport = page.getViewport({ scale });
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      canvas.style.width = `${Math.round(viewport.width / dpr)}px`;
      canvas.style.height = `${Math.round(viewport.height / dpr)}px`;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      await page.render({ canvasContext: ctx, viewport }).promise;
    };

    void (async () => {
      try {
        await renderOne(currentPage, leftCanvasRef.current);
        if (spreadMode === "double" && currentPage + 1 <= numPages) {
          await renderOne(currentPage + 1, rightCanvasRef.current);
        } else if (rightCanvasRef.current) {
          const ctx = rightCanvasRef.current.getContext("2d");
          ctx?.clearRect(0, 0, rightCanvasRef.current.width, rightCanvasRef.current.height);
        }
      } catch {
        // Ignore cancelled page render transitions
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [currentPage, spreadMode, numPages, loading, error]);

  const step = spreadMode === "double" ? 2 : 1;
  const workCopy = P2_UI_COPY.work;

  return (
    <section className="ps-pdf-spread-stage my-6" aria-label={fileName}>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hair)] pb-3 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
        <div className="flex items-center gap-2">
          <Icon name="shield" size={14} />
          <span>{workCopy.pdfSandboxBadge}</span>
          <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
            {numPages > 0 ? `${currentPage} / ${numPages}` : fileName}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setSpreadMode((prev) => (prev === "double" ? "single" : "double"))}
            className="hidden min-h-[38px] cursor-pointer items-center gap-1 border border-[var(--border-control)] bg-[var(--bg-sheet)] px-2.5 text-[12px] text-[var(--ink-primary)] lg:inline-flex"
          >
            <Icon name="columns-2" size={13} />
            <span>
              {spreadMode === "double" ? workCopy.pdfSinglePage : workCopy.pdfDoubleSpread}
            </span>
          </button>
          <PaperButton
            variant="secondary"
            disabled={currentPage <= 1}
            onClick={() => setCurrentPage((p) => Math.max(1, p - step))}
          >
            {workCopy.pdfPrevPage}
          </PaperButton>
          <PaperButton
            variant="secondary"
            disabled={numPages === 0 || currentPage + step > numPages}
            onClick={() => setCurrentPage((p) => Math.min(numPages, p + step))}
          >
            {workCopy.pdfNextPage}
          </PaperButton>
        </div>
      </div>

      {loading ? (
        <DelayedLoadingText
          delayMs={200}
          label={catalog.chrome.status.loadingDelayed}
          minHeightClass="min-h-[260px] justify-center"
        />
      ) : error ? (
        <StatusNotice variant="error">{error}</StatusNotice>
      ) : (
        <div className="ps-pdf-canvas-grid" data-spread={spreadMode}>
          <canvas
            ref={leftCanvasRef}
            className="max-w-full border border-[var(--border-hair)] bg-[var(--bg-sheet)]"
          />
          {spreadMode === "double" && currentPage + 1 <= numPages ? (
            <canvas
              ref={rightCanvasRef}
              className="hidden max-w-full border border-[var(--border-hair)] bg-[var(--bg-sheet)] lg:block"
            />
          ) : null}
        </div>
      )}
    </section>
  );
}
