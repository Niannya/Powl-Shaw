/**
 * W3C Dual-Selector Text Anchor Rebinding & Non-Destructive Dotted Highlights (`07 §4 R1`, `D75`).
 *
 * - Normalizes prose paragraph text stripping `<rt>`, `<sup>`, `[data-bubble-ui]`, and `[aria-hidden]`.
 * - Delegates rebinding strictly to frozen `@powlshaw/contracts` `rebindTextAnchor`.
 * - Applies `1px dotted` underlines via CSS Custom Highlight API (`::highlight(ps-bubble-quote)`)
 *   with zero DOM mutation and zero line-height jitter.
 */

import {
  rebindTextAnchor,
  type MarginBubbleViewDto,
  type TextAnchorResult,
} from "@powlshaw/contracts";

export const BUBBLE_QUOTE_HIGHLIGHT = "ps-bubble-quote";
export const BUBBLE_QUOTE_ACTIVE_HIGHLIGHT = "ps-bubble-quote-active";

const PARAGRAPH_SELECTOR = "p, blockquote, li, h2, h3, pre";

export interface ReboundParagraphBubble {
  readonly bubble: MarginBubbleViewDto;
  readonly paragraphIndex: number;
  readonly start: number;
  readonly end: number;
  readonly status: "exact" | "context" | "fuzzy";
}

export interface ReboundChapterBubbles {
  readonly paragraphs: readonly HTMLElement[];
  readonly chapterNotes: readonly MarginBubbleViewDto[];
  readonly anchored: readonly ReboundParagraphBubble[];
  readonly byParagraph: ReadonlyMap<number, readonly ReboundParagraphBubble[]>;
  readonly orphaned: readonly MarginBubbleViewDto[];
}

export interface CapturedSelectionAnchor {
  readonly paragraphIndex: number;
  readonly charOffsetStart: number;
  readonly charOffsetEnd: number;
  readonly quoteExact: string;
  readonly quotePrefix: string;
  readonly quoteSuffix: string;
}

export interface CapturedProseSelection {
  /** Full selected prose text preserving paragraph breaks (`\n\n`) and `<br>` line breaks (`\n`). */
  readonly quoteText: string;
  /** Single-line collapsed summary text for compact float-bar previews. */
  readonly previewText: string;
  /** Number of non-empty paragraph blocks spanned by this selection (`>= 1`). */
  readonly paragraphCount: number;
  /** Unicode code-point count of `quoteText`. */
  readonly charCount: number;
  /** True when the selection spans more than one paragraph block. */
  readonly isMultiParagraph: boolean;
  /**
   * Best-effort single-paragraph W3C dual-selector anchor for margin bubbles / private highlights.
   * For cross-paragraph selections, anchors cleanly to the selected portion within the starting
   * canonical paragraph so margin actions degrade gracefully without breaking excerpt sharing.
   */
  readonly bubbleAnchor: CapturedSelectionAnchor | null;
}

interface TextSegment {
  readonly node: Text;
  readonly start: number;
  readonly end: number;
}

function isIgnoredNode(node: Node, stopAt: HTMLElement): boolean {
  let current: Node | null = node.parentNode;
  while (current && current !== stopAt) {
    if (current instanceof HTMLElement) {
      const tag = current.tagName.toLowerCase();
      if (
        tag === "rt" ||
        tag === "rp" ||
        tag === "sup" ||
        current.getAttribute("data-bubble-ui") === "true" ||
        current.getAttribute("aria-hidden") === "true"
      ) {
        return true;
      }
    }
    current = current.parentNode;
  }
  return false;
}

export function collectProseParagraphs(proseEl: HTMLElement): HTMLElement[] {
  const raw = Array.from(proseEl.querySelectorAll<HTMLElement>(PARAGRAPH_SELECTOR));
  // Keep outermost text blocks so nested `p` inside `blockquote`/`li` do not double-count.
  return raw.filter((el) => {
    if (el.closest('[data-bubble-ui="true"]')) return false;
    let parent = el.parentElement;
    while (parent && parent !== proseEl) {
      if (parent.matches(PARAGRAPH_SELECTOR)) return false;
      parent = parent.parentElement;
    }
    return true;
  });
}

