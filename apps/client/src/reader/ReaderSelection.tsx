import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";
import { mergeHighlightSlices, solveSelectionDockPosition } from "@powlshaw/reader-core";
import type { ReaderChapter, ReaderHighlightMark, ReaderParagraph } from "@/ports/types";
import { getClientPort, isTauriRuntime } from "@/ports/client-port";
import { segmentInlineFootnotes, verifiedFootnotes } from "./InlineNote";
import type { ExcerptSourceAccess } from "./ExcerptAndLightbox";
import type { UnifiedReaderViewProps } from "./UnifiedReaderView";
import { SelectionDock, type SelectionDockPosition } from "./SelectionDock";
import {
  BUBBLE_BODY_MAX_LENGTH,
  NoteQuickEditor,
  PERSONAL_NOTE_MAX_LENGTH,
} from "./NoteQuickEditor";

// Android exposes one switch for the whole WebView. Only its current owner
// may restore ActionMode, even if a previous reader unmounts after a handoff.
let selectionMenuOwner: HTMLElement | null = null;

export function useReaderSelectionMenu(
  root: RefObject<HTMLElement | null>,
  report: UnifiedReaderViewProps["onSelectionMenuSuppressed"],
  overlayOpen: boolean,
) {
  useLayoutEffect(() => {
    const reader = root.current;
    if (!reader || !report || overlayOpen) return;
    let foreground = !document.hidden && document.hasFocus();
    let disposed = false;
    const release = () => {
      if (selectionMenuOwner !== reader) return;
      selectionMenuOwner = null;
      report(false);
    };
    const sync = () => {
      if (disposed) return;
      const focused = document.activeElement;
      const editableFocused = !!focused?.closest(
        'input, textarea, select, [role="textbox"], [contenteditable]:not([contenteditable="false"])',
      );
      const library = document.querySelector('dialog[data-ps-library-reader="true"][open]');
      const modal = 'dialog[open], [aria-modal="true"]';
      const focusedModal = focused?.closest(modal);
      // A Salon dialog can remain underneath the modal library reader.
      const ownsReader = reader.matches("dialog")
        ? library === reader && (!focusedModal || focusedModal === reader)
        : !library && !document.querySelector(modal);
      const suppressSelectionMenu = foreground && ownsReader && !editableFocused;
      if (!suppressSelectionMenu) release();
      else if (selectionMenuOwner !== reader) {
        selectionMenuOwner = reader;
        report(true);
      }
    };
    const suspend = () => {
      foreground = false;
      release();
    };
    const resume = () => {
      foreground = !document.hidden && document.hasFocus();
      sync();
    };
    const afterFocusOut = () => queueMicrotask(sync);
    sync();
    document.addEventListener("focusin", sync, true);
    document.addEventListener("focusout", afterFocusOut, true);
    document.addEventListener("visibilitychange", resume);
    document.addEventListener("toggle", sync, true);
    document.addEventListener("close", sync, true);
    window.addEventListener("blur", suspend);
    window.addEventListener("pagehide", suspend);
    window.addEventListener("focus", resume);
    window.addEventListener("pageshow", resume);
    return () => {
      disposed = true;
      document.removeEventListener("focusin", sync, true);
      document.removeEventListener("focusout", afterFocusOut, true);
      document.removeEventListener("visibilitychange", resume);
      document.removeEventListener("toggle", sync, true);
      document.removeEventListener("close", sync, true);
      window.removeEventListener("blur", suspend);
      window.removeEventListener("pagehide", suspend);
      window.removeEventListener("focus", resume);
      window.removeEventListener("pageshow", resume);
      release();
    };
  }, [root, report, overlayOpen]);
}

export interface PendingSelectionState {
  readonly paragraphIndex: number;
  readonly startUtf16: number;
  readonly endUtf16: number;
  readonly exact: string;
  readonly prefix: string;
  readonly suffix: string;
  readonly dockAnchor: DOMRect | { range: Range; backward: boolean };
  readonly activeMark: ReaderHighlightMark | null;
  readonly overlappingMarks: readonly ReaderHighlightMark[];
}
export type NoteTarget = Parameters<UnifiedReaderViewProps["onUpsertMark"]>[0];

export function editableMark(mark: ReaderHighlightMark): NoteTarget {
  const draft: NoteTarget & { createdAt?: string; updatedAt?: string } = { ...mark };
  delete draft.createdAt;
  delete draft.updatedAt;
  return draft;
}

type QuoteRange = Pick<PendingSelectionState, "startUtf16" | "endUtf16" | "exact">;

function validMarkRange(mark: QuoteRange, text: string) {
  const { startUtf16: start, endUtf16: end, exact } = mark;
  return (
    Number.isInteger(start) &&
    Number.isInteger(end) &&
    start >= 0 &&
    end > start &&
    end <= text.length &&
    text.slice(start, end) === exact &&
    !/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/.test(exact)
  );
}

