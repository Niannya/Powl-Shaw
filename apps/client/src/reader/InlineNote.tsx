import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type SyntheticEvent,
} from "react";

export interface InlineFootnote {
  readonly id: string;
  readonly label: string;
  readonly body: string;
  readonly startUtf16?: number;
  readonly endUtf16?: number;
}

export interface FootnoteSegment {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly notes: readonly InlineFootnote[];
}

export interface InlineFootnoteSegmentation {
  readonly segments: readonly FootnoteSegment[];
  readonly fallback: readonly InlineFootnote[];
}

function isValidRange(note: InlineFootnote, length: number): boolean {
  return (
    Number.isInteger(note.startUtf16) &&
    Number.isInteger(note.endUtf16) &&
    note.startUtf16! >= 0 &&
    note.endUtf16! > note.startUtf16! &&
    note.endUtf16! <= length
  );
}

// The importer takes the label verbatim from the indicated UTF-16 range. An
// obsolete locator (e.g. after an illustration repair) must not consume prose.
export function verifiedFootnotes(text: string, notes: readonly InlineFootnote[]) {
  return notes.filter((note) => {
    if (note.startUtf16 == null && note.endUtf16 == null) return true;
    return (
      isValidRange(note, text.length) &&
      text.slice(note.startUtf16, note.endUtf16) === note.label &&
      !/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/.test(note.label)
    );
  });
}

/** Split text at all inline note boundaries without changing its UTF-16 content. */
export function segmentInlineFootnotes(
  text: string,
  notes: readonly InlineFootnote[],
): InlineFootnoteSegmentation {
  const anchored = notes.filter((note) => isValidRange(note, text.length));
  const fallback = notes.filter((note) => !isValidRange(note, text.length));
  const points = new Set<number>([0, text.length]);
  for (const note of anchored) {
    points.add(note.startUtf16!);
    points.add(note.endUtf16!);
  }
  const sorted = Array.from(points).sort((a, b) => a - b);
  const segments: FootnoteSegment[] = [];
  for (let index = 0; index < sorted.length - 1; index += 1) {
    const start = sorted[index]!;
    const end = sorted[index + 1]!;
    segments.push({
      start,
      end,
      text: text.slice(start, end),
      notes: anchored.filter((note) => note.startUtf16! <= start && note.endUtf16! >= end),
    });
  }
  if (segments.length === 0) segments.push({ start: 0, end: text.length, text, notes: [] });
  return { segments, fallback };
}

interface InlineNoteProps {
  readonly note: InlineFootnote;
  readonly triggerId: string;
  readonly anchor?: (() => HTMLElement | null) | undefined;
  readonly onOpen?: ((note: InlineFootnote) => void) | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
}

interface PopoverLayout {
  readonly style: CSSProperties;
  readonly sheet: boolean;
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function getPopoverLayout(trigger: DOMRect): PopoverLayout {
  const visual = window.visualViewport;
  const left = visual?.offsetLeft ?? 0;
  const top = visual?.offsetTop ?? 0;
  const right = left + (visual?.width ?? window.innerWidth);
  const bottom = top + (visual?.height ?? window.innerHeight);
  const width = Math.max(0, Math.min(360, right - left - 24));
  const estimatedHeight = 208;
  const viewportHeight = Math.max(0, bottom - top);
  const tight = viewportHeight < 360 || viewportHeight < estimatedHeight + 96;
  if (tight) {
    const height = Math.min(280, Math.max(0, viewportHeight - 16));
    return {
      sheet: true,
      style: {
        left: left + 12,
        bottom: Math.max(8, window.innerHeight - bottom + 8),
        width,
        maxHeight: height,
      },
    };
  }
  const below = trigger.bottom + 8;
  const availableAbove = Math.max(0, trigger.top - top - 8);
  const availableBelow = Math.max(0, bottom - trigger.bottom - 8);
  const useAbove = availableBelow < estimatedHeight && availableAbove >= 160;
  if (!useAbove && availableBelow < 160) {
    const height = Math.min(280, Math.max(0, viewportHeight - 16));
    return {
      sheet: true,
      style: {
        left: left + 12,
        bottom: Math.max(8, window.innerHeight - bottom + 8),
        width,
        maxHeight: height,
      },
    };
  }
  const maxHeight = Math.min(estimatedHeight, useAbove ? availableAbove : availableBelow);
  const y = useAbove ? trigger.top - maxHeight - 8 : below;
  return {
    sheet: false,
    style: {
      left: clamp(trigger.left, left + 12, right - width - 12),
      top: useAbove ? Math.max(top + 8, y) : Math.min(below, bottom - maxHeight - 8),
      width,
      maxHeight,
    },
  };
}

function stop(event: SyntheticEvent<HTMLElement>) {
  event.stopPropagation();
}

export function InlineNote({ note, triggerId, anchor, onOpen, onOpenChange }: InlineNoteProps) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [layout, setLayout] = useState<PopoverLayout>();

