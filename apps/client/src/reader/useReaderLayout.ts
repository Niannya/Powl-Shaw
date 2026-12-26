import {
  useCallback,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
} from "react";
import { clusterAnnotationDots } from "@powlshaw/reader-core";
import type { CoReadingBubbleItem, ReaderChapter, ReaderTypographyPrefs } from "@/ports/types";
import type { ReaderPosition, ReaderViewport } from "./ReaderNavigation";
import {
  bindReaderFrame,
  canUseReaderSpread,
  captureReadingAnchor,
  placeReaderPosition,
} from "./readerAnchor";

export const columnGap = 56;
function jumpParagraph(position: ReaderPosition) {
  if (position.resumed || position.landing || position.atEnd) return;
  if (position.paragraphIndex !== undefined && position.paragraphIndex >= 0)
    return position.paragraphIndex;
}

type LayoutOptions = {
  prefs: ReaderTypographyPrefs;
  position: ReaderPosition;
  chapter: ReaderChapter;
  viewport: Ref<ReaderViewport>;
  typography: string;
  onPositionChange: () => void;
  onPrefetch: (delta: -1 | 1) => boolean | Promise<boolean>;
};

export function useReaderLayout({
  prefs,
  position,
  chapter,
  viewport,
  typography,
  onPositionChange,
  onPrefetch,
}: LayoutOptions) {
  const prefetch = useEffectEvent(onPrefetch);
  const frame = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLElement>(null);
  const vertical = prefs.writingDirection === "vertical-rl";
  const paged = !vertical && prefs.pageTurnMode !== "scroll";
  const [layout, setLayout] = useState({
    spread: false,
    page: 0,
    total: 1,
    stride: 0,
    leaves: 1,
    animateTurn: false,
  });
  // Several inputs can arrive before React commits the track transform.
  // Advance from the last accepted page and only capture text from a committed page.
  const latestLayout = useRef(layout);
  const renderedLayout = useRef(layout);
  const applyLayout = useCallback((next: typeof layout) => {
    latestLayout.current = next;
    setLayout(next);
  }, []);
  useLayoutEffect(() => {
    renderedLayout.current = layout;
  }, [layout]);
  const anchor = useRef<ReaderPosition | null>(position);
  const direction = useRef<-1 | 1>(1);
  const pendingPrefetch = useRef(new Set<-1 | 1>());
  const residentPrefetch = useRef(new Set<-1 | 1>());
  const prefetchChapter = useRef<string | number>(chapter.index);
  const lastCaptured = useRef<ReaderPosition | null>(null);
  const releaseAnchor = useRef<(() => void) | null>(null);
  const [jumpFocus, setJumpFocus] = useState<number>();

  useLayoutEffect(() => {
    const chapterIdentity = position.chapterKey ?? position.chapterIndex;
    if (prefetchChapter.current !== chapterIdentity) {
      pendingPrefetch.current.clear();
      residentPrefetch.current.clear();
      prefetchChapter.current = chapterIdentity;
    }
    anchor.current = position;
    direction.current = position.landing === "chapter-end" || position.atEnd ? -1 : 1;
    setJumpFocus(jumpParagraph(position));
  }, [position]);

  useLayoutEffect(() => {
    const el = frame.current!,
      article = track.current!;
    let pending = 0;
    let scrollTimer: number | undefined;
    let scrollLeft = el.scrollLeft,
      scrollTop = el.scrollTop;
    let landingTimer: number | undefined;
    // Use the measured page, never the initial one-page placeholder. Scroll
    // readers reach this check at rest, off the fling's hot path.
    const warmNeighbor = () => {
      const delta = direction.current;
      const { page, total, stride } = latestLayout.current;
      if (!stride || pendingPrefetch.current.has(delta) || residentPrefetch.current.has(delta))
        return;
      if (paged) {
        const remaining = delta === 1 ? total - page - 1 : page;
        if (remaining > 2 && (total - remaining) / total < 0.85) return;
      } else {
        const extent = vertical
          ? el.scrollWidth - el.clientWidth
          : el.scrollHeight - el.clientHeight;
        const offset = vertical ? -el.scrollLeft : el.scrollTop;
        if (extent > 0 && (delta === 1 ? offset : extent - offset) / extent < 0.85) return;
      }
      const result = prefetch(delta);
      if (!result) return;
      pendingPrefetch.current.add(delta);
      void Promise.resolve(result)
        .then((ready) => {
          pendingPrefetch.current.delete(delta);
          if (ready) residentPrefetch.current.add(delta);
        })
        .catch(() => pendingPrefetch.current.delete(delta));
    };
    const remember = () => {
      // Keep the same character through resize bursts and late font loads. Never
      // replace an explicit jump with the first line of an intermediate page.
      if (
        anchor.current?.landing ||
        anchor.current?.atEnd ||
        (anchor.current?.paragraphIndex !== undefined && anchor.current.paragraphIndex >= 0)
      )
        return;
      if (paged && latestLayout.current !== renderedLayout.current) {
        queueCapture();
        return;
      }
      if (paged && article.getAnimations?.().some((animation) => animation.playState === "running"))
        return;
      const captured = captureReadingAnchor(
        el,
        chapter,
        undefined,
        lastCaptured.current ?? undefined,
      );
      if (captured) {
        anchor.current = captured;
        lastCaptured.current = captured;
      }
    };
    const queueCapture = () => {
      if (!pending)
        pending = requestAnimationFrame(() => {
          pending = 0;
          remember();
          warmNeighbor();
        });
    };
    const visibility = visibleParagraphs(el, queueCapture);
    const release = () => {
      window.clearTimeout(landingTimer);
      landingTimer = undefined;
      setJumpFocus(undefined);
      anchor.current = null;
      onPositionChange();
      queueCapture();
    };
    releaseAnchor.current = release;
    const scrolled = () => {
      // Translated pages never navigate by scrolling. A tap, selection or
      // wheel at the boundary is not a change of reading position either.
      if (paged || (el.scrollLeft === scrollLeft && el.scrollTop === scrollTop)) return;
      direction.current =
        (vertical ? scrollLeft - el.scrollLeft : el.scrollTop - scrollTop) > 0 ? 1 : -1;
      scrollLeft = el.scrollLeft;
      scrollTop = el.scrollTop;
      // Range measurement belongs at scroll rest, not on every frame of a fling.
      setJumpFocus(undefined);
      anchor.current = null;
      onPositionChange();
      cancelAnimationFrame(pending);
      pending = 0;
      window.clearTimeout(scrollTimer);
      scrollTimer = window.setTimeout(queueCapture, 90);
    };
    const measure = () => {
      if (!el.clientWidth || !el.clientHeight) return;
      // Measure at the final single-column width before opting into a spread.
      delete el.dataset.spread;
      delete el.dataset.balanced;
      const overflow = paged
        ? article.scrollWidth > article.clientWidth + 2
        : article.scrollHeight > el.clientHeight + 2;
      // The frame already excludes the pinned pane, margins and safe area.
      const spread =
        paged &&
        !vertical &&
        canUseReaderSpread(el.clientWidth, prefs.twoColumnDesktop, vertical, overflow);
      if (spread) el.dataset.spread = "true";
      const { width } = article.getBoundingClientRect();
      const stride = (Number.isFinite(width) && width > 0 ? width : el.clientWidth) + columnGap;
      const total = paged
        ? Math.max(1, Math.ceil((article.scrollWidth + columnGap - 2) / stride))
        : 1;
      if (spread && paged && total === 1) el.dataset.balanced = "true";
      // Count individual leaves so a final unpaired column has no phantom folio number.
      const leaves =
        spread && paged
          ? Math.ceil((article.scrollWidth + columnGap - 2) / (stride / 2))
          : spread
            ? 2
            : total;
      const target = anchor.current;
      let requested: number | undefined;
      if (target?.landing === "chapter-end" || target?.atEnd) {
        // Keep the end request alive through late images and font metrics. Once
        // the geometry has been quiet for a short interval, replace it with a
        // character anchor so later reflows still preserve the landing.
        requested = total - 1;
        if (!paged) {
          if (vertical) el.scrollLeft = -Math.max(0, el.scrollWidth - el.clientWidth);
          else el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
        }
        window.clearTimeout(landingTimer);
        landingTimer = window.setTimeout(() => {
          landingTimer = undefined;
          const current = anchor.current;
          if (!current?.landing && !current?.atEnd) return;
          const captured = captureReadingAnchor(
            el,
            chapter,
            paged && track.current
              ? {
                  track: article,
                  page: latestLayout.current.page,
                  stride: latestLayout.current.stride,
                }
              : undefined,
            lastCaptured.current ?? undefined,
          );
          anchor.current = captured;
          if (captured) lastCaptured.current = captured;
          queueCapture();
        }, 180);
      } else if (target) {
        requested = placeReaderPosition(el, target, paged ? { track: article, stride } : undefined);
      }
      scrollLeft = el.scrollLeft;
      scrollTop = el.scrollTop;
      const old = latestLayout.current;
      const targetPage = requested ?? old.page;
      const page = Number.isFinite(targetPage) ? Math.max(0, Math.min(total - 1, targetPage)) : 0;
      if (
        old.spread !== spread ||
        old.total !== total ||
        old.leaves !== leaves ||
        old.page !== page ||
        old.stride !== stride ||
        old.animateTurn
      )
        applyLayout({ spread, total, page, stride, leaves, animateTurn: false });
      queueCapture();
    };
    const unbind = bindReaderFrame(
      el,
      (target) => {
        if (
          target.chapterKey
            ? target.chapterKey !== chapter.key
            : target.chapterIndex !== chapter.index
        )
          return false;
        anchor.current = target;
        setJumpFocus(jumpParagraph(target));
        measure();
        return true;
      },
      remember,
    );
    let measureFrame = 0;
    const queueMeasure = () => {
      if (measureFrame) return;
      measureFrame = requestAnimationFrame(() => {
        measureFrame = 0;
        measure();
      });
    };
    measure();
    const observer = new ResizeObserver(queueMeasure);
    observer.observe(el);
    article.addEventListener("load", queueMeasure, true);
    article.addEventListener("transitionend", queueCapture);
    article.addEventListener("transitioncancel", queueCapture);
    document.fonts?.addEventListener("loadingdone", queueMeasure);
    window.addEventListener("resize", queueMeasure);
    el.addEventListener("scroll", scrolled);
    el.addEventListener("scrollend", queueCapture);
    return () => {
      unbind();
      visibility.disconnect();
      releaseAnchor.current = null;
      window.clearTimeout(scrollTimer);
      window.clearTimeout(landingTimer);
      cancelAnimationFrame(pending);
      cancelAnimationFrame(measureFrame);
      observer.disconnect();
      article.removeEventListener("load", queueMeasure, true);
      article.removeEventListener("transitionend", queueCapture);
      article.removeEventListener("transitioncancel", queueCapture);
      document.fonts?.removeEventListener("loadingdone", queueMeasure);
      window.removeEventListener("resize", queueMeasure);
      el.removeEventListener("scroll", scrolled);
      el.removeEventListener("scrollend", queueCapture);
    };
  }, [
    applyLayout,
    chapter,
    position,
    paged,
    vertical,
    prefs.twoColumnDesktop,
    prefs.usePublisherStyles,
    prefs.fontKey,
    prefs.pageTurnMode,
    prefs.lineHeight,
    prefs.marginPreset,
    typography,
    onPositionChange,
  ]);

  useImperativeHandle(
    viewport,
    () => ({
      snapshot() {
        const el = frame.current!;
        const current = latestLayout.current;
        const point =
          !anchor.current?.landing &&
          !anchor.current?.atEnd &&
          anchor.current?.paragraphIndex !== undefined &&
          anchor.current.paragraphIndex >= 0
            ? anchor.current
            : captureReadingAnchor(
                el,
                chapter,
                paged && track.current
                  ? {
                      track: track.current,
                      page: current.page,
                      stride: current.stride,
                    }
                  : undefined,
                anchor.current ?? lastCaptured.current ?? undefined,
              );
        return {
          ...point,
          // A restored character may carry a page or offset from an older layout.
          ...(paged
            ? { page: current.page }
            : { scrollOffset: vertical ? el.scrollLeft : el.scrollTop }),
        };
      },
      fraction() {
        if (paged) return latestLayout.current.page / latestLayout.current.total;
        const el = frame.current;
        if (!el) return 0;
        const extent = vertical
          ? el.scrollWidth - el.clientWidth
          : el.scrollHeight - el.clientHeight;
        return extent > 0 ? (vertical ? -el.scrollLeft : el.scrollTop) / extent : 0;
      },
      turn(delta) {
        if (paged) {
          const current = latestLayout.current;
          const next = current.page + delta;
          if (next < 0 || next >= current.total) return false;
          direction.current = delta;
          releaseAnchor.current?.();
          applyLayout({ ...current, page: next, animateTurn: true });
          return true;
        }
        const el = frame.current!;
        if (!el.clientWidth || !el.clientHeight) return false;
        const size = vertical ? el.clientWidth : el.clientHeight;
        if (!Number.isFinite(size) || size <= 0) return false;
        const current = vertical ? -el.scrollLeft : el.scrollTop;
        const limit = (vertical ? el.scrollWidth : el.scrollHeight) - size;
        if (delta === 1 ? current >= limit - 1 : current <= 1) return false;
        direction.current = delta;
        releaseAnchor.current?.();
        if (vertical) el.scrollLeft -= delta * size * 0.9;
        else el.scrollTop += delta * size * 0.9;
        return true;
      },
    }),
    [applyLayout, chapter, paged, vertical],
  );
  return { frame, track, vertical, paged, layout, jumpFocus };
}

