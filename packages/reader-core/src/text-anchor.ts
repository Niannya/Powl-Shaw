import {
  isGraphemeRange,
  isGraphemeBoundary,
  snapGraphemeEnd,
  snapGraphemeStart,
} from "@powlshaw/contracts";

export type TextRole = "noteref" | "footnote" | "decoration";
export type ParagraphToken =
  | { readonly type: "text"; readonly nodeId: string; readonly text: string }
  | {
      readonly type: "element";
      readonly tag: string;
      readonly role?: TextRole;
      readonly children: readonly ParagraphToken[];
    };

export interface Utf16Range {
  readonly startUtf16: number;
  readonly endUtf16: number;
}
/** Paragraph offsets. Each run owns a complete text leaf, starting at local offset zero. */
export interface TextRun extends Utf16Range {
  readonly nodeId: string;
}
/** Offsets relative to a single text leaf. */
export interface DomTextSegment extends Utf16Range {
  readonly nodeId: string;
}

export interface CanonicalParagraph {
  readonly canonicalText: string;
  readonly runs: readonly TextRun[];
  toCanonicalOffset(nodeId: string, localUtf16: number): number | null;
  toDomSegments(range: Utf16Range): DomTextSegment[];
}

function checkSelection(text: string, { startUtf16, endUtf16 }: Utf16Range) {
  if (startUtf16 >= endUtf16 || !isGraphemeRange(text, startUtf16, endUtf16))
    throw new RangeError("Expected a nonempty whole-grapheme selection");
}

export function buildCanonicalParagraph(tokens: readonly ParagraphToken[]): CanonicalParagraph {
  const runs: TextRun[] = [];
  const byNode = new Map<string, TextRun>();
  const parts: string[] = [];
  let offset = 0;
  function visit(token: ParagraphToken) {
    if (token.type === "element") {
      if (token.role || /^(rt|rp)$/i.test(token.tag)) return;
      token.children.forEach(visit);
      return;
    }
    const { nodeId, text } = token;
    if (!text) return;
    if (byNode.has(nodeId)) throw new Error("Duplicate text node ID");
    const run = { nodeId, startUtf16: offset, endUtf16: offset + text.length };
    runs.push(run);
    byNode.set(nodeId, run);
    parts.push(text);
    offset = run.endUtf16;
  }
  tokens.forEach(visit);
  const canonicalText = parts.join("");
  return {
    canonicalText,
    runs,
    toCanonicalOffset(nodeId, localUtf16) {
      const run = byNode.get(nodeId);
      if (!run || !Number.isInteger(localUtf16) || localUtf16 < 0) return null;
      const index = run.startUtf16 + localUtf16;
      return index <= run.endUtf16 && isGraphemeBoundary(canonicalText, index) ? index : null;
    },
    toDomSegments(range) {
      checkSelection(canonicalText, range);
      let lo = 0;
      let hi = runs.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (runs[mid]!.endUtf16 <= range.startUtf16) lo = mid + 1;
        else hi = mid;
      }
      const segments: DomTextSegment[] = [];
      for (let i = lo; i < runs.length; i++) {
        const run = runs[i]!;
        if (run.startUtf16 >= range.endUtf16) break;
        segments.push({
          nodeId: run.nodeId,
          startUtf16: Math.max(range.startUtf16, run.startUtf16) - run.startUtf16,
          endUtf16: Math.min(range.endUtf16, run.endUtf16) - run.startUtf16,
        });
      }
      return segments;
    },
  };
}

export interface AnchorLocation {
  readonly bookId: string;
  readonly contentRevision: number;
  readonly spineId: string;
  readonly paragraphId: string;
}
export interface TextAnchorV3 extends AnchorLocation, Utf16Range {
  readonly normalizationVersion: 3;
  readonly exact: string;
  readonly prefix: string;
  readonly suffix: string;
}

export function createTextAnchorV3(
  { canonicalText: text }: CanonicalParagraph,
  {
    bookId,
    contentRevision,
    spineId,
    paragraphId,
    startUtf16,
    endUtf16,
  }: AnchorLocation & Utf16Range,
): TextAnchorV3 {
  checkSelection(text, { startUtf16, endUtf16 });
  // Keep context bounded to <=32 UTF-16 code units without splitting any grapheme cluster.
  const left = snapGraphemeStart(text, Math.max(0, startUtf16 - 32), startUtf16);
  const right = snapGraphemeEnd(text, Math.min(text.length, endUtf16 + 32), endUtf16);
  return {
    bookId,
    contentRevision,
    spineId,
    paragraphId,
    normalizationVersion: 3,
    startUtf16,
    endUtf16,
    exact: text.slice(startUtf16, endUtf16),
    prefix: text.slice(left, startUtf16),
    suffix: text.slice(endUtf16, right),
  };
}

export type RelocationResult =
  { status: "relocated"; anchor: TextAnchorV3 } | { status: "needs_relocation" };

/** Caller resolves the same logical paragraph in the new edition before rebinding. */
export function relocateTextAnchorV3(
  anchor: TextAnchorV3,
  paragraph: CanonicalParagraph,
  contentRevision = anchor.contentRevision,
): RelocationResult {
  const { canonicalText: text } = paragraph;
  const { exact, prefix, suffix } = anchor;
  const unresolved = { status: "needs_relocation" } as const;
  if (!exact || anchor.normalizationVersion !== 3) return unresolved;
  // A lone surviving occurrence can belong to a different passage.
  let startUtf16 = -1;
  for (let i = text.indexOf(exact); i !== -1; i = text.indexOf(exact, i + 1)) {
    const end = i + exact.length;
    if (text.slice(Math.max(0, i - prefix.length), i) !== prefix || !text.startsWith(suffix, end))
      continue;
    if (!isGraphemeRange(text, i, end)) continue;
    if (startUtf16 !== -1) return unresolved;
    startUtf16 = i;
  }
  if (startUtf16 < 0) return unresolved;
  return {
    status: "relocated",
    anchor: createTextAnchorV3(paragraph, {
      ...anchor,
      contentRevision,
      startUtf16,
      endUtf16: startUtf16 + exact.length,
    }),
  };
}
