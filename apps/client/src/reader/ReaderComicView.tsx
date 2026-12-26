import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type Ref,
  type SyntheticEvent,
} from "react";
import { layoutComicPages } from "@powlshaw/reader-core";
import type { ReaderChapter } from "@/ports/types";
import {
  captureComicPosition,
  comicEdge,
  comicPageStart,
  comicReadingLine,
  comicScrollTop,
  type ComicPosition,
} from "./comicPosition";
import type { ReaderPosition, ReaderViewport } from "./ReaderNavigation";

export type ComicDirection = "rtl" | "ltr" | "strip";
type ComicMode = "auto" | "single" | "spread";
type ComicFit = "fit-page" | "fit-width";
export type ComicDisplay = ReturnType<typeof useComicLayout>["display"];
const asset = (page: ReaderChapter) =>
  page.imageUrl ?? page.paragraphs.find((p) => p.imageUrl)?.imageUrl;

export function ComicThumbnail({
  pages,
  group,
}: {
  pages: readonly ReaderChapter[];
  group: readonly number[];
}) {
  // The range label moves immediately. Decode originals only after the thumb pauses.
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setReady(true), 100);
    return () => window.clearTimeout(timer);
  }, []);
  if (!ready) return null;
  return (
    <span className="flex max-w-full">
      {group.map((i) => {
        const src = asset(pages[i]!);
        return src ? (
          <img key={i} src={src} alt="" className="max-h-[22dvh] min-w-0 max-w-24 object-contain" />
        ) : null;
      })}
    </span>
  );
}

type ComicSize = { width: number; height: number };

function groupPages(
  pages: readonly ReaderChapter[],
  direction: "rtl" | "ltr",
  sizes: WeakMap<ReaderChapter, ComicSize>,
) {
  const placements = layoutComicPages(
    pages.map((p) => {
      const known = sizes.get(p);
      if (known) return known;
      return p.imageWidth && p.imageHeight && p.imageWidth > 0 && p.imageHeight > 0
        ? { width: Math.ceil(p.imageWidth), height: Math.ceil(p.imageHeight) }
        : { width: 2, height: 3 };
    }),
    { singleCover: true, direction },
  );
  const result: number[][] = [];
  for (const { sourceOrdinal, side, spread } of placements) {
    const group = (result[spread] ??= []);
    if (side === "left") group.unshift(sourceOrdinal);
    else group.push(sourceOrdinal);
  }
  const byPage: number[] = [];
  result.forEach((group, index) => {
    for (const page of group) byPage[page] = index;
  });
  return { groups: result, byPage };
}

const autoSpread = () => window.innerWidth >= 1024 || window.innerWidth > window.innerHeight;

