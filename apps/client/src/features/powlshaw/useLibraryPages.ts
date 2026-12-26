import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import type { LibraryWorkContent, ReaderTypographyPrefs } from "@/ports/types";
import { savePlace } from "./libraryHistory";

function clamp(value: number) {
  return Math.min(1, Math.max(0, value));
}

export function useLibraryPages(
  work: LibraryWorkContent | null,
  initialRatio: number,
  prefs: ReaderTypographyPrefs,
  font: string,
  onPositioned?: () => void,
) {
  const frame = useRef<HTMLDivElement>(null);
  const article = useRef<HTMLElement>(null);
  const position = useRef(initialRatio);
  // Reflow rounds the visible page without changing the saved reading position.
  const pageRatio = useRef<number | null>(null);
  const getRatio = useCallback(() => pageRatio.current ?? position.current, []);
  const pendingPosition = useRef(false);
  const positioned = useEffectEvent(() => onPositioned?.());
  const restoredOffset = useRef<number | null>(null);
  const [ratio, setRatio] = useState(initialRatio);
  const [pages, setPages] = useState(1);
  const vertical = prefs.writingDirection === "vertical-rl";
  const paged = !vertical && prefs.pageTurnMode !== "scroll";
  const layout = { vertical, paged };
  const timer = useRef<number | undefined>(undefined);
  const gap = 36;

  useLayoutEffect(() => {
    if (!work) return;
    position.current = initialRatio;
    pageRatio.current = null;
    pendingPosition.current = true;
    setRatio(initialRatio);
    function flush() {
      window.clearTimeout(timer.current);
      if (work) savePlace(work, position.current);
    }
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", flush);
      flush();
    };
  }, [work, initialRatio]);

  useLayoutEffect(() => {
    const viewport = frame.current,
      content = article.current;
    if (!viewport || !content || !work) return;
    let disposed = false;
    function measure() {
      if (disposed) return;
      if (!viewport || !content || !viewport.clientWidth || !viewport.clientHeight) return;
      viewport.style.setProperty("--leaf-height", viewport.clientHeight + "px");
      const count = paged
        ? Math.max(1, Math.ceil((content.scrollWidth + gap - 2) / (content.clientWidth + gap)))
        : 1;
      setPages(count);
      pageRatio.current = null;
      if (paged) {
        restoredOffset.current = null;
        const page = Math.round(position.current * (count - 1));
        content.style.setProperty("--leaf-offset", -page * (content.clientWidth + gap) + "px");
        pageRatio.current = count > 1 ? page / (count - 1) : 0;
        setRatio(pageRatio.current);
      } else if (vertical) {
        viewport.scrollLeft = -Math.round(
          position.current * (viewport.scrollWidth - viewport.clientWidth),
        );
        restoredOffset.current = -viewport.scrollLeft;
      } else {
        viewport.scrollTop = Math.round(
          position.current * (viewport.scrollHeight - viewport.clientHeight),
        );
        restoredOffset.current = viewport.scrollTop;
      }
      // A zero-sized frame can defer the first placement until ResizeObserver runs.
      if (pendingPosition.current) {
        pendingPosition.current = false;
        positioned();
      }
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    observer.observe(content);
    // The closing links share labels with HUD controls. Keep them out of the
    // tab order until their column is visible.
    const end = content.querySelector<HTMLElement>(".ps-work-finis");
    const endObserver =
      paged && end
        ? new IntersectionObserver(
            ([entry]) => {
              if (entry) end.inert = !entry.isIntersecting;
            },
            { root: viewport },
          )
        : null;
    if (end) endObserver?.observe(end);
    content.addEventListener("load", measure, true);
    content.addEventListener("toggle", measure, true);
    document.fonts?.addEventListener("loadingdone", measure);
    window.addEventListener("resize", measure);
    return () => {
      disposed = true;
      observer.disconnect();
      endObserver?.disconnect();
      if (end) end.inert = false;
      content.removeEventListener("load", measure, true);
      content.removeEventListener("toggle", measure, true);
      document.fonts?.removeEventListener("loadingdone", measure);
      window.removeEventListener("resize", measure);
    };
  }, [
    work,
    initialRatio,
    vertical,
    paged,
    prefs.twoColumnDesktop,
    prefs.lineHeight,
    prefs.marginPreset,
    prefs.fontSizePx,
    prefs.usePublisherStyles,
    font,
  ]);

  function record(fraction: number) {
    position.current = clamp(fraction);
    pageRatio.current = paged ? position.current : null;
    setRatio(position.current);
    window.clearTimeout(timer.current);
    if (work) timer.current = window.setTimeout(() => savePlace(work, position.current), 300);
  }
  function onScroll() {
    const el = frame.current;
    if (!el || paged) return;
    const max = vertical ? el.scrollWidth - el.clientWidth : el.scrollHeight - el.clientHeight;
    const offset = vertical ? -el.scrollLeft : el.scrollTop;
    // A queued restore event may arrive after an image changes the range.
    // Keep the saved fraction until the viewport actually moves.
    if (restoredOffset.current === offset) return;
    restoredOffset.current = null;
    if (max > 0) record(offset / max);
  }
  function seek(value: number) {
    const el = frame.current,
      content = article.current;
    if (!el || !content || !el.clientWidth || !el.clientHeight) return false;
    const fraction = clamp(value);
    if (paged) {
      const page = Math.round(fraction * (pages - 1));
      content.style.setProperty("--leaf-offset", -page * (content.clientWidth + gap) + "px");
      record(pages === 1 ? 0 : page / (pages - 1));
    } else {
      if (vertical) el.scrollLeft = -fraction * (el.scrollWidth - el.clientWidth);
      else el.scrollTop = fraction * (el.scrollHeight - el.clientHeight);
      onScroll();
    }
    return true;
  }
  function step(delta: -1 | 1) {
    const el = frame.current;
    if (!el) return false;
    if (paged) {
      const next = Math.round(position.current * (pages - 1)) + delta;
      if (next < 0 || next >= pages) return false;
      seek(next / (pages - 1));
    } else {
      const size = vertical ? el.clientWidth : el.clientHeight;
      const end = (vertical ? el.scrollWidth : el.scrollHeight) - size;
      const current = vertical ? -el.scrollLeft : el.scrollTop;
      if (end <= 0 || (delta > 0 ? current >= end - 1 : current <= 1)) return false;
      seek((current + delta * size * 0.9) / end);
    }
    return true;
  }
  const wheel = useRef({ lastEvent: -Infinity, lastStep: -Infinity, crossed: false });
  function onWheel(e: React.WheelEvent, turn: (delta: -1 | 1) => boolean) {
    if (!paged) return;
    // Even sub-threshold momentum during a chapter load keeps the gesture alive.
    const gesture = wheel.current;
    const pause = 260;
    if (e.timeStamp - gesture.lastEvent >= pause) gesture.crossed = false;
    gesture.lastEvent = e.timeStamp;
    if (
      gesture.crossed ||
      e.defaultPrevented ||
      e.ctrlKey ||
      e.metaKey ||
      (window.visualViewport?.scale ?? 1) > 1 ||
      (e.target instanceof Element && e.target.closest("pre,code,table"))
    )
      return;
    const motion = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    if (Math.abs(motion) < 4 || e.timeStamp - gesture.lastStep < pause) return;
    gesture.lastStep = e.timeStamp;
    gesture.crossed = turn(motion > 0 ? 1 : -1);
  }
  return { frame, article, ratio, getRatio, pages, layout, seek, step, onScroll, onWheel, gap };
}

