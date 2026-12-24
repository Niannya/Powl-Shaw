import { isGraphemeRange } from "../mobile/text-locator.ts";

export const WANDER_TEXT_VERSION = 1;
export const WANDER_TEXT_FORMAT = "wander-text-v1";

const BLOCK_BREAK = "\u0000";
const BLOCK_END_TAG =
  /<\/(?:p|div|section|article|blockquote|li|ul|ol|h[1-6]|pre|table|thead|tbody|tr|td|th)\s*>/giu;

// Input is sanitized work HTML. Entity order and spaces around inline tags are
// part of the persisted v1 coordinates. Do not normalize Unicode here.
export function plainText(html: string): string {
  return html
    .replace(/<[^>]*>/gu, " ")
    .replace(/&nbsp;/gu, " ")
    .replace(/&lt;/gu, "<")
    .replace(/&gt;/gu, ">")
    .replace(/&quot;/gu, '"')
    .replace(/&#39;/gu, "'")
    .replace(/&amp;/gu, "&")
    .replace(/\s+/gu, " ")
    .trim();
}

export function extractQuoteParagraphs(html: string): string[] {
  const marked = html.replace(BLOCK_END_TAG, BLOCK_BREAK).replace(/<br\s*\/?>/giu, BLOCK_BREAK);
  return plainText(marked)
    .split(BLOCK_BREAK)
    .map((p) => p.trim())
    .filter(Boolean);
}

// Reject misaligned references instead of widening them to a different quote.
export function resolveWanderQuote(
  html: string,
  ref: { textVersion: number; paragraphIndex: number; offsetStart: number; offsetEnd: number },
): string | null {
  const { textVersion, paragraphIndex, offsetStart: start, offsetEnd: end } = ref;
  if (
    textVersion !== WANDER_TEXT_VERSION ||
    !Number.isSafeInteger(paragraphIndex) ||
    paragraphIndex < 0 ||
    end <= start ||
    end - start > 280
  )
    return null;
  const paragraph = extractQuoteParagraphs(html)[paragraphIndex];
  if (!paragraph || !isGraphemeRange(paragraph, start, end)) return null;
  const quote = paragraph.slice(start, end);
  return Array.from(quote).length <= 140 ? quote : null;
}