type FrameRef = ReturnType<typeof useReaderLayout>["frame"];
type Cluster = ReturnType<typeof clusterAnnotationDots>[number];

// Index the mounted chapter once. IntersectionObserver follows both scrolling
// and translated columns, including the clipping box inside a wide frame.
export function visibleParagraphs(
  frame: HTMLElement,
  queue: () => void,
  counts?: ReadonlyMap<number, number>,
) {
  const visible = new Set<HTMLElement>();
  let disposed = false;
  const observer = new IntersectionObserver(
    (entries) => {
      if (disposed) return;
      for (const entry of entries) {
        const node = entry.target as HTMLElement;
        const source = node.matches("[data-para-index]")
          ? node
          : node.querySelector<HTMLElement>("[data-para-index]");
        if (entry.isIntersecting) {
          visible.add(node);
          source?.setAttribute("data-ps-visible", "true");
        } else {
          visible.delete(node);
          source?.removeAttribute("data-ps-visible");
        }
      }
      queue();
    },
    { root: frame },
  );
  for (const node of frame.querySelectorAll<HTMLElement>(
    counts ? "[data-para-index]" : ".reader-paragraph",
  )) {
    if (!counts || counts.has(Number(node.dataset.paraIndex))) observer.observe(node);
  }
  return {
    visible,
    disconnect() {
      disposed = true;
      observer.disconnect();
      visible.clear();
    },
  };
}

