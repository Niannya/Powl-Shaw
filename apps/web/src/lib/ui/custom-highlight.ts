/**
 * CSS Custom Highlight API helper for Review Citations (`06 §4 R1`, `modern-web-guidance` `highlight-text-ranges`).
 *
 * Strictly zero DOM mutation (`TreeWalker` + `Range` + `CSS.highlights.set("ps-citation", ...)`).
 * Falls back cleanly to a non-destructive CSS class indicator on the matching paragraph element when
 * `CSS.highlights` is unavailable in older engines.
 */

export const CITATION_HIGHLIGHT_NAME = "ps-citation";

export interface CitationRangeAnchor {
  readonly quotedExcerpt: string;
  readonly quotePrefix?: string;
  readonly quoteSuffix?: string;
  readonly targetParagraphIndex?: number;
}

interface TextSegment {
  readonly node: Text;
  readonly start: number;
  readonly end: number;
}

function collectTextSegments(root: HTMLElement): { fullText: string; segments: TextSegment[] } {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const segments: TextSegment[] = [];
  let cursor = 0;
  let current = walker.nextNode();
  while (current) {
    const textNode = current as Text;
    const len = textNode.data.length;
    if (len > 0) {
      segments.push({ node: textNode, start: cursor, end: cursor + len });
      cursor += len;
    }
    current = walker.nextNode();
  }
  const fullText = segments.map((seg) => seg.node.data).join("");
  return { fullText, segments };
}

function locateRangeInSegments(
  segments: readonly TextSegment[],
  startOffset: number,
  endOffset: number,
): Range | null {
  let startNode: Text | null = null;
  let startLocal = 0;
  let endNode: Text | null = null;
  let endLocal = 0;

  for (const seg of segments) {
    if (!startNode && startOffset >= seg.start && startOffset < seg.end) {
      startNode = seg.node;
      startLocal = startOffset - seg.start;
    }
    if (endOffset > seg.start && endOffset <= seg.end) {
      endNode = seg.node;
      endLocal = endOffset - seg.start;
      break;
    }
  }

  if (!startNode || !endNode) return null;
  const range = new Range();
  range.setStart(startNode, startLocal);
  range.setEnd(endNode, endLocal);
  return range;
}

/**
 * Three-tier anchor match:
 * 1. Exact `prefix + exact + suffix` match inside target container
 * 2. Exact `quotedExcerpt` match inside preferred paragraph (if present) or container
 * 3. Normalized whitespace prefix match (first 18 chars) when punctuation/newlines shifted
 */
function findAnchorOffset(
  fullText: string,
  anchor: CitationRangeAnchor,
): { start: number; end: number } | null {
  const exact = anchor.quotedExcerpt.trim();
  if (!exact) return null;

  const prefix = (anchor.quotePrefix ?? "").trim();
  const suffix = (anchor.quoteSuffix ?? "").trim();
  if (prefix || suffix) {
    const composite = `${prefix}${exact}${suffix}`;
    const compIdx = fullText.indexOf(composite);
    if (compIdx !== -1) {
      const start = compIdx + prefix.length;
      return { start, end: start + exact.length };
    }
  }

  const directIdx = fullText.indexOf(exact);
  if (directIdx !== -1) {
    return { start: directIdx, end: directIdx + exact.length };
  }

  const probe = Array.from(exact).slice(0, 18).join("");
  if (probe.length >= 4) {
    const probeIdx = fullText.indexOf(probe);
    if (probeIdx !== -1) {
      return {
        start: probeIdx,
        end: Math.min(fullText.length, probeIdx + exact.length),
      };
    }
  }

  return null;
}

export function clearCitationHighlights(scope?: HTMLElement | null): void {
  if (typeof window === "undefined") return;
  const registry = (CSS as unknown as { highlights?: Map<string, Highlight> }).highlights;
  if (registry) {
    registry.delete(CITATION_HIGHLIGHT_NAME);
  }
  const root = scope ?? document;
  const marked = root.querySelectorAll<HTMLElement>(".ps-citation-fallback-focus");
  for (const el of marked) {
    el.classList.remove("ps-citation-fallback-focus");
  }
}

