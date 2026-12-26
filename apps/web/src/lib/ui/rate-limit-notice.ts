import { formatSiteCopy, P2_UI_COPY, SITE_COPY } from "@/config/site-copy";

/**
 * Normalizes an arbitrary `retryAfterSeconds` value to a positive integer ceiling, or `null`.
 */
export function normalizeRetryAfterSeconds(raw: unknown): number | null {
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw > 0 ? Math.ceil(raw) : null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed.length === 0) return null;
    if (/^\d+$/.test(trimmed)) {
      const parsed = Number.parseInt(trimmed, 10);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
    }
    const parsedDate = Date.parse(trimmed);
    if (Number.isFinite(parsedDate)) {
      const deltaSeconds = Math.ceil((parsedDate - Date.now()) / 1000);
      return deltaSeconds > 0 ? deltaSeconds : null;
    }
  }
  return null;
}

/**
 * Extracts wait seconds from either HTTP `Retry-After` headers or JSON `{ retryAfterSeconds }`.
 */
export function parseRetryAfterSeconds(response: Response, payload?: unknown): number | null {
  const fromHeader = normalizeRetryAfterSeconds(response.headers.get("retry-after"));
  if (fromHeader !== null) return fromHeader;
  if (typeof payload === "object" && payload !== null && "retryAfterSeconds" in payload) {
    return normalizeRetryAfterSeconds(
      (payload as { readonly retryAfterSeconds?: unknown }).retryAfterSeconds,
    );
  }
  return null;
}

/**
 * Formats a user-facing wait message that surfaces `retryAfterSeconds` when available
 * instead of silently swallowing 429 details.
 */
export function formatRetryAfterMessage(
  seconds: number | null | undefined,
  template: string = P2_UI_COPY.auth.errorRetryAfterTemplate,
): string {
  const normalized = normalizeRetryAfterSeconds(seconds);
  if (normalized !== null) {
    return formatSiteCopy(template, { seconds: normalized });
  }
  return SITE_COPY.errors.rateLimited;
}