function collectNormalizedSegments(blockEl: HTMLElement): {
  readonly text: string;
  readonly segments: readonly TextSegment[];
} {
  const walker = document.createTreeWalker(blockEl, NodeFilter.SHOW_TEXT);
  const segments: TextSegment[] = [];
  let cursor = 0;
  let current = walker.nextNode();
  while (current) {
    const textNode = current as Text;
    if (!isIgnoredNode(textNode, blockEl) && textNode.data.length > 0) {
      const len = textNode.data.length;
      segments.push({ node: textNode, start: cursor, end: cursor + len });
      cursor += len;
    }
    current = walker.nextNode();
  }
  const text = segments.map((s) => s.node.data).join("");
  return { text, segments };
}

/**
 * Maps an offset inside whitespace-collapsed text back to the raw concatenated segment text.
 */
function buildCollapsedMapping(rawText: string): {
  readonly collapsed: string;
  readonly rawStartByCollapsed: readonly number[];
} {
  let collapsed = "";
  const rawStartByCollapsed: number[] = [];
  let inWs = false;
  for (let i = 0; i < rawText.length; i += 1) {
    const ch = rawText[i] ?? "";
    if (/\s/u.test(ch)) {
      if (!inWs) {
        collapsed += " ";
        rawStartByCollapsed.push(i);
        inWs = true;
      }
    } else {
      collapsed += ch;
      rawStartByCollapsed.push(i);
      inWs = false;
    }
  }
  rawStartByCollapsed.push(rawText.length);
  return { collapsed, rawStartByCollapsed };
}

function locateDomRange(
  blockEl: HTMLElement,
  collapsedStart: number,
  collapsedEnd: number,
): Range | null {
  const { text, segments } = collectNormalizedSegments(blockEl);
  if (segments.length === 0) return null;
  const { rawStartByCollapsed } = buildCollapsedMapping(text);
  const rawStart =
    rawStartByCollapsed[Math.max(0, Math.min(collapsedStart, rawStartByCollapsed.length - 1))] ?? 0;
  const rawEnd =
    rawStartByCollapsed[Math.max(0, Math.min(collapsedEnd, rawStartByCollapsed.length - 1))] ??
    text.length;
  if (rawEnd <= rawStart) return null;

  let startNode: Text | null = null;
  let startLocal = 0;
  let endNode: Text | null = null;
  let endLocal = 0;

  for (const seg of segments) {
    if (!startNode && rawStart >= seg.start && rawStart < seg.end) {
      startNode = seg.node;
      startLocal = rawStart - seg.start;
    }
    if (rawEnd > seg.start && rawEnd <= seg.end) {
      endNode = seg.node;
      endLocal = rawEnd - seg.start;
      break;
    }
  }

  if (!startNode || !endNode) return null;
  const range = new Range();
  range.setStart(startNode, startLocal);
  range.setEnd(endNode, endLocal);
  return range;
}

export function rebindChapterBubbles(
  proseEl: HTMLElement,
  bubbles: readonly MarginBubbleViewDto[],
): ReboundChapterBubbles {
  const paragraphs = collectProseParagraphs(proseEl);
  const paragraphTexts = paragraphs.map((el) =>
    collectNormalizedSegments(el).text.replace(/\s+/gu, " "),
  );

  const chapterNotes: MarginBubbleViewDto[] = [];
  const anchored: ReboundParagraphBubble[] = [];
  const byParagraph = new Map<number, ReboundParagraphBubble[]>();
  const orphaned: MarginBubbleViewDto[] = [];

  for (const bubble of bubbles) {
    if (bubble.isChapterNote) {
      chapterNotes.push(bubble);
      continue;
    }
    const result: TextAnchorResult = rebindTextAnchor(paragraphTexts, bubble.anchor, "bubble");
    if (result.status === "chapter_note") {
      chapterNotes.push(bubble);
    } else if (
      result.status === "exact" ||
      result.status === "context" ||
      result.status === "fuzzy"
    ) {
      const bound: ReboundParagraphBubble = {
        bubble,
        paragraphIndex: result.paragraphIndex,
        start: result.start,
        end: result.end,
        status: result.status,
      };
      anchored.push(bound);
      const bucket = byParagraph.get(result.paragraphIndex);
      if (bucket) bucket.push(bound);
      else byParagraph.set(result.paragraphIndex, [bound]);
    } else {
      orphaned.push(bubble);
    }
  }

  return { paragraphs, chapterNotes, anchored, byParagraph, orphaned };
}

