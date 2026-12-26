export interface DiffSegment {
  readonly kind: "equal" | "del" | "ins";
  readonly text: string;
}

/**
 * Tokenizes mixed CJK + Latin prose into deterministic word/ideograph tokens
 * so revision diffs highlight clean CJK characters, Latin words, and punctuation.
 */
function tokenizeForDiff(input: string): string[] {
  const normalized = input.replace(/\r\n?/g, "\n");
  const matches = normalized.match(/[\u4e00-\u9fff\u3400-\u4dbf]|[A-Za-z0-9_]+|\s+|[^\s]/gu);
  return matches ?? [];
}

/**
 * Strips basic HTML tags into readable plain text for word-level revision diffs.
 */
export function htmlToDiffPlainText(html: string): string {
  return html
    .replace(/<\/(p|div|h[1-6]|li|blockquote|details|section|aside)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const MAX_LCS_CELLS = 180_000;

function mergeAdjacent(segments: DiffSegment[]): DiffSegment[] {
  const out: DiffSegment[] = [];
  for (const seg of segments) {
    if (!seg.text) continue;
    const prev = out[out.length - 1];
    if (prev && prev.kind === seg.kind) {
      out[out.length - 1] = { kind: prev.kind, text: prev.text + seg.text };
    } else {
      out.push(seg);
    }
  }
  return out;
}

/**
 * Computes word/CJK-token diff between `before` (snapshot) and `after` (current draft)
 * for dual-encoded `<del class="ps-diff-del">` + `<ins class="ps-diff-ins">` rendering (`04 §3.1`, `D75`).
 * Automatically trims shared prefix/suffix and degrades to line-level LCS on very long texts to keep INP crisp.
 */
export function computeWordDiff(beforeText: string, afterText: string): DiffSegment[] {
  if (beforeText === afterText) {
    return beforeText.length > 0 ? [{ kind: "equal", text: beforeText }] : [];
  }

  const aTokens = tokenizeForDiff(beforeText);
  const bTokens = tokenizeForDiff(afterText);

  let prefix = 0;
  while (
    prefix < aTokens.length &&
    prefix < bTokens.length &&
    aTokens[prefix] === bTokens[prefix]
  ) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < aTokens.length - prefix &&
    suffix < bTokens.length - prefix &&
    aTokens[aTokens.length - 1 - suffix] === bTokens[bTokens.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const aMid = aTokens.slice(prefix, aTokens.length - suffix);
  const bMid = bTokens.slice(prefix, bTokens.length - suffix);

  const headText = aTokens.slice(0, prefix).join("");
  const tailText = suffix > 0 ? aTokens.slice(aTokens.length - suffix).join("") : "";

  const segments: DiffSegment[] = [];
  if (headText) segments.push({ kind: "equal", text: headText });

  if (aMid.length === 0) {
    if (bMid.length > 0) segments.push({ kind: "ins", text: bMid.join("") });
  } else if (bMid.length === 0) {
    segments.push({ kind: "del", text: aMid.join("") });
  } else if (aMid.length * bMid.length <= MAX_LCS_CELLS) {
    segments.push(...lcsDiff(aMid, bMid));
  } else {
    // Line-level fallback for multi-ten-thousand-character chapters
    const aLines = aMid.join("").split(/(\n)/);
    const bLines = bMid.join("").split(/(\n)/);
    if (aLines.length * bLines.length <= MAX_LCS_CELLS) {
      segments.push(...lcsDiff(aLines, bLines));
    } else {
      segments.push({ kind: "del", text: aMid.join("") });
      segments.push({ kind: "ins", text: bMid.join("") });
    }
  }

  if (tailText) segments.push({ kind: "equal", text: tailText });
  return mergeAdjacent(segments);
}

function lcsDiff(a: readonly string[], b: readonly string[]): DiffSegment[] {
  const m = a.length;
  const n = b.length;
  const width = n + 1;
  const dp = new Uint32Array((m + 1) * width);

  for (let i = m - 1; i >= 0; i -= 1) {
    const aItem = a[i];
    const rowOffset = i * width;
    const nextRowOffset = (i + 1) * width;
    for (let j = n - 1; j >= 0; j -= 1) {
      if (aItem === b[j]) {
        dp[rowOffset + j] = (dp[nextRowOffset + j + 1] ?? 0) + 1;
      } else {
        const down = dp[nextRowOffset + j] ?? 0;
        const right = dp[rowOffset + j + 1] ?? 0;
        dp[rowOffset + j] = down >= right ? down : right;
      }
    }
  }

  const out: DiffSegment[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      out.push({ kind: "equal", text: a[i] ?? "" });
      i += 1;
      j += 1;
    } else if ((dp[(i + 1) * width + j] ?? 0) >= (dp[i * width + (j + 1)] ?? 0)) {
      out.push({ kind: "del", text: a[i] ?? "" });
      i += 1;
    } else {
      out.push({ kind: "ins", text: b[j] ?? "" });
      j += 1;
    }
  }
  while (i < m) {
    out.push({ kind: "del", text: a[i] ?? "" });
    i += 1;
  }
  while (j < n) {
    out.push({ kind: "ins", text: b[j] ?? "" });
    j += 1;
  }
  return out;
}
