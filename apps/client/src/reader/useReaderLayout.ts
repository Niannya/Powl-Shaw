import {
  useCallback,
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
type LayoutOptions = {
  prefs: ReaderTypographyPrefs;
  position: ReaderPosition;
  chapter: ReaderChapter;
  viewport: Ref<ReaderViewport>;
  typography: string;
};

export function useReaderLayout({ prefs, position, chapter, viewport, typography }: LayoutOptions) {
  const frame = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLElement>(null);
  const vertical = prefs.writingDirection === "vertical-rl";
  const paged = !vertical && prefs.pageTurnMode !== "scroll";
  const [layout, setLayout] = useState({
    spread: false,
    page: 0,
    total: 1,
    stride: 1,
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
  const releaseAnchor = useRef<(() => void) | null>(null);
  const [jumpFocus, setJumpFocus] = useState<number>();

  useLayoutEffect(() => {
    anchor.current = position;
    setJumpFocus(position.landing ? undefined : position.paragraphIndex);
  }, [position]);

  useLayoutEffect(() => {
    const el = frame.current!,
      article = track.current!;
    let pending = 0;
    let scrollTimer: number | undefined;
    let scrollLeft = el.scrollLeft,
      scrollTop = el.scrollTop;
    const remember = () => {
      // Keep the same character through resize bursts and late font loads. Never
      // replace an explicit jump with the first line of an intermediate page.
      if (anchor.current?.landing || anchor.current?.paragraphIndex !== undefined) return;
      if (paged && latestLayout.current !== renderedLayout.current) {
        queueCapture();
        return;
      }
      if (paged && article.getAnimations?.().some((animation) => animation.playState === "running"))
        return;
      const captured = captureReadingAnchor(el, chapter);
      if (captured) anchor.current = captured;
    };
    const queueCapture = () => {
      if (!pending)
        pending = requestAnimationFrame(() => {
          pending = 0;
          remember();
        });
    };
    const release = () => {
      setJumpFocus(undefined);
      anchor.current = null;
      queueCapture();
    };
    releaseAnchor.current = release;
    const scrolled = () => {
      // Translated pages never navigate by scrolling. A tap, selection or
      // wheel at the boundary is not a change of reading position either.
      if (paged || (el.scrollLeft === scrollLeft && el.scrollTop === scrollTop)) return;
      scrollLeft = el.scrollLeft;
      scrollTop = el.scrollTop;
      // Range measurement belongs at scroll rest, not on every frame of a fling.
      setJumpFocus(undefined);
      anchor.current = null;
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
      if (target?.landing === "chapter-end") {
        // Consume the request only after measurement. The next capture records
        // the visible character so subsequent reflows can follow it.
        anchor.current = null;
        requested = total - 1;
        if (!paged) {
          if (vertical) el.scrollLeft = -Math.max(0, el.scrollWidth - el.clientWidth);
          else el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
        }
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
        setJumpFocus(target.landing ? undefined : target.paragraphIndex);
        measure();
        return true;
      },
      remember,
    );
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    article.addEventListener("load", measure, true);
    article.addEventListener("transitionend", queueCapture);
    article.addEventListener("transitioncancel", queueCapture);
    document.fonts?.addEventListener("loadingdone", measure);
    window.addEventListener("resize", measure);
    el.addEventListener("scroll", scrolled);
    el.addEventListener("scrollend", queueCapture);
    return () => {
      unbind();
      releaseAnchor.current = null;
      window.clearTimeout(scrollTimer);
      cancelAnimationFrame(pending);
      observer.disconnect();
      article.removeEventListener("load", measure, true);
      article.removeEventListener("transitionend", queueCapture);
      article.removeEventListener("transitioncancel", queueCapture);
      document.fonts?.removeEventListener("loadingdone", measure);
      window.removeEventListener("resize", measure);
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
  ]);

  useImperativeHandle(
    viewport,
    () => ({
      snapshot() {
        const el = frame.current!;
        const current = latestLayout.current;
        const point =
          !anchor.current?.landing && anchor.current?.paragraphIndex !== undefined
            ? anchor.current
            : paged && current !== renderedLayout.current
              ? null
              : captureReadingAnchor(el, chapter);
        return {
          ...point,
          // A restored character may carry a page or offset from an older layout.
          ...(paged
            ? { page: current.page }
            : { scrollOffset: vertical ? el.scrollLeft : el.scrollTop }),
        };
      },
      turn(delta) {
        if (paged) {
          const current = latestLayout.current;
          const next = current.page + delta;
          if (next < 0 || next >= current.total) return false;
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

export function useMarginBubbles(
  frame: FrameRef,
  bubbles: readonly CoReadingBubbleItem[],
  layout: ReturnType<typeof useReaderLayout>["layout"],
  vertical: boolean,
  paged = false,
) {
  const [clusters, setClusters] = useState<Cluster[]>([]);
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
    const anchors = Array.from(counts, ([paragraphIndex, count]) => ({
      paragraphIndex,
      count,
      element: el.querySelector<HTMLElement>(`[data-para-index="${paragraphIndex}"]`),
    }));
    function place() {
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
      for (const { paragraphIndex, count, element } of anchors) {
        if (!element) continue;
        const rect = Array.from(element.getClientRects()).find(
          (r) =>
            r.bottom > clip.top &&
            r.top < clip.bottom &&
            r.right > clip.left + 1 &&
            r.left < clip.right - 1,
        );
        if (!rect) continue;
        const left = layout.spread && rect.left < box.left + box.width / 2;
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
      setClusters(clusterAnnotationDots(dots));
    }
    let raf = 0;
    const queue = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(place);
    };
    place();
    const observer = new ResizeObserver(queue);
    observer.observe(el);
    el.addEventListener("scroll", queue);
    el.addEventListener("load", queue, true);
    el.addEventListener("transitionend", queue);
    document.fonts?.addEventListener("loadingdone", queue);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(raf);
      el.removeEventListener("scroll", queue);
      el.removeEventListener("load", queue, true);
      el.removeEventListener("transitionend", queue);
      document.fonts?.removeEventListener("loadingdone", queue);
    };
  }, [frame, bubbles, layout, vertical, paged]);
  return clusters;
}