export function clearBubbleQuoteHighlights(): void {
  if (typeof window === "undefined") return;
  const registry = (CSS as unknown as { highlights?: Map<string, Highlight> }).highlights;
  if (!registry) return;
  registry.delete(BUBBLE_QUOTE_HIGHLIGHT);
  registry.delete(BUBBLE_QUOTE_ACTIVE_HIGHLIGHT);
}

export function applyBubbleQuoteHighlights(
  rebound: ReboundChapterBubbles,
  activeBubbleRef: string | null,
): void {
  clearBubbleQuoteHighlights();
  if (typeof window === "undefined" || rebound.anchored.length === 0) return;

  const registry = (CSS as unknown as { highlights?: Map<string, Highlight> }).highlights;
  const HighlightCtor = (globalThis as unknown as { Highlight?: typeof Highlight }).Highlight;
  if (!registry || !HighlightCtor) return;

  const baseRanges: Range[] = [];
  const activeRanges: Range[] = [];

  for (const item of rebound.anchored) {
    const paraEl = rebound.paragraphs[item.paragraphIndex];
    if (!paraEl) continue;
    const range = locateDomRange(paraEl, item.start, item.end);
    if (!range) continue;
    if (activeBubbleRef && item.bubble.bubbleRef === activeBubbleRef) {
      activeRanges.push(range);
    } else {
      baseRanges.push(range);
    }
  }

  if (baseRanges.length > 0) {
    registry.set(BUBBLE_QUOTE_HIGHLIGHT, new HighlightCtor(...baseRanges));
  }
  if (activeRanges.length > 0) {
    registry.set(BUBBLE_QUOTE_ACTIVE_HIGHLIGHT, new HighlightCtor(...activeRanges));
  }
}

const PROSE_SELECTION_MAX_CHARS = 6000;
const BLOCK_ELEMENT_TAGS = new Set([
  "p",
  "div",
  "blockquote",
  "li",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "pre",
  "tr",
  "section",
  "article",
  "figure",
  "figcaption",
  "dt",
  "dd",
  "hr",
]);

function isSelectionInsideIgnoredContainer(node: Node | null, stopAt: HTMLElement): boolean {
  let current: Node | null = node;
  while (current && current !== stopAt) {
    if (current instanceof HTMLElement) {
      const tag = current.tagName.toLowerCase();
      if (
        tag === "button" ||
        tag === "input" ||
        tag === "textarea" ||
        tag === "select" ||
        tag === "summary" ||
        tag === "rt" ||
        tag === "rp" ||
        tag === "sup" ||
        current.getAttribute("data-bubble-ui") === "true" ||
        current.getAttribute("data-selection-float-bar") === "true" ||
        current.getAttribute("aria-hidden") === "true"
      ) {
        return true;
      }
    }
    current = current.parentNode;
  }
  return false;
}

