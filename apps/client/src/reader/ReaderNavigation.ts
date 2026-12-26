import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type PointerEvent as ReactPointerEvent,
  type MouseEvent,
  type WheelEvent,
} from "react";
import { readingPoint, readingPercent } from "./reading-progress";
import type { ReaderChapter } from "@/ports/types";
import type { UnifiedReaderViewProps } from "./UnifiedReaderView";
import { observeReadingVisibility } from "./readingClock";
import type { ReaderPosition } from "./readerAnchor";

export type { ReaderPosition } from "./readerAnchor";

export interface ReaderViewport {
  snapshot: () => Omit<ReaderPosition, "chapterIndex">;
  fraction: () => number;
  turn: (delta: -1 | 1) => boolean;
}

interface ReaderScope {
  ownerDialog?: { current: HTMLDialogElement | null };
  active?: boolean;
}

export function useReadingProgress(
  reader: UnifiedReaderViewProps,
  ordinal: number,
  {
    ownerDialog,
    active = true,
    viewport,
  }: ReaderScope & { viewport?: { current: ReaderViewport | null } } = {},
) {
  const start = useRef<number | null>(document.hidden || !active ? null : performance.now());
  const accrued = useRef(0);
  const pending = useRef<number | undefined>(undefined);
  const cancel = useCallback(() => {
    window.clearTimeout(pending.current);
    pending.current = undefined;
  }, []);
  const commit = (
    next: number,
    completed?: ReaderChapter,
    target?: ReaderPosition,
    ready?: ReaderChapter,
  ) => {
    if (!active || (ownerDialog && !ownerDialog.current?.open)) return;
    cancel();
    const chapter = ready ?? reader.chapters[next];
    if (!chapter) return;
    const now = performance.now();
    if (start.current !== null) {
      accrued.current += Math.max(0, now - start.current);
      start.current = now;
    }
    const seconds = Math.floor(accrued.current / 1000);
    if (seconds >= 10) accrued.current -= seconds * 1000;
    const live = next === ordinal && !target ? viewport?.current : null;
    const position = target ?? live?.snapshot();
    const fraction =
      live?.fraction() ??
      (target?.landing === "chapter-end" || target?.atEnd || !viewport?.current ? 1 : 0);
    const finished =
      !!completed &&
      completed.index === chapter.index &&
      next === reader.chapters.length - 1 &&
      reader.book.completedChapterKeys.length >= reader.chapters.length - 1;
    reader.onSaveProgress({
      chapterIndex: chapter.index,
      chapterKey: chapter.key,
      chapterTitle: chapter.title,
      ...readingPoint(chapter, position),
      progressPercent: readingPercent(
        next,
        reader.chapters.length,
        fraction,
        finished || reader.book.isFinished,
      ),
      ...(completed ? { completedChapterKey: completed.key } : {}),
      ...(seconds >= 10 ? { elapsedSeconds: seconds } : {}),
    });
  };
  const latest = useRef(() => commit(ordinal));
  useLayoutEffect(() => {
    latest.current = () => commit(ordinal);
  });
  // A long chapter can take much longer than the interval below. Save after
  // actual movement settles, with one write for a burst of turns or a fling.
  const checkpoint = useCallback(() => {
    cancel();
    pending.current = window.setTimeout(() => latest.current(), 1200);
  }, [cancel]);
  useLayoutEffect(() => cancel, [active, cancel]);
  useEffect(() => {
    const owner = ownerDialog?.current;
    function sync(visible: boolean) {
      if (!active || !visible || (ownerDialog && !owner?.open)) {
        if (start.current !== null) {
          accrued.current += Math.max(0, performance.now() - start.current);
          start.current = null;
          if (active) latest.current();
        }
      } else start.current ??= performance.now();
    }
    const onToggle = () => sync(!document.hidden);
    onToggle();
    if (!active) return;
    owner?.addEventListener("toggle", onToggle);
    const unsubscribe = observeReadingVisibility(sync);
    const timer = window.setInterval(() => {
      if (start.current !== null && !document.hidden) latest.current();
    }, 300000);
    return () => {
      clearInterval(timer);
      owner?.removeEventListener("toggle", onToggle);
      unsubscribe();
    };
  }, [active, ownerDialog]);
  return { commit, checkpoint };
}

