import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";
import {
  offsetInParagraph,
  originalMark,
  readerSpansRevealed,
  selectionText,
  verifiedSpans,
  type PaintedMark,
} from "./mark-ranges";
import { isGraphemeRange } from "@powlshaw/reader-core";
import type { ReaderChapter, ReaderHighlightMark, MarkSpan, ReaderParagraph } from "@/ports/types";
import { getClientPort, isTauriRuntime, nativePlatform } from "@/ports/client-port";
import { segmentInlineFootnotes, verifiedFootnotes } from "./InlineNote";
import type { ExcerptSourceAccess } from "./ExcerptAndLightbox";
import type { UnifiedReaderViewProps } from "./UnifiedReaderView";
import { SelectionDock, type SelectionDockPosition } from "./SelectionDock";
import { BUBBLE_BODY_MAX_LENGTH, NoteQuickEditor, noteCapabilities } from "./NoteQuickEditor";

// Android exposes one switch for the whole WebView. Only its current owner
// may restore ActionMode, even if a previous reader unmounts after a handoff.
let selectionMenuOwner: HTMLElement | null = null;
type MenuReporter = NonNullable<UnifiedReaderViewProps["onSelectionMenuSuppressed"]>;
let desiredMenu: { suppressed: boolean; notify: MenuReporter; sequence: number } | null = null;
let menuSequence = 0;
let confirmedSuppression: boolean | undefined;
let syncingMenu = false;

function requestSuppression(suppressed: boolean, notify: MenuReporter, force = false) {
  if (force) confirmedSuppression = undefined;
  if (!force && desiredMenu?.suppressed === suppressed) return;
  desiredMenu = { suppressed, notify, sequence: ++menuSequence };
  void syncSelectionMenu();
}

async function syncSelectionMenu() {
  if (syncingMenu) return;
  syncingMenu = true;
  try {
    while (desiredMenu) {
      const request = desiredMenu;
      desiredMenu = null;
      if (confirmedSuppression === request.suppressed) continue;
      try {
        // App's callback returns void. Await the Android bridge directly so a
        // late suppression cannot overtake a release for a text field.
        if (nativePlatform() === "android") {
          await getClientPort().setSelectionMenuSuppressed(request.suppressed);
        } else {
          await request.notify(request.suppressed);
        }
        confirmedSuppression = request.sequence === menuSequence ? request.suppressed : undefined;
      } catch {
        confirmedSuppression = undefined;
      }
    }
  } finally {
    syncingMenu = false;
  }
}

export function useReaderSelectionMenu(
  root: RefObject<HTMLElement | null>,
  report: UnifiedReaderViewProps["onSelectionMenuSuppressed"],
  overlayOpen: boolean,
) {
  const enabled = !!report && !overlayOpen;
  const currentReporter = useEffectEvent(() => report);
  useLayoutEffect(() => {
    const reader = root.current;
    // Keep the release paired with the acquiring bridge even if its prop
    // is removed. A new inline callback must not briefly enable ActionMode.
    const notify = currentReporter();
    if (!reader || !enabled || !notify) return;
    let foreground = !document.hidden && document.hasFocus();
    let disposed = false;
    const release = (force = false) => {
      if (selectionMenuOwner && selectionMenuOwner !== reader) return;
      if (!selectionMenuOwner && !force && confirmedSuppression !== undefined) return;
      selectionMenuOwner = null;
      requestSuppression(false, notify, force);
    };
    const sync = (force = false) => {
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
      if (!suppressSelectionMenu) release(force);
      else {
        selectionMenuOwner = reader;
        requestSuppression(true, notify, force);
      }
    };
    const onFocusChange = () => sync();
    const suspend = () => {
      foreground = false;
      release();
    };
    const resume = () => {
      foreground = !document.hidden && document.hasFocus();
      sync(true);
    };
    const afterFocusOut = () => queueMicrotask(onFocusChange);
    sync();
    document.addEventListener("focusin", onFocusChange, true);
    document.addEventListener("focusout", afterFocusOut, true);
    document.addEventListener("visibilitychange", resume);
    document.addEventListener("toggle", onFocusChange, true);
    document.addEventListener("close", onFocusChange, true);
    window.addEventListener("blur", suspend);
    window.addEventListener("pagehide", suspend);
    window.addEventListener("focus", resume);
    window.addEventListener("pageshow", resume);
    return () => {
      disposed = true;
      document.removeEventListener("focusin", onFocusChange, true);
      document.removeEventListener("focusout", afterFocusOut, true);
      document.removeEventListener("visibilitychange", resume);
      document.removeEventListener("toggle", onFocusChange, true);
      document.removeEventListener("close", onFocusChange, true);
      window.removeEventListener("blur", suspend);
      window.removeEventListener("pagehide", suspend);
      window.removeEventListener("focus", resume);
      window.removeEventListener("pageshow", resume);
      release();
    };
  }, [root, enabled]);
}