export function markMatchesParagraph(
  mark: ReaderHighlightMark,
  chapter: ReaderChapter,
  para: ReaderParagraph,
) {
  return (
    mark.anchorState === "attached" &&
    (mark.chapterKey ? mark.chapterKey === chapter.key : mark.chapterIndex === chapter.index) &&
    mark.paragraphIndex === para.index &&
    validMarkRange(mark, para.text)
  );
}

export type ReaderExcerptTarget = QuoteRange & {
  readonly chapterKey: string;
  readonly paragraphIndex: number;
  readonly revealed: boolean;
  readonly mark: Pick<ReaderHighlightMark, "id" | "partition"> | null;
};

// Resolve against the live book on every preview render. A missing saved
// highlight must never fall back to an unmarked selection.
export function readerExcerptProps(
  { book, chapters, marks, isLoggedIn }: UnifiedReaderViewProps,
  target: ReaderExcerptTarget,
) {
  const chapter = chapters.find((item) => item.key === target.chapterKey);
  const paragraph = chapter?.paragraphs.find((item) => item.index === target.paragraphIndex);
  const ref = target.mark;
  const mark =
    ref &&
    marks.find(
      (item) => item.id === ref.id && item.partition === ref.partition && item.bookId === book.id,
    );
  const available =
    !!book.id.trim() &&
    book.bindingStatus === "ready" &&
    !book.coReadingTakenDown &&
    (book.origin === "local" || (book.origin === "coreading" && isLoggedIn)) &&
    !!chapter &&
    !!paragraph &&
    validMarkRange(target, paragraph.text) &&
    (!ref ||
      (!!mark &&
        mark.startUtf16 === target.startUtf16 &&
        mark.endUtf16 === target.endUtf16 &&
        markMatchesParagraph(mark, chapter, paragraph)));
  const heimuLocked = !!paragraph?.hasHeimu && !target.revealed;
  // The quote and the author's note have independent sharing permissions.
  const canShareNote = available && !heimuLocked && mark?.visibility === "public";
  const source: ExcerptSourceAccess = {
    visibility: book.origin === "coreading" ? "circle" : "public",
    available,
    revoked: !!book.coReadingTakenDown,
    heimuLocked,
    canShareNote,
    ...(mark && {
      mark: { bookId: mark.bookId, exact: mark.exact, anchorState: mark.anchorState },
    }),
  };
  return {
    source,
    quote: target.exact,
    chapterTitle: chapter?.title ?? "",
    ...(canShareNote && mark.note ? { note: mark.note } : {}),
  };
}

export function selectionClipboardText(
  chapter: ReaderChapter,
  selection: Pick<PendingSelectionState, "paragraphIndex" | "startUtf16" | "endUtf16" | "exact">,
) {
  const para = chapter.paragraphs.find((p) => p.index === selection.paragraphIndex);
  const { startUtf16, endUtf16, exact } = selection;
  if (!para?.footnotes?.length || para.text.slice(startUtf16, endUtf16) !== exact) return exact;
  // Segments form a disjoint union even for overlapping or partially selected references.
  const { segments } = segmentInlineFootnotes(
    para.text,
    verifiedFootnotes(para.text, para.footnotes),
  );
  return segments
    .filter((s) => !s.notes.length && s.start < endUtf16 && s.end > startUtf16)
    .map((s) => para.text.slice(Math.max(s.start, startUtf16), Math.min(s.end, endUtf16)))
    .join("");
}

interface VisualSlice {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly marks: readonly ReaderHighlightMark[];
}

/** Projects a paragraph into non-overlapping visual slices using @powlshaw/reader-core's O(n log n) sweep-line */
export function sliceParagraphWithMarks(
  text: string,
  paraMarks: readonly ReaderHighlightMark[],
): readonly VisualSlice[] {
  if (paraMarks.length === 0) {
    return [{ start: 0, end: text.length, text, marks: [] }];
  }
  const byId = new Map<string, ReaderHighlightMark>();
  const coreMarks = paraMarks
    .filter((m) => validMarkRange(m, text))
    .map((m) => {
      const { startUtf16, endUtf16 } = m;
      byId.set(m.id, m);
      return {
        id: m.id,
        startUtf16,
        endUtf16,
        color: m.color,
        style: m.style,
        hasNote: m.note.trim().length > 0,
        createdAt: Date.parse(m.createdAt) || 0,
      };
    });

  if (coreMarks.length === 0) {
    return [{ start: 0, end: text.length, text, marks: [] }];
  }

  const merged = mergeHighlightSlices(coreMarks);
  const slices: VisualSlice[] = [];
  let cursor = 0;
  for (const seg of merged) {
    if (seg.startUtf16 > cursor) {
      slices.push({
        start: cursor,
        end: seg.startUtf16,
        text: text.slice(cursor, seg.startUtf16),
        marks: [],
      });
    }
    const covering = seg.markIds
      .map((id) => byId.get(id))
      .filter((m): m is ReaderHighlightMark => Boolean(m));
    slices.push({
      start: seg.startUtf16,
      end: seg.endUtf16,
      text: text.slice(seg.startUtf16, seg.endUtf16),
      marks: covering,
    });
    cursor = seg.endUtf16;
  }
  if (cursor < text.length) {
    slices.push({
      start: cursor,
      end: text.length,
      text: text.slice(cursor),
      marks: [],
    });
  }
  return slices;
}