interface InputOptions extends ReaderScope {
  rtl: boolean;
  blocked: boolean;
  swipe: boolean;
  volume: boolean;
  oneHand: boolean;
  turn: (delta: -1 | 1) => void;
  back: () => void;
  toggle: () => void;
  search: () => void;
  bookmark: () => void;
  dismissSelection: () => boolean;
}

const interactive =
  'button, a, input, select, textarea, [role=button], [data-reader-interactive], [contenteditable]:not([contenteditable="false"])';
const modal = 'dialog[open], [aria-modal="true"]';
const turnKeys = new Set(["ArrowLeft", "ArrowRight", "PageUp", "PageDown", " "]);
const readerBoundary =
  ".reader-frame, .reader-stage, .ps-work-frame, .ps-work-canvas, .ps-reader-root";

function ownsScroll(target: Element | null) {
  if (
    target?.closest(
      ".reader-pinned-pane, .reader-pane-scroll, .inline-note-host, .inline-note-popover",
    )
  )
    return true;
  // A nested scroller keeps its keys even at the beginning or end of its range.
  for (let el = target; el && el !== document.body; el = el.parentElement) {
    if (el.matches(readerBoundary)) break;
    const { overflowX, overflowY } = getComputedStyle(el);
    if (
      ((overflowY === "auto" || overflowY === "scroll") && el.scrollHeight > el.clientHeight) ||
      ((overflowX === "auto" || overflowX === "scroll") && el.scrollWidth > el.clientWidth)
    )
      return true;
  }
  return false;
}

function turnBlocked(target: Element | null) {
  return (
    window.getSelection()?.isCollapsed === false ||
    !!target?.closest(interactive) ||
    ownsScroll(target)
  );
}

export function readerKeyBlocked(event: KeyboardEvent, ownerDialog: ReaderScope["ownerDialog"]) {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    (typeof HTMLElement.prototype.showPopover === "function" &&
      document.querySelector(".inline-note-popover:popover-open"))
  )
    return true;
  const target = event.target instanceof Element ? event.target : null;
  if (
    turnKeys.has(event.key) &&
    (event.altKey ||
      turnBlocked(target) ||
      (target !== document.activeElement && ownsScroll(document.activeElement)))
  )
    return true;
  if (!ownerDialog) return !!(target?.closest(modal) || document.querySelector(modal));
  const owner = ownerDialog.current;
  if (!owner?.open || document.activeElement?.closest(modal) !== owner) return true;
  if (target && target.closest(modal) !== owner) return true;
  // A native modal beneath the reader (e.g. the Salon drawer) cannot take focus.
  // A modal above it moves focus out of the owner, even when rendered in a portal.
  return Array.from(document.querySelectorAll(modal)).some(
    (layer) => !layer.contains(owner) && (owner.contains(layer) || !layer.matches("dialog:modal")),
  );
}