let nextSelectionId = 0;
const rangeSessions = new WeakMap<Range, { location: string; id: number }>();

export interface PendingSelectionState {
  readonly sessionId: number;
  readonly spans?: readonly MarkSpan[] | undefined;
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

// Immutable paragraph lists are replaced on reload and released on window eviction.
const paragraphIndexes = new WeakMap<
  readonly ReaderParagraph[],
  ReadonlyMap<number, ReaderParagraph>
>();
export function paragraphIndexFor({ paragraphs }: ReaderChapter) {
  let index = paragraphIndexes.get(paragraphs);
  if (!index) {
    index = new Map(paragraphs.map((p) => [p.index, p]));
    paragraphIndexes.set(paragraphs, index);
  }
  return index;
}

type QuoteRange = MarkSpan & {
  readonly exact: string;
  readonly spans?: readonly MarkSpan[] | undefined;
};

function quoteMatches(chapter: ReaderChapter, target: QuoteRange) {
  const lines = paragraphIndexFor(chapter);
  if (target.spans) return !!verifiedSpans({ ...target, spans: target.spans }, lines);
  const paragraph = lines.get(target.paragraphIndex);
  const { startUtf16, endUtf16 } = target;
  return (
    !!paragraph &&
    startUtf16 < endUtf16 &&
    isGraphemeRange(paragraph.text, startUtf16, endUtf16) &&
    paragraph.text.slice(startUtf16, endUtf16) === target.exact
  );
}

// A saved mark may start outside a concealed paragraph. Check every covered
// paragraph against the current canvas, never the old reveal state of a mark.
function manualQuoteVisible(
  bookId: string,
  chapter: ReaderChapter,
  target: QuoteRange,
  revealedAtOpen = true,
) {
  const lines = paragraphIndexFor(chapter);
  const guarded = (target.spans ?? [target]).some(
    (span) => lines.get(span.paragraphIndex)?.hasHeimu,
  );
  if (!guarded) return true;
  if (!revealedAtOpen || typeof document === "undefined") return false;
  const canvas = Array.from(
    document.querySelectorAll<HTMLElement>(".ps-reader-root .reader-canvas"),
  ).find(
    (el) => el.dataset.readerBook === bookId && el.dataset.readerChapter === String(chapter.index),
  );
  const track = canvas?.querySelector<HTMLElement>(".reader-track");
  return !!track && readerSpansRevealed(track, chapter, target);
}

export function quoteIsVisible(bookId: string, chapter: ReaderChapter, target: QuoteRange) {
  return quoteMatches(chapter, target) && manualQuoteVisible(bookId, chapter, target);
}

export type ReaderExcerptTarget = MarkSpan & {
  readonly chapterKey: string;
  readonly exact: string;
  readonly spans?: readonly MarkSpan[];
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
  const { startUtf16, endUtf16, spans } = target;
  const valid = !!chapter && quoteMatches(chapter, target);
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
    valid &&
    (!ref ||
      (!!mark &&
        mark.anchorState === "attached" &&
        (mark.chapterKey ? mark.chapterKey === chapter.key : mark.chapterIndex === chapter.index) &&
        mark.exact === target.exact &&
        mark.paragraphIndex === target.paragraphIndex &&
        mark.startUtf16 === startUtf16 &&
        mark.endUtf16 === endUtf16 &&
        mark.spans?.length === spans?.length &&
        !spans?.some((span, i) => {
          const saved = mark.spans?.[i];
          return (
            !saved ||
            saved.paragraphIndex !== span.paragraphIndex ||
            saved.startUtf16 !== span.startUtf16 ||
            saved.endUtf16 !== span.endUtf16
          );
        })));
  const isVisible = () =>
    !!chapter && manualQuoteVisible(book.id, chapter, target, target.revealed);
  const heimuLocked = !isVisible();
  // The quote and the author's note have independent sharing permissions.
  const canShareNote =
    available &&
    !heimuLocked &&
    mark?.visibility === "public" &&
    (book.origin !== "coreading" || hasPublishedReceipt(mark));
  const source: ExcerptSourceAccess = {
    bookId: book.id,
    ...(book.origin === "coreading" && {
      bookKey: book.coReadingBookId || book.id,
      bookSlug: book.coReadingSlug ?? "",
    }),
    isVisible,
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
  const para = paragraphIndexFor(chapter).get(selection.paragraphIndex);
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

// The shared reference solver only accepts an 84px toolbar. This dock wraps
// and expands, so keep one width for both placements and measure its real rows.
function computeDockPosition(
  anchor: PendingSelectionState["dockAnchor"],
  safe: DOMRect,
  host: HTMLElement,
  toolbar: Element,
  coarse: boolean,
) {
  // The keyboard can affect both the native inset and the visual viewport.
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
  const dockWidth = Math.max(0, Math.min(332, width - 16));
  const cssWidth = `${dockWidth}px`;
  if (host.style.width !== cssWidth) host.style.width = cssWidth;
  const height = toolbar.getBoundingClientRect().height;
  const native = "range" in anchor;
  const rects = native
    ? Array.from(anchor.range.getClientRects()).filter((r) => r.width > 0 && r.height > 0)
    : [anchor];
  const focus = native
    ? (rects.at(anchor.backward ? 0 : -1) ?? anchor.range.getBoundingClientRect())
    : anchor;
  const center = focus.left + focus.width / 2;
  const first = Math.min(
    bottom,
    rects.reduce((y, r) => Math.min(y, r.top), focus.top),
  );
  const last = Math.max(
    top,
    rects.reduce((y, r) => Math.max(y, r.bottom), focus.bottom),
  );
  // Native handle bounds aren't exposed by the WebView. Reserve a touch
  // handle beyond both endpoints in addition to the caret clearance.
  const gap = 10 + (coarse && native ? 24 : 0);
  const above = first - gap - top - 8;
  const below = bottom - 8 - last - gap;
  const strip = height > Math.max(above, below);
  const upper = strip ? above > below : height <= above;
  const x = strip
    ? left + (width - dockWidth) / 2
    : Math.max(left + 8, Math.min(center - dockWidth / 2, right - dockWidth - 8));
  const maxHeight = Math.max(0, available - 16);
  const y = strip
    ? upper
      ? top + 8
      : bottom - 8 - Math.min(height, maxHeight)
    : upper
      ? first - gap - height
      : last + gap;
  const position: SelectionDockPosition = {
    x,
    y,
    placement: upper ? "top" : "bottom",
    arrowOffsetX: Math.max(14, Math.min(center - x, dockWidth - 14)),
  };
  return { position, strip, narrow: dockWidth < 266, style: { left: x, top: y, maxHeight } };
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
    const container = host.current!;
    const toolbar = container.firstElementChild!;
    const visual = window.visualViewport;
    const coarse = window.matchMedia?.("(pointer: coarse)");
    const measure = () => {
      setLayout(
        computeDockPosition(
          anchor,
          safe.getBoundingClientRect(),
          container,
          toolbar,
          !!coarse?.matches,
        ),
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(safe);
    observer.observe(toolbar, { box: "border-box" });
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
        data-selection-bottom={(layout && layout.position.y > window.innerHeight / 2) || undefined}
        data-edge-dock={layout?.strip || undefined}
        data-narrow-dock={layout?.narrow || undefined}
        className="fixed z-50 [&>.reader-selection]:min-w-[266px]"
        style={layout?.style ?? { visibility: "hidden" }}
      >
        <SelectionDock {...props} position={layout?.position ?? initialPosition} />
      </div>
    </>
  );
}

function fromMark(mark: ReaderHighlightMark) {
  const { paragraphIndex, startUtf16, endUtf16, exact, prefix, suffix } = mark;
  return {
    paragraphIndex,
    startUtf16,
    endUtf16,
    exact,
    prefix,
    suffix,
    spans: mark.spans,
    activeMark: mark,
  };
}

export function selectMark(
  rect: DOMRect,
  marks: readonly ReaderHighlightMark[],
): PendingSelectionState {
  return {
    sessionId: ++nextSelectionId,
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

// Walk only the selected paragraph siblings, even for a reverse drag in a long chapter.
function selectedSources(root: HTMLElement, range: Range) {
  const first = sourceForBoundary(root, range.startContainer);
  const last = sourceForBoundary(root, range.endContainer);
  if (!first || !last) return null;
  if (first === last) return [first];
  const sources = [first];
  const block = first.closest(".reader-paragraph") ?? first;
  for (let next = block.nextElementSibling; next; next = next.nextElementSibling) {
    const source = next.matches("[data-para-index]")
      ? next
      : next.querySelector("[data-para-index]");
    if (!(source instanceof HTMLElement)) continue;
    sources.push(source);
    if (source === last) return sources;
  }
  return null;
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
  const sources = selectedSources(root, range);
  if (!sources) return null;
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

// Selection ranges are ordered in document order even for a reverse drag.
// Resolve both endpoints against their own paragraph. Browser Range.toString()
// may include presentation text and cannot serve as a persisted offset.
export function readSelection(
  root: HTMLElement,
  chapter: ReaderChapter,
  marks: readonly PaintedMark[],
): PendingSelectionState | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null;
  const range = selection.getRangeAt(0);
  const sources = selectedSources(root, range);
  if (!sources) return null;
  const paragraphs = paragraphIndexFor(chapter);
  const ranges: MarkSpan[] = [];
  for (const source of sources) {
    if (source.closest('[data-revealed="false"]')) return null;
    const part = clampRangeToSource(range, source);
    if (!part) return null;
    const paragraphIndex = Number(source.dataset.paraIndex);
    const startUtf16 = offsetInParagraph(source, part.startContainer, part.startOffset);
    const endUtf16 = offsetInParagraph(source, part.endContainer, part.endOffset);
    if (startUtf16 === null || endUtf16 === null) return null;
    ranges.push({ paragraphIndex, startUtf16, endUtf16 });
  }
  const selected = selectionText(paragraphs, ranges);
  if (!selected) return null;
  const spans = selected.spans ?? [selected];
  const selectionByIndex = new Map(spans.map((span) => [span.paragraphIndex, span]));
  const overlapping = new Set<ReaderHighlightMark>();
  for (const projected of marks) {
    const hit = selectionByIndex.get(projected.paragraphIndex);
    if (hit && projected.startUtf16 < hit.endUtf16 && projected.endUtf16 > hit.startUtf16)
      overlapping.add(originalMark(projected));
  }
  const overlappingMarks = [...overlapping];
  const activeMark =
    overlappingMarks.find(
      (m) =>
        m.paragraphIndex === selected.paragraphIndex &&
        m.startUtf16 === selected.startUtf16 &&
        m.endUtf16 === selected.endUtf16 &&
        m.exact === selected.exact,
    ) ?? null;
  const backward =
    selection.focusNode === range.startContainer && selection.focusOffset === range.startOffset;
  // Pointer-up and the debounced selectionchange may report the same range.
  // Moving a handle can also mutate that Range without replacing the object.
  const location = JSON.stringify([chapter.key, ranges]);
  let session = rangeSessions.get(range);
  if (session?.location !== location) {
    session = { location, id: ++nextSelectionId };
    rangeSessions.set(range, session);
  }
  return {
    sessionId: session.id,
    ...selected,
    dockAnchor: { range: range.cloneRange(), backward },
    activeMark,
    overlappingMarks,
  };
}

function clipboardQuote(chapter: ReaderChapter, selection: PendingSelectionState) {
  if (!selection.spans) return selectionClipboardText(chapter, selection);
  const paragraphs = paragraphIndexFor(chapter);
  return selection.spans
    .map((span) => {
      const exact =
        paragraphs.get(span.paragraphIndex)?.text.slice(span.startUtf16, span.endUtf16) ?? "";
      return selectionClipboardText(chapter, { ...span, exact });
    })
    .join("\n");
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
    end &&
    start.closest("[data-reader-chapter]") === end.closest("[data-reader-chapter]") &&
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

export function ReaderSelection(props: SelectionProps) {
  const { reader, chapter, selection } = props;
  if (reader.book.coReadingTakenDown) return null;
  const selectionKey = JSON.stringify([reader.book.id, chapter.key, selection.sessionId]);
  return <SelectionSession key={selectionKey} {...props} selectionKey={selectionKey} />;
}

function SelectionSession({
  reader,
  chapter,
  selection,
  setSelection,
  edit,
  excerpt,
  lookup,
  selectionKey,
}: SelectionProps & { selectionKey: string }) {
  const { book, prefs, isDark, isLoggedIn, onNotify, onSendExcerptToSalon } = reader;
  const isCoReading = book.origin === "coreading";
  const { exact, activeMark, paragraphIndex, startUtf16, endUtf16, prefix, suffix } = selection;
  const mounted = useRef(false);
  const [draftId] = useState(
    () =>
      activeMark?.id ??
      crypto.randomUUID?.() ??
      `mk_${crypto.getRandomValues(new Uint32Array(4)).join("_")}`,
  );
  const visible = () =>
    mounted.current && !book.coReadingTakenDown && quoteIsVisible(book.id, chapter, selection);
  const requireVisible = () => {
    if (visible()) return true;
    if (mounted.current) onNotify("请先揭开黑幕或重新选择原文");
    return false;
  };
  const close = () => {
    if (!mounted.current) return;
    setSelection((current) => (current?.sessionId === selection.sessionId ? null : current));
    window.getSelection()?.removeAllRanges();
  };
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useLayoutEffect(() => {
    if (nativeRangeIsValid(selection.dockAnchor)) return;
    setSelection((current) => (current === selection ? null : current));
    window.getSelection()?.removeAllRanges();
  }, [selection, setSelection]);

  useEffect(() => {
    let staleCheckTimer: number | null = null;
    const onSelectionChange = () => {
      if (!mounted.current) return;
      if (staleCheckTimer !== null) window.clearTimeout(staleCheckTimer);
      staleCheckTimer = window.setTimeout(() => {
        staleCheckTimer = null;
        if (!mounted.current) return;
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
  }, [selection, setSelection]);

  const target = (): NoteTarget =>
    activeMark
      ? {
          ...editableMark(activeMark),
          chapterIndex: chapter.index,
          chapterKey: chapter.key,
          chapterTitle: chapter.title,
        }
      : {
          id: draftId,
          bookId: book.id,
          bookTitle: book.title,
          bookAuthor: book.author,
          chapterIndex: chapter.index,
          chapterKey: chapter.key,
          chapterTitle: chapter.title,
          paragraphIndex,
          startUtf16,
          endUtf16,
          ...(selection.spans && { spans: selection.spans }),
          exact,
          prefix,
          suffix,
          anchorState: "attached",
          color: "red",
          style: prefs.defaultHighlightStyle,
          note: "",
          visibility: "private_self",
        };
  // The session survives draft -> saved ID replacement. Serialize writes so the
  // persisted mark, as well as React state, reflects the last tap.
  const writes = useRef<{
    sequence: number;
    pending: Pick<NoteTarget, "color" | "style"> | null;
    running: Promise<void> | null;
    lastSaved: ReaderHighlightMark | null;
    deleting: boolean;
  }>({ sequence: 0, pending: null, running: null, lastSaved: null, deleting: false });
  const flushHighlightWrites = async () => {
    const queue = writes.current;
    // Painting a new mark can replace the native Range's text nodes.
    const anchor = selection.dockAnchor;
    const savedAnchor = "range" in anchor ? anchor.range.getBoundingClientRect() : anchor;
    try {
      await Promise.resolve();
      while (queue.pending && visible()) {
        const { sequence, pending } = queue;
        queue.pending = null;
        try {
          const base = queue.lastSaved ? editableMark(queue.lastSaved) : target();
          const saved = await reader.onUpsertMark({ ...base, ...pending });
          if (!mounted.current) return;
          queue.lastSaved = saved;
          if (sequence !== queue.sequence) continue;
          setSelection((prev) =>
            prev?.sessionId === selection.sessionId
              ? {
                  ...prev,
                  ...fromMark(saved),
                  dockAnchor: nativeRangeIsValid(prev.dockAnchor) ? prev.dockAnchor : savedAnchor,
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
          if (mounted.current && sequence === queue.sequence) onNotify("划线保存失败", "error");
        }
      }
    } finally {
      queue.pending = null;
      queue.running = null;
    }
  };
  const scheduleHighlight = (color: NoteTarget["color"], style: NoteTarget["style"]) => {
    const queue = writes.current;
    if (queue.deleting || !requireVisible()) return;
    queue.sequence++;
    queue.pending = { color, style };
    queue.running ??= flushHighlightWrites();
  };
  return (
    <PositionedSelectionDock
      anchor={selection.dockAnchor}
      isDark={isDark}
      isCoReading={isCoReading}
      canPublish={isCoReading && !selection.spans}
      published={isCoReading && !!activeMark && hasPublishedReceipt(activeMark)}
      activeMark={activeMark}
      overlappingMarks={selection.overlappingMarks}
      selectionKey={selectionKey}
      preferredStyle={prefs.defaultHighlightStyle}
      onSelectOverlapMark={(m) => {
        if (writes.current.running || writes.current.deleting) {
          onNotify("划线正在更新，请稍候");
          return;
        }
        setSelection({ ...selection, ...fromMark(m), sessionId: ++nextSelectionId });
      }}
      onPickHighlight={scheduleHighlight}
      onDeleteHighlight={async () => {
        if (!activeMark || writes.current.deleting) return;
        if (writes.current.running) {
          onNotify("划线正在保存，请稍候");
          return;
        }
        writes.current.deleting = true;
        try {
          await reader.onDeleteMark(activeMark.id, activeMark.partition);
          if (mounted.current) onNotify("划线已删除");
          close();
        } catch {
          if (mounted.current) onNotify("删除失败", "error");
        } finally {
          writes.current.deleting = false;
        }
      }}
      onCopy={async () => {
        if (!requireVisible()) return;
        try {
          const text = clipboardQuote(chapter, selection);
          if (!text) {
            onNotify("未选中正文", "error");
            return;
          }
          await navigator.clipboard.writeText(text);
          if (mounted.current) onNotify("已复制正文");
          close();
        } catch {
          if (mounted.current) onNotify("复制失败，请手动复制", "error");
        }
      }}
      onOpenNoteEditor={async () => {
        const queue = writes.current;
        if (queue.deleting) return;
        if (queue.running) await queue.running;
        if (!requireVisible()) return;
        const draft = queue.lastSaved
          ? {
              ...editableMark(queue.lastSaved),
              chapterIndex: chapter.index,
              chapterKey: chapter.key,
              chapterTitle: chapter.title,
            }
          : target();
        edit(
          isCoReading && !activeMark && !draft.spans ? { ...draft, visibility: "public" } : draft,
        );
        close();
      }}
      onOpenExcerptCard={() => {
        if (!requireVisible()) return;
        excerpt(selection);
        close();
      }}
      onOpenDictionary={() => {
        if (!requireVisible()) return;
        lookup(exact.slice(0, 32).replace(/[\uD800-\uDBFF]$/, ""));
        close();
      }}
      onShareToCircle={() => {
        if (isCoReading || !requireVisible()) return;
        reader.onShareExcerptToCircle(exact, chapter.title);
        close();
      }}
      {...(onSendExcerptToSalon && isLoggedIn && !isCoReading
        ? {
            onSendToSalon: () => {
              if (!requireVisible()) return;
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
  | "local"
  | "pending"
  | "pending-private"
  | "private"
  | "withdrawn"
  | "unlinked"
  | `published:${string}`;
const transientReceipts = new Map<string, Publication>();

function receiptKey(mark: NoteTarget) {
  return `ps:reader:bubble:${JSON.stringify([mark.bookId, mark.partition ?? "account", mark.id])}`;
}

export function hasPublishedReceipt(mark: NoteTarget) {
  return publicationFor(receiptKey(mark))?.startsWith("published:") === true;
}

function publicationFor(key: string): Publication | null {
  const fallback = transientReceipts.get(key);
  if (fallback) return fallback;
  try {
    const value = window.localStorage.getItem(key);
    if (
      value === "local" ||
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
  // Shared discussion anchors address one paragraph. Keep a longer selection
  // together as a private annotation without publishing an incorrect range.
  const isCoReading = reader.book.origin === "coreading";
  const crossParagraph = !!target.spans;
  const chapter = reader.chapters.find((c) =>
    target.chapterKey ? c.key === target.chapterKey : c.index === target.chapterIndex,
  );
  const canQuote = () =>
    !!chapter && !reader.book.coReadingTakenDown && quoteIsVisible(reader.book.id, chapter, target);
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
      crossParagraph={crossParagraph}
      published={isCoReading && hasPublishedReceipt(target)}
      quoteText={canQuote() ? target.exact : "原文暂不可见"}
      initialNote={target.note}
      initialColor={target.color}
      initialVisibility={target.visibility}
      onClose={close}
      onSave={async ({ note, color, visibility: requested }) => {
        const editorInstanceId = instance.current;
        const { canPublish, visibility, limit } = noteCapabilities(
          isCoReading,
          crossParagraph,
          requested,
        );
        const mark = { ...target, note, color, visibility };
        const { bookId, chapterIndex } = mark;
        const current = () => !!editorInstanceId && instance.current === editorInstanceId;
        if (!current() || bookId !== reader.book.id) return "书目已切换，请重新打开笔记。";
        if (!canQuote()) return "原文已隐藏或不可用，请重新选择。";
        if (note.length > limit) return `内容超过 ${limit} 个字符，请缩短后再保存。`;
        if (!canPublish) {
          const saved = await reader.onUpsertMark(mark);
          if (isCoReading) recordPublication(receiptKey(saved), "local");
          if (current()) reader.onNotify(isCoReading ? "已保存本机笔记" : "笔记已保存", "success");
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
          note.length <= BUBBLE_BODY_MAX_LENGTH &&
          mark.exact.length <= 1000 &&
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
            const local = await reader.onUpsertMark({ ...mark, visibility: "private_self" });
            recordPublication(receiptKey(local), "local");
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
        } else if (!link && !publishing) {
          recordPublication(savedKey, "local");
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
        if (!sameChapter() || !canQuote()) return "笔记已保存到本机。请回到原文后重试发布。";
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
          id
            ? creatingPrivate
              ? "private"
              : `published:${id}`
            : creatingPrivate
              ? "pending-private"
              : "unlinked",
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
