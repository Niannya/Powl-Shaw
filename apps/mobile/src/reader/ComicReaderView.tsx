/*
 * Refactoring UI Step 1-3 Constraint Brief (ComicReaderView):
 * - Content Ranking: Primary = Unfiltered comic artwork at 0px seamless spread (shared integer height) | Secondary = 4-action plain-language HUD (`目录 / 缩略图 / 显示 / 设置`) | Tertiary = Page ordinal indicator
 * - Palette: 3 comic canvases (`dark-gray #1C1A18` default, `pure-black #0B0B0C`, `paper #F7F6F3`), ZERO CSS filter on artwork
 * - Geometry (`V-08 / Q11`): Monotonic half-page slot cursor (`layoutComicPages`), `20w > 23h` wide/spread独占, `spreadHeight` integer height, `ComicLocator` always bound to `sourceOrdinal`
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { StatusBar, Style } from "@capacitor/status-bar";
import {
  layoutComicPages,
  MOBILE_COPY,
  spreadHeight,
  type ComicLocator,
} from "@powlshaw/contracts";
import { Icon } from "@/components/primitives";
import { bindKeyboardTurner } from "@/reader/keyboard-turner";
import { DeviceBridge, type Partition, type TopLayer } from "@/native";
import { resolveComicPageUrls, type StoredBook } from "@/storage/golden-store";
import type { ComicPageItem } from "@/storage/ui-types";

export type { ComicPageItem };

export type ComicCanvasMode = "dark-gray" | "pure-black" | "paper";
export type ComicReadDirection = "rtl" | "ltr" | "scroll";

const CANVAS_STYLES: Readonly<
  Record<ComicCanvasMode, { readonly label: string; readonly bg: string; readonly fg: string }>
> = {
  "dark-gray": { label: "深灰", bg: "#1C1A18", fg: "#EBE6DE" },
  "pure-black": { label: "纯黑", bg: "#0B0B0C", fg: "#EBE6DE" },
  paper: { label: "素纸", bg: "#F7F6F3", fg: "#1C1A18" },
};

function computeDefaultScrollMode(pages: readonly ComicPageItem[], singleCover: boolean): boolean {
  if (pages.length === 0) return false;
  const contentPages = singleCover && pages.length > 1 ? pages.slice(1) : pages;
  const ratios = contentPages.map((p) => p.height / Math.max(1, p.width)).sort((a, b) => a - b);
  const mid = Math.floor(ratios.length / 2);
  const median =
    ratios.length % 2 === 1
      ? (ratios[mid] ?? 0)
      : ((ratios[mid - 1] ?? 0) + (ratios[mid] ?? 0)) / 2;
  return median >= 2.2;
}

export function ComicReaderView({
  bookId,
  title,
  book,
  partition,
  contentRevision = 1,
  pages: rawPages,
  initialOrdinal = 0,
  initialDirection,
  onLocatorChange,
  onTopLayerChange,
  dismissTopLayerSignal = 0,
  onExit,
}: Readonly<{
  bookId: string;
  title: string;
  book?: StoredBook;
  partition?: Partition;
  contentRevision?: number;
  pages: readonly ComicPageItem[];
  initialOrdinal?: number;
  initialDirection?: ComicReadDirection;
  onLocatorChange?: (locator: ComicLocator, progressPct: number) => void;
  onTopLayerChange?: (layer: TopLayer) => void;
  dismissTopLayerSignal?: number;
  onExit: () => void;
}>) {
  const [resolvedPages, setResolvedPages] = useState<readonly ComicPageItem[]>(rawPages);
  useEffect(() => {
    let active = true;
    let dispose: (() => void) | undefined;
    if (book && book.comicPages && book.comicPages.length > 0) {
      void resolveComicPageUrls(book, partition)
        .then((res) => {
          if (!active) {
            res.dispose();
            return;
          }
          dispose = res.dispose;
          setResolvedPages(res.pages);
        })
        .catch(() => {
          if (active) setResolvedPages(rawPages);
        });
    } else {
      setResolvedPages(rawPages);
    }
    return () => {
      active = false;
      dispose?.();
    };
  }, [book, partition, rawPages]);
  const pages = resolvedPages;
  const [singleCover, setSingleCover] = useState(true);
  const [direction, setDirection] = useState<ComicReadDirection>(
    () => initialDirection ?? (computeDefaultScrollMode(pages, true) ? "scroll" : "rtl"),
  );
  const [canvasMode, setCanvasMode] = useState<ComicCanvasMode>("dark-gray");
  useEffect(() => {
    const style = CANVAS_STYLES[canvasMode];
    const dark = canvasMode !== "paper";
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", style.bg);
    if (!Capacitor.isNativePlatform()) return;
    void StatusBar.setStyle({ style: dark ? Style.Dark : Style.Light }).catch(() => {});
    void DeviceBridge.setSystemChrome({ backgroundColor: style.bg, dark }).catch(() => {});
  }, [canvasMode]);
  const [showThinGutter, setShowThinGutter] = useState(false);
  const [dualPageEnabled, setDualPageEnabled] = useState(true);
  const [slotDeltas, setSlotDeltas] = useState<Partial<Record<number, 1>>>({});
  const [currentOrdinal, setCurrentOrdinal] = useState(() =>
    Math.max(0, Math.min(initialOrdinal, Math.max(0, pages.length - 1))),
  );
  const [hudVisible, setHudVisible] = useState(true);
  const [drawer, setDrawer] = useState<"none" | "toc" | "thumbs" | "display" | "settings">("none");
  const [viewport, setViewport] = useState(() => ({
    w: typeof window !== "undefined" ? window.innerWidth : 390,
    h: typeof window !== "undefined" ? (window.visualViewport?.height ?? window.innerHeight) : 844,
  }));
  const stageRef = useRef<HTMLDivElement>(null);
  const scrollPageRefs = useRef<Map<number, HTMLImageElement>>(new Map());
  const initialScrolledRef = useRef(false);

  useEffect(() => {
    const syncSize = () => {
      const rect = stageRef.current?.getBoundingClientRect();
      setViewport({
        w: Math.max(240, Math.floor(rect?.width ?? window.innerWidth)),
        h: Math.max(
          240,
          Math.floor(rect?.height ?? window.visualViewport?.height ?? window.innerHeight),
        ),
      });
    };
    syncSize();
    window.addEventListener("resize", syncSize);
    window.visualViewport?.addEventListener("resize", syncSize);
    return () => {
      window.removeEventListener("resize", syncSize);
      window.visualViewport?.removeEventListener("resize", syncSize);
    };
  }, []);

  const canDualSpread = direction !== "scroll" && dualPageEnabled && viewport.w >= 640;

  const placements = useMemo(() => {
    if (!pages.length) return [];
    return layoutComicPages(
      pages.map((p) => ({
        width: Math.max(1, Math.round(p.width)),
        height: Math.max(1, Math.round(p.height)),
      })),
      {
        singleCover,
        direction: direction === "ltr" ? "ltr" : "rtl",
        slotDeltas,
      },
    );
  }, [pages, singleCover, direction, slotDeltas]);

  const spreads = useMemo(() => {
    const bySpread = new Map<number, typeof placements>();
    for (const item of placements) {
      const arr = bySpread.get(item.spread) ?? [];
      arr.push(item);
      bySpread.set(item.spread, arr);
    }
    return Array.from(bySpread.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([, items]) => items);
  }, [placements]);

  const activeSpreadIndex = useMemo(() => {
    if (!canDualSpread) return currentOrdinal;
    const found = spreads.findIndex((items) =>
      items.some((p) => p.sourceOrdinal === currentOrdinal),
    );
    return found >= 0 ? found : 0;
  }, [canDualSpread, currentOrdinal, spreads]);

  const activeSpreadItems = canDualSpread
    ? (spreads[activeSpreadIndex] ?? [])
    : placements[currentOrdinal]
      ? [placements[currentOrdinal]!]
      : [];

  useEffect(() => {
    const page = pages[currentOrdinal];
    if (!page || !onLocatorChange) return;
    const pct = Math.round(((currentOrdinal + 1) / Math.max(1, pages.length)) * 100);
    onLocatorChange(
      {
        bookId,
        contentRevision,
        pageAssetId: page.assetId,
        sourceOrdinal: page.sourceOrdinal,
        normalizedFocus: { x: 0.5, y: 0.5 },
      },
      pct,
    );
  }, [bookId, contentRevision, currentOrdinal, onLocatorChange, pages]);

  // Restore saved scroll position and track visible page ordinal in vertical scroll mode
  useEffect(() => {
    if (direction !== "scroll" || pages.length === 0) return;
    if (!initialScrolledRef.current && initialOrdinal > 0) {
      initialScrolledRef.current = true;
      scrollPageRefs.current.get(initialOrdinal)?.scrollIntoView({ block: "start" });
    }
    if (typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        let bestOrd = -1;
        let bestRatio = 0;
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const ord = Number((entry.target as HTMLElement).dataset.ordinal ?? "-1");
          if (ord >= 0 && entry.intersectionRatio >= bestRatio) {
            bestRatio = entry.intersectionRatio;
            bestOrd = ord;
          }
        }
        if (bestOrd >= 0) setCurrentOrdinal(bestOrd);
      },
      { root: stageRef.current, threshold: [0.25, 0.5, 0.75] },
    );
    for (const el of scrollPageRefs.current.values()) observer.observe(el);
    return () => observer.disconnect();
  }, [direction, initialOrdinal, pages]);

  // Notify Predictive Back state machine whenever comic drawer opens/closes (`P1-21`)
  useEffect(() => {
    onTopLayerChange?.(drawer !== "none" ? "Sheet" : "None");
  }, [drawer, onTopLayerChange]);

  const lastDismissRef = useRef(dismissTopLayerSignal);
  useEffect(() => {
    if (dismissTopLayerSignal === lastDismissRef.current) return;
    lastDismissRef.current = dismissTopLayerSignal;
    if (drawer !== "none") setDrawer("none");
  }, [dismissTopLayerSignal, drawer]);

  // Independent Escape dismissal works in both paginated AND vertical scroll modes (`P2-31`)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (drawer !== "none") {
        e.preventDefault();
        setDrawer("none");
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [drawer]);

  const goDelta = (delta: 1 | -1) => {
    if (!pages.length) return;
    if (canDualSpread) {
      const nextSpread = Math.max(0, Math.min(spreads.length - 1, activeSpreadIndex + delta));
      const firstOrdinal = spreads[nextSpread]?.[0]?.sourceOrdinal;
      if (firstOrdinal !== undefined) setCurrentOrdinal(firstOrdinal);
    } else {
      setCurrentOrdinal((cur) => Math.max(0, Math.min(pages.length - 1, cur + delta)));
    }
  };

  useEffect(() => {
    if (direction === "scroll") return;
    return bindKeyboardTurner(
      document,
      () => ({
        writingMode: direction === "rtl" ? "vertical-rl" : "horizontal-tb",
        oneHandMode: false,
      }),
      (action) => {
        if (action === "next") goDelta(1);
        else if (action === "previous") goDelta(-1);
        else if (action === "close") {
          if (drawer !== "none") setDrawer("none");
          else onExit();
        }
      },
    );
  });

  const handleShiftDualOffset = () => {
    setSlotDeltas((prev) => {
      const next = { ...prev };
      if (next[currentOrdinal] === 1) {
        delete next[currentOrdinal];
      } else {
        next[currentOrdinal] = 1;
      }
      return next;
    });
  };

  const canvas = CANVAS_STYLES[canvasMode];
  const gapPx: 0 | 2 = showThinGutter ? 2 : 0;

  // Shared integer height for seamless 0px dual spread (`V-08 / visual-system.md §6.6`)
  const renderedDual = useMemo(() => {
    if (!canDualSpread || activeSpreadItems.length !== 2) return null;
    const leftPlacement = activeSpreadItems.find((i) => i.side === "left");
    const rightPlacement = activeSpreadItems.find((i) => i.side === "right");
    if (!leftPlacement || !rightPlacement) return null;
    const leftPage = pages[leftPlacement.sourceOrdinal];
    const rightPage = pages[rightPlacement.sourceOrdinal];
    if (!leftPage || !rightPage) return null;
    const r1 = leftPage.width / Math.max(1, leftPage.height);
    const r2 = rightPage.width / Math.max(1, rightPage.height);
    const sharedH = Math.max(120, spreadHeight(viewport.w, viewport.h, r1, r2, gapPx));
    return {
      leftPage,
      rightPage,
      sharedH,
      leftW: Math.floor(sharedH * r1),
      rightW: Math.floor(sharedH * r2),
    };
  }, [activeSpreadItems, canDualSpread, gapPx, pages, viewport.h, viewport.w]);

  const handleStageTap = (clientX: number) => {
    if (direction === "scroll") {
      setHudVisible((v) => !v);
      return;
    }
    const ratio = clientX / Math.max(1, window.innerWidth);
    if (ratio < 0.3) {
      goDelta(direction === "rtl" ? 1 : -1);
    } else if (ratio > 0.7) {
      goDelta(direction === "rtl" ? -1 : 1);
    } else {
      setHudVisible((v) => !v);
    }
  };

  return (
    <div
      className="relative flex min-h-dvh w-full flex-col select-none"
      style={{ backgroundColor: canvas.bg, color: canvas.fg }}
    >
      {/* Top HUD */}
      {hudVisible ? (
        <header
          className="fixed inset-x-0 top-0 z-30 flex items-center justify-between border-b border-[var(--border-hair)] px-2"
          style={{
            backgroundColor: canvas.bg,
            paddingTop: "var(--safe-area-top)",
            minHeight: "calc(48px + var(--safe-area-top))",
          }}
        >
          <button
            type="button"
            onClick={onExit}
            aria-label="返回书架"
            className="inline-flex h-[44px] w-[44px] items-center justify-center border-0 bg-transparent text-current cursor-pointer"
          >
            <Icon name="arrow-left" size={17} />
          </button>
          <span className="truncate px-2 font-[family-name:var(--font-display-serif)] text-[14px]">
            {title}
          </span>
          <span className="ps-tabular px-2 font-[family-name:var(--font-mono)] text-[12px] opacity-80">
            {pages.length ? `${currentOrdinal + 1} / ${pages.length}` : "0 / 0"}
          </span>
        </header>
      ) : null}

      {/* Main Artwork Stage (ZERO CSS image filters!) */}
      <div
        ref={stageRef}
        onClick={(e) => handleStageTap(e.clientX)}
        className={
          direction === "scroll"
            ? "flex min-h-dvh w-full flex-col items-center overflow-y-auto pt-[56px] pb-[72px]"
            : "flex h-dvh w-full items-center justify-center overflow-hidden"
        }
      >
        {pages.length === 0 ? (
          <p className="ps-ui-micro">暂无漫画页面</p>
        ) : direction === "scroll" ? (
          <div className="flex w-full max-w-[820px] flex-col items-center">
            {pages.map((page) => (
              <img
                key={page.assetId}
                ref={(el) => {
                  if (el) scrollPageRefs.current.set(page.sourceOrdinal, el);
                  else scrollPageRefs.current.delete(page.sourceOrdinal);
                }}
                data-ordinal={page.sourceOrdinal}
                src={page.src}
                alt={page.label}
                width={page.width}
                height={page.height}
                loading="lazy"
                className="block h-auto w-full max-w-full"
              />
            ))}
          </div>
        ) : renderedDual ? (
          <div
            className="flex items-center justify-center"
            style={{ gap: `${gapPx}px` }}
            aria-label={`第 ${renderedDual.leftPage.sourceOrdinal + 1} 与 ${renderedDual.rightPage.sourceOrdinal + 1} 页双页`}
          >
            <img
              src={renderedDual.leftPage.src}
              alt={renderedDual.leftPage.label}
              width={renderedDual.leftW}
              height={renderedDual.sharedH}
              className="block shrink-0 object-contain object-right"
              style={{ width: `${renderedDual.leftW}px`, height: `${renderedDual.sharedH}px` }}
            />
            <img
              src={renderedDual.rightPage.src}
              alt={renderedDual.rightPage.label}
              width={renderedDual.rightW}
              height={renderedDual.sharedH}
              className="block shrink-0 object-contain object-left"
              style={{ width: `${renderedDual.rightW}px`, height: `${renderedDual.sharedH}px` }}
            />
          </div>
        ) : (
          (() => {
            const single = pages[activeSpreadItems[0]?.sourceOrdinal ?? currentOrdinal];
            if (!single) return null;
            return (
              <img
                src={single.src}
                alt={single.label}
                className="block max-h-full max-w-full object-contain"
              />
            );
          })()
        )}
      </div>

      {/* Drawers (`目录 / 缩略图 / 显示 / 设置`) */}
      {drawer !== "none" ? (
        <section
          aria-label="漫画面板"
          className="fixed inset-x-0 bottom-0 z-40 mx-auto flex max-h-[60dvh] w-full max-w-[720px] flex-col border-t border-[var(--border-control)] bg-[var(--bg-sheet)] text-[var(--ink-primary)]"
          style={{
            boxShadow: "var(--shadow-popover)",
            paddingBottom: "var(--safe-area-bottom)",
          }}
        >
          <div className="flex h-[48px] items-center justify-between border-b border-[var(--border-hair)] px-4">
            <span className="font-[family-name:var(--font-display-serif)] text-[15px]">
              {drawer === "toc"
                ? MOBILE_COPY.reader.comic[0]
                : drawer === "thumbs"
                  ? MOBILE_COPY.reader.comic[1]
                  : drawer === "display"
                    ? MOBILE_COPY.reader.comic[2]
                    : MOBILE_COPY.reader.comic[3]}
            </span>
            <button
              type="button"
              onClick={() => setDrawer("none")}
              aria-label="关闭面板"
              className="inline-flex h-[44px] w-[44px] items-center justify-center border-0 bg-transparent text-[var(--ink-muted)] cursor-pointer"
            >
              <Icon name="x" size={16} />
            </button>
          </div>

          <div className="ps-drawer-scroll flex flex-1 flex-col gap-3 p-4">
            {drawer === "toc" ? (
              <div className="flex flex-col divide-y divide-[var(--row-rule-l3)]">
                {pages.map((p) => (
                  <button
                    key={p.assetId}
                    type="button"
                    onClick={() => {
                      setCurrentOrdinal(p.sourceOrdinal);
                      setDrawer("none");
                    }}
                    className="flex min-h-[44px] items-center justify-between border-0 bg-transparent px-1 text-left cursor-pointer"
                    style={{
                      borderLeft:
                        p.sourceOrdinal === currentOrdinal
                          ? "2px solid var(--accent-vermilion)"
                          : "2px solid transparent",
                    }}
                  >
                    <span className="truncate ps-ui-micro text-[var(--ink-primary)]">
                      {p.label}
                    </span>
                    <span className="ps-tabular font-[family-name:var(--font-mono)] text-[11px] text-[var(--ink-muted)]">
                      P.{p.sourceOrdinal + 1}
                    </span>
                  </button>
                ))}
              </div>
            ) : drawer === "thumbs" ? (
              <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-5">
                {pages.map((p) => (
                  <button
                    key={p.assetId}
                    type="button"
                    onClick={() => {
                      setCurrentOrdinal(p.sourceOrdinal);
                      setDrawer("none");
                    }}
                    className="flex flex-col items-center gap-1 border bg-[var(--bg-whisper)] p-1 cursor-pointer"
                    style={{
                      borderColor:
                        p.sourceOrdinal === currentOrdinal
                          ? "var(--accent-vermilion)"
                          : "var(--border-hair)",
                    }}
                  >
                    <img
                      src={p.src}
                      alt={p.label}
                      loading="lazy"
                      className="aspect-[2/3] w-full object-cover"
                    />
                    <span className="ps-tabular font-[family-name:var(--font-mono)] text-[11px] text-[var(--ink-muted)]">
                      {p.sourceOrdinal + 1}
                    </span>
                  </button>
                ))}
              </div>
            ) : drawer === "display" ? (
              <>
                <div className="flex items-center justify-between gap-2">
                  <span className="ps-ui-micro text-[var(--ink-secondary)]">阅读方向</span>
                  <div className="grid grid-cols-3 bg-[var(--bg-whisper)] p-0.5">
                    {(
                      [
                        ["rtl", MOBILE_COPY.comic.rtl],
                        ["ltr", MOBILE_COPY.comic.ltr],
                        ["scroll", MOBILE_COPY.comic.scroll],
                      ] as const
                    ).map(([dir, label]) => (
                      <button
                        key={dir}
                        type="button"
                        aria-pressed={direction === dir}
                        onClick={() => setDirection(dir)}
                        className={`min-h-[44px] border-0 px-2 ps-ui-micro cursor-pointer ${
                          direction === dir
                            ? "bg-[var(--bg-sheet)] text-[var(--ink-primary)]"
                            : "bg-transparent text-[var(--ink-muted)]"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="ps-ui-micro text-[var(--ink-secondary)]">画布底色</span>
                  <div className="grid grid-cols-3 bg-[var(--bg-whisper)] p-0.5">
                    {(["dark-gray", "pure-black", "paper"] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        aria-pressed={canvasMode === m}
                        onClick={() => setCanvasMode(m)}
                        className={`min-h-[44px] border-0 px-3 ps-ui-micro cursor-pointer ${
                          canvasMode === m
                            ? "bg-[var(--bg-sheet)] text-[var(--ink-primary)]"
                            : "bg-transparent text-[var(--ink-muted)]"
                        }`}
                      >
                        {CANVAS_STYLES[m].label}
                      </button>
                    ))}
                  </div>
                </div>
              </>
            ) : (
              <div className="flex flex-col divide-y divide-[var(--row-rule-l3)]">
                <div className="flex min-h-[48px] items-center justify-between">
                  <span className="ps-ui-micro text-[var(--ink-primary)]">宽屏双页对开</span>
                  <button
                    type="button"
                    aria-pressed={dualPageEnabled}
                    onClick={() => setDualPageEnabled((v) => !v)}
                    className="min-h-[44px] min-w-[44px] border border-[var(--border-control)] bg-transparent px-3 ps-ui-micro text-[var(--ink-primary)] cursor-pointer"
                  >
                    {dualPageEnabled ? "开" : "关"}
                  </button>
                </div>
                <div className="flex min-h-[48px] items-center justify-between">
                  <span className="ps-ui-micro text-[var(--ink-primary)]">
                    {MOBILE_COPY.comic.cover}
                  </span>
                  <button
                    type="button"
                    aria-pressed={singleCover}
                    onClick={() => setSingleCover((v) => !v)}
                    className="min-h-[44px] min-w-[44px] border border-[var(--border-control)] bg-transparent px-3 ps-ui-micro text-[var(--ink-primary)] cursor-pointer"
                  >
                    {singleCover ? "开" : "关"}
                  </button>
                </div>
                <div className="flex min-h-[48px] items-center justify-between">
                  <span className="ps-ui-micro text-[var(--ink-primary)]">
                    {MOBILE_COPY.comic.gap}
                  </span>
                  <button
                    type="button"
                    aria-pressed={showThinGutter}
                    onClick={() => setShowThinGutter((v) => !v)}
                    className="min-h-[44px] min-w-[44px] border border-[var(--border-control)] bg-transparent px-3 ps-ui-micro text-[var(--ink-primary)] cursor-pointer"
                  >
                    {showThinGutter ? "开" : "关"}
                  </button>
                </div>
                <div className="flex min-h-[48px] items-center justify-between">
                  <span className="ps-ui-micro text-[var(--ink-primary)]">
                    {MOBILE_COPY.comic.shift}
                  </span>
                  <button
                    type="button"
                    onClick={handleShiftDualOffset}
                    className="min-h-[44px] border border-[var(--border-control)] bg-transparent px-3 ps-ui-micro text-[var(--ink-primary)] cursor-pointer"
                  >
                    {slotDeltas[currentOrdinal] ? "已偏移 · 还原" : "在此页错开 1 槽"}
                  </button>
                </div>
              </div>
            )}
          </div>
        </section>
      ) : null}

      {/* Bottom 4-Action Plain-Language Comic HUD (`目录 / 缩略图 / 显示 / 设置`) */}
      {hudVisible && drawer === "none" ? (
        <nav
          aria-label="漫画工具栏"
          className="fixed inset-x-0 bottom-0 z-30 border-t border-[var(--border-hair)]"
          style={{
            backgroundColor: canvas.bg,
            paddingBottom: "var(--safe-area-bottom)",
          }}
        >
          <div className="mx-auto grid h-[52px] max-w-[720px] grid-cols-4">
            {(
              [
                ["toc", MOBILE_COPY.reader.comic[0], "list"],
                ["thumbs", MOBILE_COPY.reader.comic[1], "grid"],
                ["display", MOBILE_COPY.reader.comic[2], "book-open"],
                ["settings", MOBILE_COPY.reader.comic[3], "sliders"],
              ] as const
            ).map(([key, label, icon]) => (
              <button
                key={key}
                type="button"
                onClick={() => setDrawer(key)}
                className="flex min-h-[44px] flex-col items-center justify-center gap-0.5 border-0 bg-transparent text-current cursor-pointer"
              >
                <Icon name={icon} size={16} />
                <span className="ps-ui-micro text-[11px] leading-none">{label}</span>
              </button>
            ))}
          </div>
        </nav>
      ) : null}
    </div>
  );
}