type Passage =
  { text: string; dock: "bottom" } | { text: string; dock: "float"; x: number; y: number };

export function usePassage(frame: React.RefObject<HTMLElement | null>, blocked: boolean) {
  const [passage, setPassage] = useState<Passage | null>(null);
  useEffect(() => {
    if (blocked) return;
    const coarse = typeof window !== "undefined" ? window.matchMedia?.("(pointer: coarse)") : null;
    const update = () => {
      const selection = window.getSelection();
      const text = selection?.toString().trim();
      const el = frame.current;
      if (
        !text ||
        !selection?.rangeCount ||
        !el ||
        !el.contains(selection.anchorNode) ||
        !el.contains(selection.focusNode)
      ) {
        setPassage(null);
        return;
      }
      const range = selection.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      const top = el.getBoundingClientRect().top;
      if (rect.bottom < top || rect.top > window.innerHeight) {
        setPassage(null);
        return;
      }
      if (coarse?.matches) {
        setPassage({ text, dock: "bottom" });
        return;
      }
      const y =
        rect.top > top + 60 ? rect.top - 56 : Math.min(window.innerHeight - 72, rect.bottom + 8);
      setPassage({ text, dock: "float", x: rect.left + rect.width / 2, y });
    };
    const el = frame.current;
    document.addEventListener("selectionchange", update);
    coarse?.addEventListener?.("change", update);
    el?.addEventListener("scroll", update);
    window.addEventListener("resize", update);
    return () => {
      document.removeEventListener("selectionchange", update);
      coarse?.removeEventListener?.("change", update);
      el?.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [frame, blocked]);
  function dismiss() {
    if (!passage) return false;
    window.getSelection()?.removeAllRanges();
    setPassage(null);
    return true;
  }
  return { passage, dismiss };
}

export const excludedExcerptContent = [
  "button",
  "rt",
  "footer",
  ".ps-work-finis",
  "[hidden]",
  '[aria-hidden="true"]',
  '.ps-heimu:not([data-revealed="true"])',
  '[role="button"]:not(.ps-heimu[data-revealed="true"])',
].join(",");

// A text node may span several columns or pages. Test line fragments, then subdivide
// only ranges crossing a viewport edge. This also works with vertical writing.
export function visibleExcerpt(frame: HTMLElement | null) {
  const root = frame?.querySelector(".ps-editorial-html");
  if (!frame || !root) return "";
  const bounds = frame.getBoundingClientRect();
  const viewport = window.visualViewport;
  const left = Math.max(bounds.left, viewport?.offsetLeft ?? 0);
  const top = Math.max(bounds.top, viewport?.offsetTop ?? 0);
  const right = Math.min(
    bounds.right,
    viewport ? viewport.offsetLeft + viewport.width : window.innerWidth,
  );
  const bottom = Math.min(
    bounds.bottom,
    viewport ? viewport.offsetTop + viewport.height : window.innerHeight,
  );
  if (right <= left || bottom <= top) return "";

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  const limit = 180;
  const quote: string[] = [];
  function append(node: Text, start: number, end: number) {
    if (quote.length >= limit || end <= start) return;
    range.setStart(node, start);
    range.setEnd(node, end);
    const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0);
    if (!rects.some((r) => r.bottom > top && r.top < bottom && r.right > left && r.left < right))
      return;
    const inside = rects.every(
      (r) => r.top >= top && r.bottom <= bottom && r.left >= left && r.right <= right,
    );
    if (!inside && end - start > 1) {
      let mid = (start + end) >>> 1;
      // Do not split a UTF-16 surrogate pair.
      if (/[\uDC00-\uDFFF]/.test(node.data[mid]!)) mid++;
      if (mid < end) {
        append(node, start, mid);
        append(node, mid, end);
        return;
      }
    }
    for (const char of node.data.slice(start, end)) {
      if (quote.length === limit) break;
      quote.push(char);
    }
  }

  while (quote.length < limit && walker.nextNode()) {
    const node = walker.currentNode as Text;
    const parent = node.parentElement;
    if (!parent || !node.data.trim() || parent.closest(excludedExcerptContent)) continue;
    if (getComputedStyle(parent).visibility !== "visible") continue;
    const before = quote.length;
    append(node, 0, node.length);
    if (before && quote.length > before && !node.previousSibling) quote.splice(before, 0, "\n");
  }
  return quote.slice(0, limit).join("").trim();
}