function computeDockPosition(
  anchor: PendingSelectionState["dockAnchor"],
  safe: DOMRect,
  height: number,
) {
  // DOM range rectangles and fixed overlays share layout viewport coordinates.
  // Intersect native insets and the visible viewport so a keyboard is counted only once.
  const visual = window.visualViewport;
  const left = Math.max(safe.left, visual?.offsetLeft ?? 0);
  const top = Math.max(safe.top, visual?.offsetTop ?? 0);
  const right = Math.min(safe.right, visual ? visual.offsetLeft + visual.width : window.innerWidth);
  const bottom = Math.min(
    safe.bottom,
    visual ? visual.offsetTop + visual.height : window.innerHeight,
  );
  const width = Math.max(0, right - left);
  const available = Math.max(0, bottom - top);
  const stripWidth = Math.max(0, Math.min(width - 16, 400));
  const stripStyle = {
    left: left + (width - stripWidth) / 2,
    bottom: window.innerHeight - bottom + 8,
    width: stripWidth,
    maxHeight: Math.max(0, available - 16),
  };
  // Android positions its own selection menu near the range. Keep touch actions
  // anchored to the visible safe area even as the selection handles move.
  if (typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches) {
    return { position: initialPosition, strip: true, style: stripStyle };
  }

  const dockW = Math.min(332, Math.max(268, width - 24));
  const toDockRect = (r: DOMRect) => ({ x: r.left, y: r.top, width: r.width, height: r.height });
  const rects = "range" in anchor ? Array.from(anchor.range.getClientRects()) : [anchor];
  const focus =
    "range" in anchor
      ? (rects.at(anchor.backward ? 0 : -1) ?? anchor.range.getBoundingClientRect())
      : anchor;
  const position = solveSelectionDockPosition({
    rects: rects.map(toDockRect),
    focusRect: toDockRect(focus),
    viewport: { width: window.innerWidth, height: window.innerHeight },
    insets: {
      left,
      right: window.innerWidth - right,
      top: top + 8,
      bottom: window.innerHeight - bottom + 8,
    },
    width: dockW,
    height: 84,
  });
  // The solver uses 84px. Extra rows (overlaps, styles, more) can outgrow that estimate.
  const y = position.y + (position.placement === "top" ? 84 - height : 0);
  const strip =
    position.fallbackBar ||
    width < 320 ||
    available < 320 ||
    y < top + 8 ||
    y + height > bottom - 8;
  return {
    position,
    strip,
    style: strip ? stripStyle : { left: position.x, top: y, width: dockW },
  };
}

const initialPosition: SelectionDockPosition = { x: 0, y: 0, placement: "bottom", arrowOffsetX: 0 };

