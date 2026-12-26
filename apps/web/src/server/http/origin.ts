/**
 * CSRF / cross-origin guard for state-changing requests (`01 §4 R5`).
 *
 * Session cookies are `SameSite=Lax`, which already blocks a cross-site POST
 * from carrying `ps_session`. This guard is the explicit second line: it
 * rejects a browser request whose `Origin` / `Sec-Fetch-Site` proves it did not
 * come from this site, before any route handler or gate query runs. Requests
 * without those headers (curl, server-to-server fetch, Vercel cron) are not
 * browsers and stay allowed — their bearer secrets are the authentication.
 */

const SAFE_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD", "OPTIONS"]);

const SAME_SITE_VALUES: ReadonlySet<string> = new Set(["same-origin", "same-site", "none"]);

export interface OriginRequestFacts {
  readonly method: string;
  readonly origin: string | null;
  readonly secFetchSite: string | null;
  readonly protocol: string;
  /** `nextUrl.host` — last-resort Host when a runtime omits the header. */
  readonly urlHost: string | null;
  readonly host: string | null;
  readonly forwardedHost: string | null;
  readonly forwardedProto: string | null;
  /** `PS_ALLOWED_ORIGINS`, comma-separated absolute origins. */
  readonly allowedOrigins: readonly string[];
}

export interface OriginDecision {
  readonly allowed: boolean;
  readonly reason?: string;
}

function firstHeaderValue(value: string | null): string | null {
  if (value === null) return null;
  const first = value.split(",")[0]?.trim() ?? "";
  return first.length > 0 ? first : null;
}

function normalizeOrigin(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  try {
    const url = new URL(trimmed);
    return `${url.protocol}//${url.host}`.toLowerCase();
  } catch {
    return null;
  }
}

export function parseAllowedOrigins(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(",")
    .map((entry) => normalizeOrigin(entry))
    .filter((entry): entry is string => entry !== null);
}

/**
 * Pure decision used by both the proxy and the regression tests.
 *
 * - safe methods pass untouched;
 * - a `Sec-Fetch-Site: cross-site` (or any non same-origin/same-site/none
 *   value) is rejected even when `Origin` is missing;
 * - `Origin: null` (sandboxed iframe / opaque) is rejected;
 * - an `Origin` must match the request's own effective origin or the explicit
 *   allowlist; a missing `Origin` is a non-browser client and passes.
 */
export function evaluateRequestOrigin(facts: OriginRequestFacts): OriginDecision {
  const method = facts.method.toUpperCase();
  if (SAFE_METHODS.has(method)) return { allowed: true };

  const site = facts.secFetchSite?.toLowerCase() ?? null;
  if (site !== null && !SAME_SITE_VALUES.has(site)) {
    return { allowed: false, reason: "sec_fetch_site" };
  }

  if (facts.origin === null) return { allowed: true };
  const candidate = normalizeOrigin(facts.origin);
  if (candidate === null) return { allowed: false, reason: "origin_invalid" };

  for (const allowed of facts.allowedOrigins) {
    if (normalizeOrigin(allowed) === candidate) return { allowed: true };
  }

  const host =
    firstHeaderValue(facts.forwardedHost) ??
    firstHeaderValue(facts.host) ??
    firstHeaderValue(facts.urlHost);
  if (host === null) return { allowed: false, reason: "origin_unverifiable" };
  const proto = firstHeaderValue(facts.forwardedProto) ?? facts.protocol.replace(/:$/, "");
  const selfOrigin = normalizeOrigin(`${proto}://${host}`);
  if (selfOrigin === null) return { allowed: false, reason: "origin_unverifiable" };
  if (selfOrigin === candidate) return { allowed: true };
  return { allowed: false, reason: "origin_mismatch" };
}

export function requestOriginDecision(request: {
  method: string;
  headers: { get(name: string): string | null };
  nextUrl: { protocol: string; host: string };
}): OriginDecision {
  return evaluateRequestOrigin({
    method: request.method,
    origin: request.headers.get("origin"),
    secFetchSite: request.headers.get("sec-fetch-site"),
    protocol: request.nextUrl.protocol,
    urlHost: request.nextUrl.host,
    host: request.headers.get("host"),
    forwardedHost: request.headers.get("x-forwarded-host"),
    forwardedProto: request.headers.get("x-forwarded-proto"),
    allowedOrigins: parseAllowedOrigins(process.env["PS_ALLOWED_ORIGINS"]),
  });
}
