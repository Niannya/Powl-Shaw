/**
 * Shared display-name & visible-text validation utilities.
 *
 * JavaScript's `String.prototype.trim()` strips Unicode `White_Space`, but leaves
 * invisible fillers (e.g. U+3164 Hangul Filler, U+2800 Braille Pattern Blank),
 * zero-width characters (U+200B, U+2060), and bidi control characters intact.
 * These helpers block blank/spoofed identifiers while still permitting normal
 * spaces inside names and legitimate emoji sequences (e.g. variation selectors / ZWJ).
 */

/** Disallowed control, bidi-spoofing, and invisible filler code points in names/identifiers. */
export const DISALLOWED_NAME_CHAR_RE =
  /[\p{Cc}\p{Cs}\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B\u200C\u200E\u200F\u202A-\u202E\u2060-\u2069\u2800\u3164\uFEFF\uFFA0]/u;

/** Characters that contribute no visible glyph on their own (whitespace + format/filler/variation). */
export const NON_VISIBLE_CHAR_RE =
  /[\s\p{Cc}\p{Cf}\p{Cs}\u00AD\u034F\u115F\u1160\u17B4\u17B5\u180E\u2800\u3164\uFE00-\uFE0F\uFEFF\uFFA0\u{E0100}-\u{E01EF}]/gu;

/** Returns true when `value` contains at least one visible non-whitespace character. */
export function hasVisibleText(value: string): boolean {
  return value.replace(NON_VISIBLE_CHAR_RE, "").length > 0;
}

/**
 * Validates a human-facing identifier (pen name, nickname, free-signature judge name).
 * Rejects whitespace-only, invisible-filler-only, control, zero-width, and bidi override chars.
 */
export function isValidDisplayName(value: string, maxCodePoints: number): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0) return false;
  if (Array.from(trimmed).length > maxCodePoints) return false;
  if (DISALLOWED_NAME_CHAR_RE.test(trimmed)) return false;
  return hasVisibleText(trimmed);
}

/**
 * Returns a safe, visible label when rendering historical/stored names that might
 * consist solely of invisible filler characters (e.g. U+3164).
 */
export function formatVisibleDisplayName(
  value: string | null | undefined,
  fallback = "空白署名",
): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  if (!hasVisibleText(trimmed)) return fallback;
  return trimmed;
}