export function useComicLayout(
  pages: readonly ReaderChapter[],
  ordinal: number,
  direction: ComicDirection,
) {
  const [mode, setMode] = useState<ComicMode>("auto");
  const [fit, setFit] = useState<ComicFit>("fit-page");
  const [wide, setWide] = useState(autoSpread);
  const paired = direction !== "strip" && (mode === "spread" || (mode === "auto" && wide));
  const single = direction !== "strip" && !paired;
  const fitWidth = single && fit === "fit-width";
  const [pan, setPan] = useState({ up: false, down: false });
  const sizes = useRef(new Map<ReaderChapter, ComicSize>());
  const [spreadSizes, setSpreadSizes] = useState(() => new WeakMap<ReaderChapter, ComicSize>());
  const [consumed, setConsumed] = useState<ReadonlySet<number>>(() => new Set());
  const publish = useRef(0);
  useLayoutEffect(() => {
    sizes.current.clear();
    setConsumed(new Set());
  }, [pages]);
  useLayoutEffect(() => {
    // Reuse dimensions learned in strip/single mode before painting the first spread.
    if (paired && sizes.current.size) setSpreadSizes(new WeakMap(sizes.current));
    return () => {
      cancelAnimationFrame(publish.current);
      publish.current = 0;
    };
  }, [pages, paired]);
  useEffect(() => {
    if (!pages.length) return;
    const resize = () => setWide(autoSpread());
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, [pages.length]);
  const spreads = useMemo(
    () => (paired ? groupPages(pages, direction, spreadSizes) : null),
    [pages, direction, paired, spreadSizes],
  );
  const groupFor = useCallback(
    (page: number) => spreads?.groups[spreads.byPage[page] ?? -1] ?? [page],
    [spreads],
  );
  const visible = useMemo(
    () => (pages[ordinal] ? groupFor(ordinal) : []),
    [pages, ordinal, groupFor],
  );
  const consume = useCallback((indexes: readonly number[]) => {
    setConsumed((current) => {
      const next = new Set(current);
      for (const index of indexes) if (index >= 0) next.add(index);
      return next.size === current.size ? current : next;
    });
  }, []);
  useLayoutEffect(() => consume(visible), [consume, visible]);
  // A late wide image may split the adjacent pair. Keep the nearest original page.
  const prev = Math.min(...visible) - 1;
  const next = Math.max(...visible) + 1;
  const completionPercent = !pages.length ? 0 : Math.min(100, (consumed.size * 100) / pages.length);
  return {
    display: { mode, setMode, fit, setFit, single },
    fitWidth,
    pan,
    setPan,
    groupFor,
    visible,
    consumed,
    consume,
    completionPercent,
    prev: pages[prev] ? prev : undefined,
    next: pages[next] ? next : undefined,
    measure: (i: number, img: HTMLImageElement) => {
      const page = pages[i]!;
      if (
        (page.imageWidth && page.imageHeight) ||
        sizes.current.has(page) ||
        !img.naturalWidth ||
        !img.naturalHeight
      )
        return;
      sizes.current.set(page, { width: img.naturalWidth, height: img.naturalHeight });
      if (!paired || publish.current) return;
      publish.current = requestAnimationFrame(() => {
        publish.current = 0;
        setSpreadSizes(new WeakMap(sizes.current));
      });
    },
  };
}

function ComicPageImage({
  page,
  index,
  slot,
  count,
  strip,
  fitWidth,
  eager,
  onLoad,
  onFailed,
}: {
  page: ReaderChapter;
  index: number;
  slot: number;
  count: number;
  strip: boolean;
  fitWidth: boolean;
  eager: boolean;
  onLoad: (event: SyntheticEvent<HTMLImageElement>) => void;
  onFailed: () => void;
}) {
  const src = asset(page);
  const [status, setStatus] = useState<"loading" | "ready" | "failed" | "skipped">("loading");
  const [attempt, setAttempt] = useState(0);
  if (!src || status === "skipped") {
    return (
      <div
        className="grid place-items-center"
        data-comic-page={index}
        style={{
          position: "relative",
          minHeight: strip || fitWidth ? "50dvh" : undefined,
          width: strip || fitWidth ? "100%" : count === 2 ? "50%" : "100%",
          height: strip || fitWidth ? undefined : "100%",
          backgroundColor: "var(--bg-page)",
          color: "var(--ink-primary)",
        }}
      >
        <span role="status">{src ? "此页已跳过" : `第 ${index + 1} 页暂无图片`}</span>
      </div>
    );
  }
  const imageStyle: CSSProperties =
    strip || fitWidth
      ? {
          display: "block",
          width: "100%",
          height: "auto",
          aspectRatio: `auto ${page.imageWidth || 2}/${page.imageHeight || 3}`,
        }
      : {
          display: "block",
          width: "100%",
          height: "100%",
          objectFit: "contain",
          objectPosition: count === 1 ? "center" : slot === 0 ? "right center" : "left center",
        };
  return (
    <div
      data-comic-page={index}
      style={{
        position: "relative",
        display: "grid",
        placeItems: "center",
        width: strip || fitWidth ? "100%" : count === 2 ? "50%" : "100%",
        height: strip || fitWidth ? undefined : "100%",
        aspectRatio:
          strip || fitWidth ? `auto ${page.imageWidth || 2}/${page.imageHeight || 3}` : undefined,
        backgroundColor: "var(--bg-page)",
        color: "var(--ink-primary)",
      }}
    >
      <img
        key={`${page.key}-${attempt}`}
        src={src}
        alt={page.title || `第 ${index + 1} 页`}
        draggable={false}
        decoding="async"
        loading={strip && !eager ? "lazy" : "eager"}
        width={page.imageWidth}
        height={page.imageHeight}
        style={imageStyle}
        onLoad={(event) => {
          setStatus("ready");
          onLoad(event);
        }}
        onError={() => {
          setStatus("failed");
          onFailed();
        }}
      />
      {status === "loading" && (
        <div
          role="status"
          aria-live="polite"
          className="absolute inset-0 grid place-items-center p-3 text-center text-xs"
          style={{
            backgroundColor: "color-mix(in oklab, var(--bg-page) 96%, transparent)",
            color: "var(--ink-secondary)",
          }}
        >
          正在加载图片…
        </div>
      )}
      {status === "failed" && (
        <div
          className="absolute inset-0 grid place-items-center p-3 text-center"
          style={{
            backgroundColor: "var(--bg-sheet)",
            color: "var(--ink-primary)",
          }}
        >
          <div>
            <p role="alert">图片加载失败</p>
            <div className="mt-2 flex flex-wrap justify-center gap-2">
              <button
                type="button"
                className="reader-action"
                onClick={() => {
                  setStatus("loading");
                  setAttempt((value) => value + 1);
                }}
              >
                重试
              </button>
              <button type="button" className="reader-action" onClick={() => setStatus("skipped")}>
                跳过此页
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function decodePreloadedImage(image: HTMLImageElement) {
  if (typeof image.decode !== "function") return;
  void image.decode().catch(() => undefined);
}

function useComicPreload(pages: readonly ReaderChapter[], indices: readonly number[]) {
  const cache = useRef(new Map<string, HTMLImageElement>());
  useEffect(() => {
    const wanted = new Set<string>();
    for (const index of indices) {
      const src = asset(pages[index]!);
      if (!src) continue;
      wanted.add(src);
      if (cache.current.has(src)) continue;
      const image = new Image();
      image.decoding = "async";
      image.loading = "eager";
      image.src = src;
      cache.current.set(src, image);
      decodePreloadedImage(image);
    }
    for (const [src, image] of cache.current) {
      if (wanted.has(src)) continue;
      image.src = "";
      cache.current.delete(src);
    }
  }, [indices, pages]);
  useEffect(
    () => () => {
      for (const image of cache.current.values()) image.src = "";
      cache.current.clear();
    },
    [pages],
  );
}

function canPan(el: HTMLDivElement, delta: -1 | 1) {
  return delta < 0 ? el.scrollTop > 1 : el.scrollTop + el.clientHeight < el.scrollHeight - 1;
}

function stripPage(el: HTMLDivElement) {
  const edge = comicEdge(el);
  if (edge === "top") return 0;
  let lo = 0;
  let hi = el.children.length - 1;
  if (edge === "bottom") return hi;
  const y = comicReadingLine(el);
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if ((el.children[mid] as HTMLElement).offsetTop <= y) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

// One session owns the viewport and the image crossing the reading line. Pixel offsets
// remain the public navigation format. Only user scrolls replace the proportional anchor.
function trackComicPosition(
  el: HTMLDivElement,
  singlePage: number | null,
  updatePan: () => void,
  report: (page: number) => void,
) {
  const strip = singlePage === null;
  let page = singlePage ?? stripPage(el);
  let reported = page;
  let pendingPage: number | null = null;
  let image: HTMLImageElement | null = null;
  let anchor: ComicPosition | "page-start" | null = null;
  let stripTarget = el.scrollTop;
  let scrollFrame = 0;
  let resizeFrame = 0;
  let settleTimer = 0;
  let dragging = false;
  const observer = new ResizeObserver(scheduleCorrection);

  function capture(startPage?: number) {
    page = startPage ?? singlePage ?? stripPage(el);
    const item = el.children[strip ? page : 0];
    const next = item?.querySelector<HTMLImageElement>("img") ?? null;
    if (image !== next) {
      if (image) observer.unobserve(image);
      image = next;
      if (image) observer.observe(image);
    }
    // A short placeholder can clamp a jump to the bottom before the last image loads.
    anchor =
      image && startPage !== undefined && !image.complete
        ? "page-start"
        : image && captureComicPosition(el, image);
    stripTarget = el.scrollTop;
    updatePan();
  }

  function rangeClamped() {
    // scrollTop can be fractional even though the two heights are rounded.
    const max = Math.max(0, el.scrollHeight - el.clientHeight);
    return stripTarget > max && Math.abs(el.scrollTop - max) <= 1;
  }

  function movedBeforeScrollEvent() {
    return el.scrollTop !== stripTarget && !rangeClamped();
  }

  function scheduleCorrection() {
    if (dragging || scrollFrame || resizeFrame) return;
    resizeFrame = requestAnimationFrame(() => {
      resizeFrame = 0;
      // A compositor scroll can reach the viewport before its DOM event.
      if (movedBeforeScrollEvent()) {
        onScroll();
        return;
      }
      if (!anchor || !image) {
        capture();
        return;
      }
      if (!el.clientHeight || !image.offsetHeight) return;
      const target =
        anchor === "page-start" ? comicPageStart(el, image) : comicScrollTop(el, image, anchor);
      if (Math.abs(el.scrollTop - target) > 0.5) el.scrollTop = target;
      if (anchor === "page-start" && image.complete) anchor = captureComicPosition(el, image);
      stripTarget = el.scrollTop;
      updatePan();
    });
  }

  function settle() {
    const next = pendingPage;
    if (dragging || next === null) return;
    settleTimer = window.setTimeout(() => {
      if (movedBeforeScrollEvent()) {
        onScroll();
        return;
      }
      pendingPage = null;
      reported = next;
      report(next);
    }, 150);
  }

  function onScroll() {
    if (el.scrollTop === stripTarget && !scrollFrame) return;
    // A shrinking scroll range may clamp scrollTop before ResizeObserver runs.
    if (!dragging && !scrollFrame && rangeClamped()) {
      stripTarget = el.scrollTop;
      scheduleCorrection();
      return;
    }
    cancelAnimationFrame(resizeFrame);
    resizeFrame = 0;
    window.clearTimeout(settleTimer);
    if (scrollFrame) return;
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = 0;
      capture();
      pendingPage = strip && page !== reported ? page : null;
      settle();
    });
  }

  function startDrag() {
    dragging = true;
    cancelAnimationFrame(resizeFrame);
    resizeFrame = 0;
    window.clearTimeout(settleTimer);
  }

  function endDrag() {
    if (!dragging) return;
    dragging = false;
    scheduleCorrection();
    if (!scrollFrame) settle();
  }

  function cancelPending() {
    cancelAnimationFrame(scrollFrame);
    cancelAnimationFrame(resizeFrame);
    scrollFrame = resizeFrame = 0;
    pendingPage = null;
    window.clearTimeout(settleTimer);
  }

  observer.observe(el);
  capture();
  el.addEventListener("scroll", onScroll, { passive: true });
  el.addEventListener("pointerdown", startDrag, { passive: true });
  window.addEventListener("pointerup", endDrag);
  window.addEventListener("pointercancel", endDrag);
  return {
    jump(index: number, offset: number) {
      cancelPending();
      const item = el.children[index] as HTMLElement | undefined;
      el.scrollTop = (strip ? (item?.offsetTop ?? 0) : 0) + offset;
      reported = index;
      const lastStart =
        strip &&
        offset === 0 &&
        index === el.children.length - 1 &&
        el.scrollHeight > el.clientHeight;
      capture(lastStart ? index : undefined);
    },
    stripOffset(index: number) {
      if (anchor === "page-start" && page === index && !scrollFrame && !movedBeforeScrollEvent())
        return 0;
      return el.scrollTop - ((el.children[index] as HTMLElement)?.offsetTop ?? 0);
    },
    loaded(index: number) {
      if (index <= page) scheduleCorrection();
    },
    dispose() {
      cancelPending();
      observer.disconnect();
      el.removeEventListener("scroll", onScroll);
      el.removeEventListener("pointerdown", startDrag);
      window.removeEventListener("pointerup", endDrag);
      window.removeEventListener("pointercancel", endDrag);
    },
  };
}

type ComicProps = {
  pages: readonly ReaderChapter[];
  direction: ComicDirection;
  ordinal: number;
  position: ReaderPosition;
  layout: ReturnType<typeof useComicLayout>;
  viewport: Ref<ReaderViewport>;
  onVisible: (ordinal: number) => void;
};
export function ReaderComicView({
  pages,
  direction,
  ordinal,
  position,
  layout,
  viewport,
  onVisible,
}: ComicProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const strip = direction === "strip";
  const { fitWidth, setPan } = layout;
  const session = useRef<ReturnType<typeof trackComicPosition> | null>(null);
  const visible = useRef(onVisible);
  const singlePage = strip ? null : ordinal;
  const preloadIndices = useMemo(() => {
    const candidates = strip ? [ordinal - 1, ordinal + 1] : [layout.prev, layout.next];
    return candidates.filter(
      (index): index is number =>
        typeof index === "number" && Number.isInteger(index) && index >= 0 && index < pages.length,
    );
  }, [layout.next, layout.prev, layout.visible, ordinal, pages.length, strip]);
  useComicPreload(pages, preloadIndices);
  useLayoutEffect(() => {
    visible.current = onVisible;
  }, [onVisible]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !pages.length || (!strip && !fitWidth)) return;
    const update = () => {
      if (!fitWidth) return;
      const up = canPan(el, -1);
      const down = canPan(el, 1);
      setPan((prev) => (prev.up === up && prev.down === down ? prev : { up, down }));
    };
    const current = trackComicPosition(el, singlePage, update, (page) => visible.current(page));
    session.current = current;
    return () => {
      current.dispose();
      session.current = null;
    };
  }, [pages, strip, singlePage, fitWidth, setPan]);

  useLayoutEffect(() => {
    if (strip && position.followStrip) return;
    session.current?.jump(ordinal, position.scrollOffset ?? 0);
  }, [pages, position, strip, ordinal, fitWidth]);

  useImperativeHandle(
    viewport,
    () => ({
      fraction: () => 1,
      snapshot() {
        const el = scroller.current;
        if (!el) return {};
        if (fitWidth) return { scrollOffset: el.scrollTop };
        if (!strip) return {};
        return { scrollOffset: session.current?.stripOffset(ordinal) ?? 0 };
      },
      turn(delta) {
        const el = scroller.current;
        if (!el || (!strip && !fitWidth)) return false;
        // A strip owns the entire book. Only a single page can hand off to another page.
        if (!canPan(el, delta)) return strip;
        el.scrollBy({ top: delta * el.clientHeight * 0.88 });
        return true;
      },
    }),
    [strip, ordinal, fitWidth],
  );

  const indices = strip ? pages.map((_, i) => i) : layout.visible;
  return (
    <div
      ref={scroller}
      className={strip ? "reader-strip" : "reader-spread"}
      data-fit-width={fitWidth || undefined}
      data-manual-anchor={strip || undefined}
    >
      {indices.map((i, slot) => {
        return (
          <ComicPageImage
            key={`${pages[i]!.key}:${asset(pages[i]!) ?? "missing"}`}
            page={pages[i]!}
            index={i}
            slot={slot}
            count={indices.length}
            strip={strip}
            fitWidth={fitWidth}
            eager={!strip || Math.abs(i - ordinal) <= 1}
            onLoad={(e) => {
              layout.measure(i, e.currentTarget);
              session.current?.loaded(i);
            }}
            onFailed={() => session.current?.loaded(i)}
          />
        );
      })}
    </div>
  );
}