/**
 * Applies read-only `::highlight(ps-citation)` ranges inside `container` with zero DOM mutation.
 * Returns the number of matched ranges and the first matched element for smooth scrolling.
 */
export function applyCitationHighlights(
  container: HTMLElement,
  anchors: readonly CitationRangeAnchor[],
): { matchedCount: number; firstTargetElement: HTMLElement | null } {
  clearCitationHighlights(container);
  if (typeof window === "undefined" || anchors.length === 0) {
    return { matchedCount: 0, firstTargetElement: null };
  }

  const paragraphs = Array.from(container.querySelectorAll<HTMLElement>("p, blockquote, li"));
  const ranges: Range[] = [];
  let firstTargetElement: HTMLElement | null = null;

  for (const anchor of anchors) {
    const targetPara =
      typeof anchor.targetParagraphIndex === "number" &&
      anchor.targetParagraphIndex >= 0 &&
      anchor.targetParagraphIndex < paragraphs.length
        ? (paragraphs[anchor.targetParagraphIndex] ?? null)
        : null;

    let range: Range | null = null;
    if (targetPara) {
      const { fullText, segments } = collectTextSegments(targetPara);
      const offset = findAnchorOffset(fullText, anchor);
      if (offset) {
        range = locateRangeInSegments(segments, offset.start, offset.end);
        if (range && !firstTargetElement) {
          firstTargetElement = targetPara;
        }
      }
    }

    if (!range) {
      const { fullText, segments } = collectTextSegments(container);
      const offset = findAnchorOffset(fullText, anchor);
      if (offset) {
        range = locateRangeInSegments(segments, offset.start, offset.end);
        if (range && !firstTargetElement) {
          const parentEl =
            range.startContainer.nodeType === Node.TEXT_NODE
              ? range.startContainer.parentElement
              : (range.startContainer as HTMLElement);
          firstTargetElement = parentEl;
        }
      }
    }

    if (range) {
      ranges.push(range);
    } else if (targetPara) {
      firstTargetElement ??= targetPara;
    }
  }

  const registry = (CSS as unknown as { highlights?: Map<string, Highlight> }).highlights;
  const HighlightCtor = (globalThis as unknown as { Highlight?: typeof Highlight }).Highlight;

  if (registry && HighlightCtor && ranges.length > 0) {
    const highlight = new HighlightCtor(...ranges);
    registry.set(CITATION_HIGHLIGHT_NAME, highlight);
  } else if (firstTargetElement) {
    firstTargetElement.classList.add("ps-citation-fallback-focus");
  }

  return { matchedCount: ranges.length, firstTargetElement };
}

/**
 * Extracts a normalized citation anchor from the active browser `Selection` inside a review body element.
 */
export function extractSelectionCitation(reviewBodyEl: HTMLElement): {
  readonly quotedExcerpt: string;
  readonly quotePrefix: string;
  readonly quoteSuffix: string;
  readonly targetParagraphIndex: number;
} | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!reviewBodyEl.contains(range.commonAncestorContainer)) return null;

  const exact = selection.toString().replace(/\s+/g, " ").trim();
  if (exact.length < 2 || exact.length > 1000) return null;

  const paragraphs = Array.from(reviewBodyEl.querySelectorAll<HTMLElement>("p, blockquote, li"));
  let targetParagraphIndex = 0;
  let hostText = reviewBodyEl.textContent ?? "";

  for (let i = 0; i < paragraphs.length; i += 1) {
    const p = paragraphs[i];
    if (p && p.contains(range.startContainer)) {
      targetParagraphIndex = i;
      hostText = p.textContent ?? hostText;
      break;
    }
  }

  const normalizedHost = hostText.replace(/\s+/g, " ");
  const pos = normalizedHost.indexOf(exact);
  const quotePrefix = pos > 0 ? normalizedHost.slice(Math.max(0, pos - 24), pos) : "";
  const quoteSuffix =
    pos >= 0 ? normalizedHost.slice(pos + exact.length, pos + exact.length + 24) : "";

  return {
    quotedExcerpt: exact,
    quotePrefix,
    quoteSuffix,
    targetParagraphIndex,
  };
}