function serializeFragmentToProseText(root: Node, inPre = false): string {
  let out = "";
  for (let child = root.firstChild; child !== null; child = child.nextSibling) {
    if (child.nodeType === Node.TEXT_NODE) {
      const raw = child.nodeValue ?? "";
      if (!raw) continue;
      if (inPre) {
        out += raw.replace(/\r\n?/g, "\n");
      } else {
        out += raw.replace(/[\t\r\n]+/g, " ").replace(/ {2,}/g, " ");
      }
      continue;
    }
    if (child.nodeType !== Node.ELEMENT_NODE) continue;
    const el = child as HTMLElement;
    const tag = el.tagName.toLowerCase();
    if (
      tag === "rt" ||
      tag === "rp" ||
      tag === "sup" ||
      tag === "script" ||
      tag === "style" ||
      tag === "button" ||
      el.getAttribute("data-bubble-ui") === "true" ||
      el.getAttribute("aria-hidden") === "true"
    ) {
      continue;
    }
    if (tag === "br") {
      out += "\n";
      continue;
    }
    if (tag === "hr") {
      out += "\n\n";
      continue;
    }
    const isBlock = BLOCK_ELEMENT_TAGS.has(tag);
    if (isBlock && out.length > 0 && !out.endsWith("\n\n")) {
      out += out.endsWith("\n") ? "\n" : "\n\n";
    }
    out += serializeFragmentToProseText(el, inPre || tag === "pre");
    if (isBlock && out.length > 0 && !out.endsWith("\n\n")) {
      out += out.endsWith("\n") ? "\n" : "\n\n";
    }
  }
  return out;
}

