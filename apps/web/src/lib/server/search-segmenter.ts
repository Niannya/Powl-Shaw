/**
 * 01 §5.5 — dual-column preserving segmenter.
 * Segmented tokens keep reading order; bigram tokens never cross a sentence
 * boundary because every boundary is marked with the literal sentinel "_s_".
 */
export const SENTENCE_SENTINEL = "_s_";
export const SEGMENTER_LOCALE = "zh-Hans";

const wordSegmenter = new Intl.Segmenter(SEGMENTER_LOCALE, { granularity: "word" });
const SENTENCE_BREAK = /[。！？!?；;\n\r]+/u;
const WORD_LIKE = /[\p{L}\p{N}]/u;

export function hasSegmenterSupport(): boolean {
  return typeof Intl !== "undefined" && typeof Intl.Segmenter === "function";
}

export function splitSentences(text: string): string[] {
  return text
    .split(SENTENCE_BREAK)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 0);
}

const SINGLE_CJK = /^[\u3400-\u9fff\uf900-\ufaff]$/u;

/** Intl.Segmenter may split a two-character CJK word; re-pair such runs. */
function mergeSingleCjkChars(tokens: string[]): string[] {
  const merged: string[] = [];
  let buffer = "";
  const flush = (): void => {
    if (buffer.length > 0) {
      merged.push(buffer);
      buffer = "";
    }
  };
  for (const token of tokens) {
    if (SINGLE_CJK.test(token)) {
      buffer += token;
      if (buffer.length === 2) flush();
      continue;
    }
    flush();
    merged.push(token);
  }
  flush();
  return merged;
}

export function segmentWords(text: string): string[] {
  const tokens: string[] = [];
  for (const part of wordSegmenter.segment(text.normalize("NFKC"))) {
    const token = part.segment.trim();
    if (token.length === 0 || !WORD_LIKE.test(token)) continue;
    tokens.push(token.toLowerCase());
  }
  return mergeSingleCjkChars(tokens);
}

/** Ordered word tokens for one sentence, space separated. */
export function sentenceSegTokens(sentence: string): string {
  return segmentWords(sentence).join(" ");
}

/** Splits one sentence into runs of adjacent word-like characters. */
function wordRuns(sentence: string): string[][] {
  const runs: string[][] = [];
  let current: string[] = [];
  for (const char of Array.from(sentence.normalize("NFKC").toLowerCase())) {
    if (WORD_LIKE.test(char)) {
      current.push(char);
      continue;
    }
    if (current.length > 0) {
      runs.push(current);
      current = [];
    }
  }
  if (current.length > 0) runs.push(current);
  return runs;
}

/**
 * Ordered bigrams for one sentence; never spans a sentence boundary or a
 * punctuation/space gap. Runs are joined with the same `_s_` token the index
 * uses between sentences, so `你好，世界` stores `你好 _s_ 世界` and the
 * pseudo-bigram `好世` can never match.
 */
export function sentenceBigramTokens(sentence: string): string {
  const groups: string[] = [];
  for (const run of wordRuns(sentence)) {
    if (run.length < 2) {
      groups.push(run.join(""));
      continue;
    }
    const bigrams: string[] = [];
    for (let index = 0; index < run.length - 1; index += 1) {
      bigrams.push(`${run[index]}${run[index + 1]}`);
    }
    groups.push(bigrams.join(" "));
  }
  return groups.join(` ${SENTENCE_SENTINEL} `);
}

export interface SegmentedColumns {
  segTokens: string;
  bigramTokens: string;
}

/** Builds the two columns for a title or body field. */
export function buildSegmentedColumns(text: string): SegmentedColumns {
  const sentences = splitSentences(text);
  if (sentences.length === 0) {
    return { segTokens: "", bigramTokens: "" };
  }
  return {
    segTokens: sentences.map(sentenceSegTokens).join(` ${SENTENCE_SENTINEL} `),
    bigramTokens: sentences.map(sentenceBigramTokens).join(` ${SENTENCE_SENTINEL} `),
  };
}

/** FTS5 string literal: double every quote then wrap in quotes. */
export function quoteFtsToken(token: string): string {
  return `"${token.replaceAll('"', '""')}"`;
}

/**
 * Escapes user input into a safe FTS5 MATCH expression (OR over word tokens).
 * Never interpolate raw input into SQL.
 */
export function buildMatchQuery(raw: string): string {
  const words = segmentWords(raw);
  if (words.length === 0) {
    return quoteFtsToken("");
  }
  const unique = [...new Set(words)];
  return unique.map(quoteFtsToken).join(" OR ");
}