  const measure = useCallback(() => {
    const trigger = anchor?.() ?? triggerRef.current;
    if (trigger) setLayout(getPopoverLayout(trigger.getBoundingClientRect()));
  }, [anchor]);

  useLayoutEffect(() => {
    if (!open) return;
    measure();
    const visual = window.visualViewport;
    const update = () => measure();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    visual?.addEventListener("resize", update);
    visual?.addEventListener("scroll", update);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
      visual?.removeEventListener("resize", update);
      visual?.removeEventListener("scroll", update);
    };
  }, [measure, open]);

  useLayoutEffect(() => {
    if (!open) return;
    const trigger = triggerRef.current;
    return () => {
      // The reader also observes this attribute to release its input lock.
      trigger?.setAttribute("aria-expanded", "false");
      onOpenChange?.(false);
    };
  }, [open, onOpenChange]);

  const close = useCallback(() => {
    setOpen(false);
    setLayout(undefined);
    requestAnimationFrame(() => triggerRef.current?.focus({ preventScroll: true }));
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [close, open]);

  const toggle = (event: ReactMouseEvent<HTMLButtonElement>) => {
    stop(event);
    event.preventDefault();
    if (open) {
      close();
      return;
    }
    const rect = anchor?.()?.getBoundingClientRect() ?? triggerRef.current?.getBoundingClientRect();
    if (rect) setLayout(getPopoverLayout(rect));
    setOpen(true);
    onOpen?.(note);
    onOpenChange?.(true);
  };

  return (
    <span className="inline-note-host" data-reader-interactive="true">
      <button
        id={triggerId}
        ref={triggerRef}
        type="button"
        className={
          anchor ? "inline-note-trigger inline-note-control" : "reader-chip inline-note-trigger"
        }
        onFocus={() => anchor?.()?.setAttribute("data-note-focus", "true")}
        onBlur={() => anchor?.()?.removeAttribute("data-note-focus")}
        aria-expanded={open}
        aria-label={`脚注 · ${note.label}`}
        data-note-id={note.id}
        onPointerDown={(event) => {
          stop(event);
        }}
        onPointerUp={stop}
        onMouseDown={stop}
        onClick={toggle}
      >
        {!anchor && note.label}
      </button>
      {open && layout && (
        <aside
          className={`inline-note-popover reader-float${layout.sheet ? " inline-note-popover--sheet" : ""}`}
          role="dialog"
          aria-label={`脚注 · ${note.label}`}
          data-reader-interactive="true"
          style={layout.style}
          onPointerDown={stop}
          onPointerUp={stop}
          onMouseDown={stop}
          onClick={stop}
        >
          <strong>{note.label}</strong>
          <p>{note.body}</p>
          <button
            type="button"
            className="reader-action"
            onClick={(event) => {
              stop(event);
              close();
            }}
          >
            收起脚注
          </button>
        </aside>
      )}
    </span>
  );
}