export function extractCleanTextFromRange(range: Range): string {
  const frag = range.cloneContents();
  const raw = serializeFragmentToProseText(frag, false);
  return raw
    .replace(/[ \t]*\n[ \t]*/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Returns true when DOM ranges `a` and `b` have a non-empty intersection.
 * Per W3C DOM `a.compareBoundaryPoints(how, b)`:
 * - `Range.START_TO_END` compares `a.end` against `b.start` (`<= 0` => `a` ends at/before `b` starts).
 * - `Range.END_TO_START` compares `a.start` against `b.end` (`>= 0` => `a` starts at/after `b` ends).
 */
export function rangesOverlap(a: Range, b: Range): boolean {
  if (a.compareBoundaryPoints(Range.START_TO_END, b) <= 0) return false;
  if (a.compareBoundaryPoints(Range.END_TO_START, b) >= 0) return false;
  return true;
}

function clipRangeToContainer(rawRange: Range, container: HTMLElement): Range | null {
  const containerRange = document.createRange();
  containerRange.selectNodeContents(container);
  try {
    if (!rangesOverlap(rawRange, containerRange)) return null;

    const clipped = document.createRange();
    if (rawRange.compareBoundaryPoints(Range.START_TO_START, containerRange) < 0) {
      clipped.setStart(containerRange.startContainer, containerRange.startOffset);
    } else {
      clipped.setStart(rawRange.startContainer, rawRange.startOffset);
    }
    if (rawRange.compareBoundaryPoints(Range.END_TO_END, containerRange) > 0) {
      clipped.setEnd(containerRange.endContainer, containerRange.endOffset);
    } else {
      clipped.setEnd(rawRange.endContainer, rawRange.endOffset);
    }
    return clipped.collapsed ? null : clipped;
  } catch {
    return null;
  }
}

function extractAnchorFromParagraphRange(
  hostEl: HTMLElement,
  paragraphIndex: number,
  clippedRange: Range,
): CapturedSelectionAnchor | null {
  const subRange = clipRangeToContainer(clippedRange, hostEl);
  if (!subRange) return null;

  const { text, segments } = collectNormalizedSegments(hostEl);
  if (segments.length === 0) return null;

  let rawStart = -1;
  let rawEnd = -1;

  for (const seg of segments) {
    const segRange = document.createRange();
    segRange.selectNodeContents(seg.node);
    let overlaps = false;
    try {
      overlaps = rangesOverlap(subRange, segRange);
    } catch {
      continue;
    }
    if (!overlaps) continue;

    const localStart =
      subRange.startContainer === seg.node
        ? Math.max(0, Math.min(subRange.startOffset, seg.node.data.length))
        : 0;
    const localEnd =
      subRange.endContainer === seg.node
        ? Math.max(0, Math.min(subRange.endOffset, seg.node.data.length))
        : seg.node.data.length;

    if (localEnd <= localStart) continue;
    if (rawStart < 0) rawStart = seg.start + localStart;
    rawEnd = seg.start + localEnd;
  }

  if (rawStart < 0 || rawEnd <= rawStart) return null;

  const { collapsed, rawStartByCollapsed } = buildCollapsedMapping(text);
  let collapsedStart = 0;
  let collapsedEnd = collapsed.length;

  for (let i = 0; i < rawStartByCollapsed.length - 1; i += 1) {
    const r = rawStartByCollapsed[i] ?? 0;
    if (r <= rawStart) collapsedStart = i;
    else break;
  }
  for (let i = collapsedStart; i < rawStartByCollapsed.length; i += 1) {
    const r = rawStartByCollapsed[i] ?? text.length;
    if (r >= rawEnd) {
      collapsedEnd = i;
      break;
    }
  }

  // Trim leading/trailing whitespace within collapsed slice while keeping offsets aligned.
  while (collapsedStart < collapsedEnd && /\s/u.test(collapsed[collapsedStart] ?? "")) {
    collapsedStart += 1;
  }
  while (collapsedEnd > collapsedStart && /\s/u.test(collapsed[collapsedEnd - 1] ?? "")) {
    collapsedEnd -= 1;
  }

  const exact = collapsed.slice(collapsedStart, collapsedEnd);
  if (exact.length < 2 || exact.length > 1000) return null;

  return {
    paragraphIndex,
    charOffsetStart: collapsedStart,
    charOffsetEnd: collapsedEnd,
    quoteExact: exact,
    quotePrefix: collapsed.slice(Math.max(0, collapsedStart - 24), collapsedStart),
    quoteSuffix: collapsed.slice(collapsedEnd, collapsedEnd + 24),
  };
}

/**
 * Extracts a live prose selection snapshot from `proseEl` that works seamlessly across:
 * - multi-paragraph selections (preserving `\n\n` paragraph breaks and `<br>` `\n` line breaks),
 * - triple-click selections whose end lands at the next sibling boundary,
 * - prose containing `<rt>`, `<sup>`, `[data-bubble-ui]`, `<div>`, poetry `<br>`, or custom workskin layouts.
 * Also computes a best-effort single-paragraph `bubbleAnchor` on the starting canonical paragraph.
 */
export function extractProseSelection(proseEl: HTMLElement): CapturedProseSelection | null {
  if (typeof window === "undefined") return null;
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;

  const rawRange = selection.getRangeAt(0);
  const clipped = clipRangeToContainer(rawRange, proseEl);
  if (!clipped) return null;

  // Reject selections wholly contained inside interactive or ignored UI controls.
  if (
    isSelectionInsideIgnoredContainer(clipped.startContainer, proseEl) &&
    isSelectionInsideIgnoredContainer(clipped.endContainer, proseEl)
  ) {
    return null;
  }

  const quoteText = extractCleanTextFromRange(clipped);
  const charCount = Array.from(quoteText).length;
  if (charCount < 2 || charCount > PROSE_SELECTION_MAX_CHARS) return null;

  const paragraphs = collectProseParagraphs(proseEl);
  let bubbleAnchor: CapturedSelectionAnchor | null = null;
  let spannedCanonicalCount = 0;

  for (let i = 0; i < paragraphs.length; i += 1) {
    const p = paragraphs[i];
    if (!p) continue;
    const pClip = clipRangeToContainer(clipped, p);
    if (!pClip) continue;
    spannedCanonicalCount += 1;
    if (!bubbleAnchor) {
      bubbleAnchor = extractAnchorFromParagraphRange(p, i, clipped);
    }
  }

  const textParagraphCount = quoteText
    .split(/\n{2,}/u)
    .map((block) => block.trim())
    .filter(Boolean).length;
  const paragraphCount = Math.max(1, textParagraphCount, spannedCanonicalCount);

  return {
    quoteText,
    previewText: quoteText.replace(/\s+/gu, " ").trim(),
    paragraphCount,
    charCount,
    isMultiParagraph: paragraphCount > 1,
    bubbleAnchor,
  };
}

/**
 * Extracts a W3C dual-selector anchor (`paragraphIndex`, `charOffsetStart/End`, `quoteExact`,
 * `quotePrefix <= 24`, `quoteSuffix <= 24`) from the live browser `Selection` inside `proseEl`.
 */
export function extractSelectionAnchor(proseEl: HTMLElement): CapturedSelectionAnchor | null {
  return extractProseSelection(proseEl)?.bubbleAnchor ?? null;
}