export function useReaderInputs(options: InputOptions) {
  const {
    ownerDialog,
    active = true,
    rtl,
    swipe,
    blocked,
    volume,
    oneHand,
    turn,
    back,
    toggle,
    search,
    bookmark,
    dismissSelection,
  } = options;
  const pointer = useRef<{
    x: number;
    y: number;
    id: number;
    time: number;
    locked: boolean;
  } | null>(null);
  const suppressClick = useRef(0);
  useEffect(() => {
    if (!active) return;
    const keyDown = (e: KeyboardEvent) => {
      if (readerKeyBlocked(e, ownerDialog)) return;
      if (e.key === "Escape") {
        back();
        return;
      }
      if (
        blocked ||
        document.activeElement?.closest(interactive) ||
        (e.target instanceof Element && e.target.closest(interactive))
      )
        return;
      if (e.ctrlKey || e.metaKey) {
        if (e.key.toLowerCase() === "f") {
          e.preventDefault();
          search();
        }
        if (e.key.toLowerCase() === "d") {
          e.preventDefault();
          bookmark();
        }
        return;
      }
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        e.preventDefault();
        turn((e.key === "ArrowLeft") === rtl ? 1 : -1);
      } else if (e.key === "PageDown" || e.key === "PageUp" || e.key === " ") {
        e.preventDefault();
        turn(e.key === "PageUp" || (e.key === " " && e.shiftKey) ? -1 : 1);
      }
    };
    const volumeKey = (event: Event) => {
      if (blocked || turnBlocked(document.activeElement)) return;
      const detail = (event as CustomEvent).detail;
      const key = detail?.direction ?? detail?.key ?? detail;
      if (key === "up" || key === "volumeUp" || key === "previous" || key === -1) turn(-1);
      if (key === "down" || key === "volumeDown" || key === "next" || key === 1) turn(1);
    };
    window.addEventListener("keydown", keyDown);
    if (volume) window.addEventListener("ps-native-volume-key", volumeKey);
    return () => {
      window.removeEventListener("keydown", keyDown);
      if (volume) window.removeEventListener("ps-native-volume-key", volumeKey);
    };
  }, [active, back, blocked, bookmark, ownerDialog, rtl, search, turn, volume]);
  function end(e: ReactPointerEvent<HTMLDivElement>, cancel: boolean) {
    const drag = pointer.current;
    if (!drag || e.pointerId !== drag.id) return;
    pointer.current = null;
    e.currentTarget.style.removeProperty("--reader-drag");
    e.currentTarget.removeAttribute("data-dragging");
    if (
      !active ||
      !drag.locked ||
      cancel ||
      blocked ||
      e.altKey ||
      window.getSelection()?.isCollapsed === false
    )
      return;
    suppressClick.current = performance.now() + 150;
    const dx = e.clientX - drag.x,
      velocity = Math.abs(dx) / Math.max(16, performance.now() - drag.time);
    if (
      Math.abs(dx) > Math.min(84, window.innerWidth * 0.2) ||
      (Math.abs(dx) > 22 && velocity > 0.36)
    )
      turn(dx > 0 === rtl ? 1 : -1);
  }
  return {
    onWheelCapture(e: WheelEvent<HTMLDivElement>) {
      // Keep the frame's wheel-to-page handler out of nested scroll gestures.
      // Leave the browser's native scrolling and zooming intact.
      if (e.altKey || turnBlocked(e.target instanceof Element ? e.target : null))
        e.stopPropagation();
    },
    onPointerDown(e: ReactPointerEvent<HTMLDivElement>) {
      if (
        !active ||
        !swipe ||
        blocked ||
        e.button !== 0 ||
        !e.isPrimary ||
        e.pointerType === "mouse" ||
        e.altKey ||
        turnBlocked(e.target instanceof Element ? e.target : null)
      )
        return;
      pointer.current = {
        x: e.clientX,
        y: e.clientY,
        id: e.pointerId,
        time: performance.now(),
        locked: false,
      };
    },
    onPointerMove(e: ReactPointerEvent<HTMLDivElement>) {
      const drag = pointer.current;
      if (!active || !drag || e.pointerId !== drag.id) return;
      const dx = e.clientX - drag.x,
        dy = e.clientY - drag.y;
      if (!drag.locked) {
        if (
          (Math.abs(dy) > 14 && Math.abs(dy) > Math.abs(dx)) ||
          window.getSelection()?.toString()
        ) {
          pointer.current = null;
          return;
        }
        if (Math.abs(dx) < 12 || Math.abs(dx) < Math.abs(dy) * 1.2) return;
        drag.locked = true;
        e.currentTarget.setPointerCapture(e.pointerId);
        e.currentTarget.dataset.dragging = "true";
      }
      e.currentTarget.style.setProperty("--reader-drag", `${dx}px`);
    },
    onPointerCancel: (e: ReactPointerEvent<HTMLDivElement>) => end(e, true),
    onPointerUp: (e: ReactPointerEvent<HTMLDivElement>) => end(e, false),
    onClick(e: MouseEvent<HTMLDivElement>) {
      if (!active || e.altKey) return;
      if (performance.now() < suppressClick.current || (e.target as Element).closest(interactive))
        return;
      if (dismissSelection() || blocked || turnBlocked(e.target as Element)) return;
      const ratio = e.clientX / Math.max(1, window.innerWidth);
      if (ratio < 0.28 || ratio > 0.72) turn(oneHand || ratio < 0.28 === rtl ? 1 : -1);
      else toggle();
    },
  };
}
