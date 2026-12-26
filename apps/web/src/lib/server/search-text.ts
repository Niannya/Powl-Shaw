/**
 * 01 §5.5 / 09 §2.4 — one canonical plain-text policy for the search index.
 *
 * `search_documents.plain_excerpt_text`, the FTS body columns and the guest
 * LIKE fallback must all be built from the same visible text: the operator
 * reading view minus sidenotes/fold/details (the contract's `extractVisibleText`
 * "count" mode). Importers, the cron reindex, the reveal drain and the
 * migration verifier all read this module; no caller may hand-roll tag
 * stripping or truncate the excerpt with `String#slice`.
 *
 * This is the single deep import of `packages/contracts/src/algorithms/word-count.ts`
 * (its `extractVisibleText` is not yet re-exported from the contracts root);
 * `server/reviews/queries.ts` re-exports it for the server tree, and both the
 * scripts and the tests import it from here.
 */
import { extractVisibleText } from "@powlshaw/contracts";

/** Canonical excerpt ceiling for `search_documents.plain_excerpt_text`. */
export const SEARCH_EXCERPT_MAX_CHARS = 200;

export { extractVisibleText };

/** Visible body text of stored HTML, in the same policy as the review excerpt. */
export function searchBodyText(html: string): string {
  return extractVisibleText(html, "count");
}

/**
 * Canonical excerpt: whitespace collapsed, then clipped by Unicode code points
 * so a surrogate pair is never cut in half.
 */
export function buildSearchExcerpt(
  plainText: string,
  maxChars: number = SEARCH_EXCERPT_MAX_CHARS,
): string {
  const collapsed = plainText.replace(/\s+/gu, " ").trim();
  const chars = Array.from(collapsed);
  return chars.length <= maxChars ? collapsed : chars.slice(0, maxChars).join("");
}