export function useMarginBubbles(
  frame: FrameRef,
  bubbles: readonly CoReadingBubbleItem[],
  layout: ReturnType<typeof useReaderLayout>["layout"],
  vertical: boolean,
  paged = false,
) {
  const [clusters, setClusters] = useState<Cluster[]>([]);
  const refresh = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    const el = frame.current!;
    const counts = new Map<number, number>();
    for (const b of bubbles) {
      if (b.visibility === "public" && b.paragraphIndex >= 0)
        counts.set(b.paragraphIndex, (counts.get(b.paragraphIndex) ?? 0) + 1);
    }
    if (!counts.size) {
      setClusters([]);
      return;
    }
    let raf = 0;
    const queue = () => {
      if (!raf) raf = requestAnimationFrame(place);
    };
    refresh.current = queue;
    const anchors = visibleParagraphs(el, queue, counts);
    function place() {
      raf = 0;
      const box = el.getBoundingClientRect();
      const measure = el.firstElementChild!.getBoundingClientRect();
      const clip = paged
        ? {
            top: Math.max(box.top, measure.top),
            bottom: Math.min(box.bottom, measure.bottom),
            left: Math.max(box.left, measure.left),
            right: Math.min(box.right, measure.right),
          }
        : box;
      const dots = [];
      for (const element of anchors.visible) {
        const paragraphIndex = Number(element.dataset.paraIndex);
        const count = counts.get(paragraphIndex)!;
        const rect = Array.from(element.getClientRects()).find(
          (r) =>
            r.bottom > clip.top &&
            r.top < clip.bottom &&
            r.right > clip.left + 1 &&
            r.left < clip.right - 1,
        );
        if (!rect) continue;
        const left = el.dataset.spread === "true" && rect.left < box.left + box.width / 2;
        const x = vertical
          ? Math.min(box.right - 22, Math.max(box.left + 22, rect.right - 14))
          : left
            ? measure.left - 22
            : measure.right + 22;
        const y = vertical
          ? box.bottom + 22
          : Math.max(box.top + 22, Math.min(box.bottom - 22, rect.top + 16));
        dots.push({ x, y, paragraphIndex, column: left ? 0 : 1, count });
      }
      // Nodes re-enter the set in reverse order when scrolling backwards.
      dots.sort((a, b) => a.paragraphIndex - b.paragraphIndex);
      const next = clusterAnnotationDots(dots);
      setClusters((current) => (!current.length && !next.length ? current : next));
    }
    const observer = new ResizeObserver(queue);
    observer.observe(el);
    el.addEventListener("scroll", queue, { passive: true });
    el.addEventListener("load", queue, true);
    el.addEventListener("transitionend", queue);
    document.fonts?.addEventListener("loadingdone", queue);
    return () => {
      refresh.current = null;
      anchors.disconnect();
      observer.disconnect();
      cancelAnimationFrame(raf);
      el.removeEventListener("scroll", queue);
      el.removeEventListener("load", queue, true);
      el.removeEventListener("transitionend", queue);
      document.fonts?.removeEventListener("loadingdone", queue);
    };
  }, [frame, bubbles, vertical, paged]);
  // A fragment spanning several pages may remain intersecting after a turn.
  useLayoutEffect(() => refresh.current?.(), [layout]);
  return clusters;
}