function PositionedSelectionDock({
  anchor,
  ...props
}: Omit<ComponentProps<typeof SelectionDock>, "position"> & {
  anchor: PendingSelectionState["dockAnchor"];
}) {
  const bounds = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<ReturnType<typeof computeDockPosition>>();
  useLayoutEffect(() => {
    const safe = bounds.current!;
    const toolbar = host.current!.firstElementChild!;
    const visual = window.visualViewport;
    const measure = () => {
      setLayout(
        computeDockPosition(
          anchor,
          safe.getBoundingClientRect(),
          toolbar.getBoundingClientRect().height,
        ),
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(safe);
    observer.observe(toolbar);
    const coarse = window.matchMedia?.("(pointer: coarse)");
    coarse?.addEventListener?.("change", measure);
    window.addEventListener("resize", measure);
    visual?.addEventListener("resize", measure);
    visual?.addEventListener("scroll", measure);
    return () => {
      observer.disconnect();
      coarse?.removeEventListener?.("change", measure);
      window.removeEventListener("resize", measure);
      visual?.removeEventListener("resize", measure);
      visual?.removeEventListener("scroll", measure);
    };
  }, [anchor]);
  return (
    <>
      <div
        ref={bounds}
        aria-hidden="true"
        className="pointer-events-none invisible fixed"
        style={{
          top: "var(--ps-safe-top)",
          right: "var(--ps-safe-right)",
          bottom: "max(var(--ps-safe-bottom), var(--ps-ime-bottom))",
          left: "var(--ps-safe-left)",
        }}
      />
      <div
        ref={host}
        data-coreading-selection={props.isCoReading || undefined}
        className={`fixed z-50 [&>.reader-selection]:static [&>.reader-selection]:w-full ${
          layout?.strip
            ? "overflow-auto overscroll-contain rounded-[2px] bg-[var(--bg-sheet)] [&_.ps-dock-capsule>span]:hidden"
            : ""
        }`}
        style={layout?.style ?? { visibility: "hidden" }}
      >
        <SelectionDock {...props} position={layout?.position ?? initialPosition} />
      </div>
    </>
  );
}

function fromMark(mark: ReaderHighlightMark) {
  const { paragraphIndex, startUtf16, endUtf16, exact, prefix, suffix } = mark;
  return { paragraphIndex, startUtf16, endUtf16, exact, prefix, suffix, activeMark: mark };
}

export function selectMark(
  rect: DOMRect,
  marks: readonly ReaderHighlightMark[],
): PendingSelectionState {
  return {
    ...fromMark(marks[0]!),
    dockAnchor: rect,
    overlappingMarks: marks,
  };
}

function sourceForBoundary(root: HTMLElement, node: Node) {
  const element = node instanceof Element ? node : node.parentElement;
  if (element?.closest(".inline-note-trigger, .inline-note-popover")) return null;
  const direct = element?.closest<HTMLElement>("[data-para-index]");
  if (direct && root.contains(direct)) return direct;
  const paragraph = element?.closest<HTMLElement>(".reader-paragraph");
  if (!paragraph || (element !== paragraph && element?.tagName !== "P")) return null;
  const fallback = paragraph?.querySelector<HTMLElement>("[data-para-index]");
  return fallback && root.contains(fallback) ? fallback : null;
}

function collapsedBoundary(container: Node, offset: number) {
  const point = document.createRange();
  try {
    point.setStart(container, offset);
    point.collapse(true);
    return point;
  } catch {
    return null;
  }
}

function compareBoundaryPoints(left: Range, right: Range) {
  return left.compareBoundaryPoints(Range.START_TO_START, right);
}

function clampRangeToSource(range: Range, source: HTMLElement) {
  const sourceRange = document.createRange();
  sourceRange.selectNodeContents(source);
  const sourceStart = sourceRange.cloneRange();
  sourceStart.collapse(true);
  const sourceEnd = sourceRange.cloneRange();
  sourceEnd.collapse(false);
  const startPoint = collapsedBoundary(range.startContainer, range.startOffset);
  const endPoint = collapsedBoundary(range.endContainer, range.endOffset);
  if (!startPoint || !endPoint) return null;
  if (compareBoundaryPoints(startPoint, sourceEnd) > 0) return null;
  if (compareBoundaryPoints(endPoint, sourceStart) < 0) return null;
  const normalized = range.cloneRange();
  if (compareBoundaryPoints(startPoint, sourceStart) < 0) normalized.setStart(source, 0);
  if (compareBoundaryPoints(endPoint, sourceEnd) > 0) {
    normalized.setEnd(source, source.childNodes.length);
  }
  return normalized;
}

function sourceTextOffset(source: HTMLElement, container: Node, offset: number) {
  const prefix = document.createRange();
  prefix.selectNodeContents(source);
  try {
    prefix.setEnd(container, offset);
    return Math.max(0, Math.min(source.textContent?.length ?? 0, prefix.toString().length));
  } catch {
    return null;
  }
}

// Native copy can span several source nodes, including EPUB references imported
// as separate paragraphs. Keep native whitespace and leave ordinary copies alone.
export function nativeClipboardText(root: HTMLElement, chapter: ReaderChapter) {
  const selection = window.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  const first = sourceForBoundary(root, range.startContainer);
  const last = sourceForBoundary(root, range.endContainer);
  if (!first || !last) return null;
  const sources =
    first === last
      ? [first]
      : Array.from(root.querySelectorAll<HTMLElement>("[data-para-index]")).filter((source) =>
          range.intersectsNode(source),
        );
  const parts: string[] = [];
  let changed = false;
  let joinNext = false;
  for (const source of sources) {
    if (source.closest('[data-revealed="false"]')) return null;
    const part = clampRangeToSource(range, source);
    if (!part) return null;
    const startUtf16 = sourceTextOffset(source, part.startContainer, part.startOffset);
    if (startUtf16 === null) return null;
    const exact = part.toString();
    const clean = selectionClipboardText(chapter, {
      paragraphIndex: Number(source.dataset.paraIndex),
      startUtf16,
      endUtf16: startUtf16 + exact.length,
      exact,
    });
    if (clean !== exact) changed = true;
    if (clean) {
      if (parts.length && !joinNext) parts.push("\n");
      parts.push(clean);
    }
    joinNext = !clean && !!exact;
  }
  const cleaned = parts.join("");
  return changed && cleaned ? cleaned : null;
}

// Only source text lives inside data-para-index. DOM ranges and JS strings both count UTF-16 units.
export function readSelection(
  root: HTMLElement,
  chapter: ReaderChapter,
  marks: readonly ReaderHighlightMark[],
) {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
  const range = selection.getRangeAt(0);
  const source = sourceForBoundary(root, range.startContainer);
  const endSource = sourceForBoundary(root, range.endContainer);
  if (!source || source !== endSource || source.closest('[data-revealed="false"]')) return null;
  const paragraphIndex = Number(source.dataset.paraIndex);
  const para = chapter.paragraphs.find((p) => p.index === paragraphIndex);
  if (!para) return null;
  const normalized = clampRangeToSource(range, source);
  if (!normalized) return null;
  const raw = normalized.toString();
  const exact = raw.trim();
  if (!exact || /^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/.test(exact)) return null;
  const rawStart = sourceTextOffset(source, normalized.startContainer, normalized.startOffset);
  const rawEnd = sourceTextOffset(source, normalized.endContainer, normalized.endOffset);
  if (rawStart === null || rawEnd === null || rawEnd < rawStart) return null;
  const startUtf16 = rawStart + raw.length - raw.trimStart().length;
  const endUtf16 = startUtf16 + exact.length;
  if (para.text.slice(startUtf16, endUtf16) !== exact) return null;
  const backward =
    selection.focusNode === range.startContainer && selection.focusOffset === range.startOffset;
  const overlappingMarks = marks.filter(
    (m) =>
      markMatchesParagraph(m, chapter, para) && m.startUtf16 < endUtf16 && m.endUtf16 > startUtf16,
  );
  return {
    paragraphIndex,
    startUtf16,
    endUtf16,
    exact,
    prefix: para.text
      .slice(Math.max(0, startUtf16 - 24), startUtf16)
      .replace(/^[\uDC00-\uDFFF]/, ""),
    suffix: para.text.slice(endUtf16, endUtf16 + 24).replace(/[\uD800-\uDBFF]$/, ""),
    dockAnchor: { range: normalized, backward },
    activeMark:
      overlappingMarks.find((m) => m.startUtf16 === startUtf16 && m.endUtf16 === endUtf16) ?? null,
    overlappingMarks,
  };
}

type SelectionProps = {
  reader: UnifiedReaderViewProps;
  chapter: ReaderChapter;
  selection: PendingSelectionState;
  setSelection: Dispatch<SetStateAction<PendingSelectionState | null>>;
  edit: (note: NoteTarget) => void;
  excerpt: (selection: PendingSelectionState) => void;
  lookup: (term: string) => void;
};

function nativeRangeIsValid(anchor: PendingSelectionState["dockAnchor"]) {
  if (!("range" in anchor)) return true;
  const range = anchor.range;
  const sourceForNode = (node: Node) => {
    const element = node instanceof Element ? node : node.parentElement;
    return element?.closest<HTMLElement>("[data-para-index]") ?? null;
  };
  const start = sourceForNode(range.startContainer);
  const end = sourceForNode(range.endContainer);
  return Boolean(
    !range.collapsed &&
    range.startContainer.isConnected &&
    range.endContainer.isConnected &&
    start &&
    start === end &&
    range.toString().trim(),
  );
}

function nativeSelectionMatchesAnchor(anchor: PendingSelectionState["dockAnchor"]) {
  if (!("range" in anchor)) return true;
  const selection = window.getSelection();
  if (!selection || selection.rangeCount !== 1) return false;
  const range = selection.getRangeAt(0);
  return (
    range.startContainer === anchor.range.startContainer &&
    range.startOffset === anchor.range.startOffset &&
    range.endContainer === anchor.range.endContainer &&
    range.endOffset === anchor.range.endOffset
  );
}

export function ReaderSelection({
  reader,
  chapter,
  selection,
  setSelection,
  edit,
  excerpt,
  lookup,
}: SelectionProps) {
  const { book, prefs, isDark, isLoggedIn, onNotify, onSendExcerptToSalon } = reader;
  const isCoReading = book.origin === "coreading";
  const { exact, activeMark, paragraphIndex, startUtf16, endUtf16, prefix, suffix } = selection;
  const selectionKey = [
    chapter.key,
    paragraphIndex,
    startUtf16,
    endUtf16,
    activeMark?.partition ?? "",
    activeMark?.id ?? "",
  ].join(":");
  const selectionInstanceRef = useRef<{ key: string; token: symbol }>({
    key: selectionKey,
    token: Symbol(),
  });
  if (selectionInstanceRef.current.key !== selectionKey) {
    selectionInstanceRef.current = { key: selectionKey, token: Symbol() };
  }
  const selectionToken = selectionInstanceRef.current.token;
  const close = (origin?: symbol) => {
    if (origin && origin !== selectionInstanceRef.current.token) return;
    setSelection((current) => (current === selection ? null : current));
    window.getSelection()?.removeAllRanges();
  };
  useLayoutEffect(() => {
    if (nativeRangeIsValid(selection.dockAnchor)) return;
    if (selectionInstanceRef.current.token !== selectionToken) return;
    setSelection((current) => (current === selection ? null : current));
    window.getSelection()?.removeAllRanges();
  }, [selection, selectionToken, setSelection]);

  useEffect(() => {
    let staleCheckTimer: number | null = null;
    const onSelectionChange = () => {
      if (selectionInstanceRef.current.token !== selectionToken) return;
      if (staleCheckTimer !== null) window.clearTimeout(staleCheckTimer);
      staleCheckTimer = window.setTimeout(() => {
        staleCheckTimer = null;
        if (selectionInstanceRef.current.token !== selectionToken) return;
        if (
          nativeRangeIsValid(selection.dockAnchor) &&
          nativeSelectionMatchesAnchor(selection.dockAnchor)
        )
          return;
        // Keep a newly selected range intact so the browser's native copy event
        // can still copy a cross-paragraph selection. Only the dock is stale.
        setSelection((current) => (current === selection ? null : current));
      }, 0);
    };
    document.addEventListener("selectionchange", onSelectionChange);
    return () => {
      document.removeEventListener("selectionchange", onSelectionChange);
      if (staleCheckTimer !== null) window.clearTimeout(staleCheckTimer);
    };
  }, [selection, selectionToken, setSelection]);

  const draftRef = useRef<{ key: string; id: string } | null>(null);
  if (activeMark) {
    draftRef.current = null;
  } else if (draftRef.current?.key !== selectionKey) {
    draftRef.current = {
      key: selectionKey,
      id: crypto.randomUUID?.() ?? `mk_${crypto.getRandomValues(new Uint32Array(4)).join("_")}`,
    };
  }
  const target = (): NoteTarget =>
    activeMark
      ? {
          ...editableMark(activeMark),
          chapterIndex: chapter.index,
          chapterKey: chapter.key,
          chapterTitle: chapter.title,
        }
      : {
          id: draftRef.current!.id,
          bookId: book.id,
          bookTitle: book.title,
          bookAuthor: book.author,
          chapterIndex: chapter.index,
          chapterKey: chapter.key,
          chapterTitle: chapter.title,
          paragraphIndex,
          startUtf16,
          endUtf16,
          exact,
          prefix,
          suffix,
          anchorState: "attached",
          color: "red",
          style: prefs.defaultHighlightStyle,
          note: "",
          visibility: "private_self",
        };
  const highlightWriteRef = useRef<{
    running: boolean;
    pending: { color: NoteTarget["color"]; style: NoteTarget["style"] } | null;
    promise: Promise<void> | null;
    lastSaved: ReaderHighlightMark | null;
  }>({ running: false, pending: null, promise: null, lastSaved: null });
  const highlightQueueOwnerRef = useRef(selectionToken);
  if (highlightQueueOwnerRef.current !== selectionToken) {
    highlightQueueOwnerRef.current = selectionToken;
    highlightWriteRef.current = { running: false, pending: null, promise: null, lastSaved: null };
  }
  const flushHighlightWrites = (): Promise<void> => {
    const queue = highlightWriteRef.current;
    if (queue.running) return queue.promise ?? Promise.resolve();
    queue.running = true;
    const run = (async () => {
      await Promise.resolve();
      while (queue.pending && selectionInstanceRef.current.token === selectionToken) {
        const update = queue.pending;
        queue.pending = null;
        try {
          const saved = await reader.onUpsertMark({ ...target(), ...update });
          queue.lastSaved = saved;
          if (selectionInstanceRef.current.token !== selectionToken) break;
          setSelection((prev) =>
            prev === selection
              ? {
                  ...prev,
                  ...fromMark(saved),
                  overlappingMarks: [
                    saved,
                    ...prev.overlappingMarks.filter(
                      (m) => m.id !== saved.id || m.partition !== saved.partition,
                    ),
                  ],
                }
              : prev,
          );
          onNotify("划线已保存");
        } catch {
          onNotify("划线保存失败", "error");
        }
      }
    })();
    const promise = run.finally(() => {
      queue.running = false;
      queue.promise = null;
      if (selectionInstanceRef.current.token !== selectionToken) queue.pending = null;
    });
    queue.promise = promise;
    return promise;
  };
  const scheduleHighlight = (color: NoteTarget["color"], style: NoteTarget["style"]) => {
    highlightWriteRef.current.pending = { color, style };
    void flushHighlightWrites();
  };
  return (
    <PositionedSelectionDock
      anchor={selection.dockAnchor}
      isDark={isDark}
      isCoReading={isCoReading}
      activeMark={activeMark}
      overlappingMarks={selection.overlappingMarks}
      selectionKey={selectionKey}
      preferredStyle={prefs.defaultHighlightStyle}
      onSelectOverlapMark={(m) => setSelection({ ...selection, ...fromMark(m) })}
      onPickHighlight={scheduleHighlight}
      onDeleteHighlight={async () => {
        if (!activeMark) return;
        if (highlightWriteRef.current.running || highlightWriteRef.current.pending) {
          onNotify("划线正在保存，请稍候");
          return;
        }
        const origin = selectionToken;
        try {
          await reader.onDeleteMark(activeMark.id, activeMark.partition);
          close(origin);
          if (origin === selectionInstanceRef.current.token) onNotify("划线已删除");
        } catch {
          onNotify("删除失败", "error");
        }
      }}
      onCopy={async () => {
        const origin = selectionToken;
        try {
          const text = selectionClipboardText(chapter, selection);
          if (!text) {
            onNotify("未选中正文", "error");
            return;
          }
          await navigator.clipboard.writeText(text);
          onNotify("已复制正文");
          close(origin);
        } catch {
          onNotify("复制失败，请手动复制", "error");
        }
      }}
      onOpenNoteEditor={async () => {
        const queue = highlightWriteRef.current;
        if (queue.running || queue.pending) await flushHighlightWrites();
        if (selectionInstanceRef.current.token !== selectionToken) return;
        const draft = queue.lastSaved
          ? {
              ...editableMark(queue.lastSaved),
              chapterIndex: chapter.index,
              chapterKey: chapter.key,
              chapterTitle: chapter.title,
            }
          : target();
        edit(isCoReading && !activeMark ? { ...draft, visibility: "public" } : draft);
        close(selectionToken);
      }}
      onOpenExcerptCard={() => {
        excerpt(selection);
        close();
      }}
      onOpenDictionary={() => {
        lookup(exact.slice(0, 32).replace(/[\uD800-\uDBFF]$/, ""));
        close();
      }}
      onShareToCircle={() => {
        if (isCoReading) return;
        reader.onShareExcerptToCircle(exact, chapter.title);
        close();
      }}
      {...(onSendExcerptToSalon && isLoggedIn && !isCoReading
        ? {
            onSendToSalon: () => {
              onSendExcerptToSalon(exact);
              close();
            },
          }
        : {})}
    />
  );
}

// Native marks do not round-trip arbitrary locator fields. Keep just the
// publication receipt, never the quote or note body. A missing receipt on an
// old public note is ambiguous and must not be inferred from matching text.
type Publication =
  "pending" | "pending-private" | "private" | "withdrawn" | "unlinked" | `published:${string}`;
const transientReceipts = new Map<string, Publication>();

function receiptKey(mark: NoteTarget) {
  return `ps:reader:bubble:${JSON.stringify([mark.bookId, mark.partition ?? "account", mark.id])}`;
}

function publicationFor(key: string): Publication | null {
  const fallback = transientReceipts.get(key);
  if (fallback) return fallback;
  try {
    const value = window.localStorage.getItem(key);
    if (
      value === "pending" ||
      value === "pending-private" ||
      value === "private" ||
      value === "withdrawn" ||
      value === "unlinked"
    )
      return value;
    if (value?.startsWith("published:") && value.length > "published:".length)
      return value as Publication;
  } catch {
    // Storage may be unavailable in a restricted webview.
  }
  return null;
}

function recordPublication(key: string, value: Publication) {
  try {
    window.localStorage.setItem(key, value);
    transientReceipts.delete(key);
  } catch {
    transientReceipts.set(key, value);
  }
}

async function publishSelection(reader: UnifiedReaderViewProps, mark: NoteTarget, bookId: string) {
  const input = {
    bookId,
    chapterIndex: mark.chapterIndex,
    paragraphIndex: mark.paragraphIndex,
    quoteText: mark.exact,
    charOffsetStart: mark.startUtf16,
    charOffsetEnd: mark.endUtf16,
    quotePrefix: mark.prefix,
    quoteSuffix: mark.suffix,
    body: mark.note,
    visibility: mark.visibility,
  };
  // The shell callback currently overwrites chapterIndex and drops the reply.
  // Use the same idempotent native port with the captured chapter and receipt.
  const result: unknown = isTauriRuntime()
    ? await getClientPort().createCoReadingBubble(input)
    : await reader.onCreateCoReadingBubble(input);
  if (result && typeof result === "object" && "id" in result && typeof result.id === "string")
    return result.id;
  return null;
}

export function ReaderNoteEditor({
  reader,
  target,
  close,
}: {
  reader: UnifiedReaderViewProps;
  target: NoteTarget;
  close: () => void;
}) {
  const isCoReading = reader.book.origin === "coreading";
  const existing = reader.marks.find(
    (m) => m.id === target.id && (!target.partition || m.partition === target.partition),
  );
  const instance = useRef<symbol | null>(null);
  useLayoutEffect(() => {
    instance.current = Symbol();
    return () => {
      instance.current = null;
    };
  }, [reader.book.id, target]);
  return (
    <NoteQuickEditor
      key={receiptKey(target)}
      open
      isDark={reader.isDark}
      isCoReading={isCoReading}
      quoteText={target.exact}
      initialNote={target.note}
      initialColor={target.color}
      initialVisibility={target.visibility}
      onClose={close}
      onSave={async ({ note, color, visibility }) => {
        const editorInstanceId = instance.current;
        const mark = { ...target, note, color, visibility };
        const { bookId, chapterIndex } = mark;
        const current = () => !!editorInstanceId && instance.current === editorInstanceId;
        if (!current() || bookId !== reader.book.id) return "书目已切换，请重新打开笔记。";
        const limit = isCoReading ? BUBBLE_BODY_MAX_LENGTH : PERSONAL_NOTE_MAX_LENGTH;
        if (note.length > limit) return `内容超过 ${limit} 个字符，请缩短后再保存。`;
        if (!isCoReading) {
          await reader.onUpsertMark(mark);
          if (current()) reader.onNotify("笔记已保存", "success");
          return;
        }
        const key = receiptKey(mark);
        const remoteBookId = reader.book.coReadingBookId ?? bookId;
        const canvas = document.querySelector<HTMLElement>(".ps-reader-root .reader-canvas");
        const sameChapter = () =>
          !canvas ||
          (canvas.isConnected &&
            canvas.dataset.readerBook === bookId &&
            canvas.dataset.readerChapter === String(chapterIndex));
        const link =
          publicationFor(key) ??
          (target.note && target.visibility === "public" ? "unlinked" : null);
        const publishing = visibility === "public" && !!note;
        // Preserve first-time private annotations without reposting a withdrawn public one.
        const creatingPrivate =
          visibility === "private_self" &&
          !!note &&
          (link === "pending-private" || (!link && !target.note));
        const bubbleId = link?.startsWith("published:") ? link.slice("published:".length) : null;
        if (!publishing && (bubbleId || link === "unlinked")) {
          if (!bubbleId || !reader.onWithdrawBubble) {
            return "无法自动撤回原批注，原文可能仍公开。请先到共读讨论中撤回原批注。";
          }
          try {
            await reader.onWithdrawBubble(bubbleId);
          } catch {
            return "撤回失败，原批注可能仍公开。请重试或到共读讨论中撤回。";
          }
          recordPublication(key, "withdrawn");
          if (!current()) return;
        }
        const overQuoteLimit = mark.exact.length > 1000;
        if (publishing && overQuoteLimit && !bubbleId && link !== "unlinked") {
          if (!sameChapter()) return "章节已切换，请回到原章节重试发布。";
          try {
            await reader.onUpsertMark(mark);
          } catch {
            return "本机笔记保存失败，请重试。";
          }
          if (!current()) return;
          reader.onNotify("已保存本机笔记。引文超过 1000 字，请缩短选区后再发布。");
          return "引文过长，请缩短选区或仅保存本机笔记";
        }
        const saved = await reader.onUpsertMark(mark);
        const savedKey = receiptKey(saved);
        if (creatingPrivate || (publishing && !bubbleId && link !== "unlinked")) {
          recordPublication(savedKey, creatingPrivate ? "pending-private" : "pending");
        }
        if (!current()) return;
        if (!publishing && !creatingPrivate) {
          if (link === "pending") {
            reader.onNotify(
              "已保存本机笔记。上次发布结果未确认，请到共读讨论中检查并撤回。",
              "error",
            );
          } else reader.onNotify("已保存本机笔记", "success");
          return;
        }
        if (bubbleId || link === "unlinked") {
          reader.onNotify("已保存本机笔记，讨论中的原批注未修改。");
          return;
        }
        if (!sameChapter()) return "笔记已保存到本机。章节已切换，请回到原章节重试发布。";
        let id: string | null;
        try {
          id = await publishSelection(reader, mark, remoteBookId);
        } catch {
          return creatingPrivate
            ? "笔记已保存到本机，私密批注同步未确认，请重试。"
            : "笔记已保存到本机，批注发布未确认，请重试。";
        }
        recordPublication(
          savedKey,
          creatingPrivate ? "private" : id ? `published:${id}` : "unlinked",
        );
        if (!current()) return;
        if (isTauriRuntime() && canvas && sameChapter()) reader.onChapterChange?.(chapterIndex);
        if (id) reader.onNotify(creatingPrivate ? "已保存私密批注" : "批注已发布", "success");
        else reader.onNotify("笔记已保存到本机，请到共读讨论中确认发布结果。");
      }}
      {...(existing
        ? {
            onDelete: async () => {
              await reader.onDeleteMark(target.id, target.partition);
              if (instance.current)
                reader.onNotify(
                  isCoReading ? "已删除本机笔记，讨论中的批注需另行撤回。" : "已删除笔记",
                );
            },
          }
        : {})}
    />
  );
}
