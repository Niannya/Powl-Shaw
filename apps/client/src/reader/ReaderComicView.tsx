import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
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
  const publish = useRef(0);
  useLayoutEffect(() => {
    sizes.current.clear();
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
  // A late wide image may split the adjacent pair. Keep the nearest original page.
  const prev = Math.min(...visible) - 1;
  const next = Math.max(...visible) + 1;
  return {
    display: { mode, setMode, fit, setFit, single },
    fitWidth,
    pan,
    setPan,
    groupFor,
    visible,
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
    const next = item instanceof HTMLImageElement ? item : null;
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
  el.addEventListener("scroll", onScroll);
  el.addEventListener("pointerdown", startDrag);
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
        const page = pages[i]!,
          src = asset(page);
        if (!src)
          return (
            <div className="grid min-h-[50dvh] place-items-center" key={page.key}>
              第 {i + 1} 页暂无图片
            </div>
          );
        return (
          <img
            key={page.key}
            src={src}
            alt={page.title || `第 ${i + 1} 页`}
            draggable={false}
            loading={strip && Math.abs(i - ordinal) > 1 ? "lazy" : "eager"}
            width={page.imageWidth}
            height={page.imageHeight}
            onLoad={(e) => {
              layout.measure(i, e.currentTarget);
              session.current?.loaded(i);
            }}
            style={
              strip || fitWidth
                ? { aspectRatio: `auto ${page.imageWidth || 2}/${page.imageHeight || 3}` }
                : {
                    width: indices.length === 2 ? "50%" : "100%",
                    objectPosition:
                      indices.length === 1 ? "center" : slot === 0 ? "right center" : "left center",
                  }
            }
          />
        );
      })}
    </div>
  );
}
