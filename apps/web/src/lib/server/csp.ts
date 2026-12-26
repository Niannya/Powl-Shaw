import { createHash, randomUUID } from "node:crypto";
import { PROLOGUE_EPIGRAPH_INIT_SCRIPT, THEME_INIT_SCRIPT } from "@powlshaw/contracts";

/**
 * Production CSP for dynamically rendered HTML.
 *
 * Next 16's `cacheComponents` prerenders a static shell at build time and
 * streams per-request Flight/Turbopack payloads for dynamic holes. The static
 * shell cannot carry a per-request nonce, so its inline scripts stay authorized
 * by the build-time `'sha256-...'` allowlist. Routes that Next may serve from a
 * shared cache (prerendered pages, ISR, PPR shells) must therefore receive the
 * hash-only header and never a nonce. Only HTML document navigations to routes
 * that are not in the frozen prerendered-route list get `'nonce-...'`, and the
 * proxy marks those responses `private, no-store` so a nonce can never be
 * shared between requests.
 *
 * Every template token below is rewritten inside the compiled proxy chunk by
 * `apps/web/scripts/phase0-csp.mjs`. The non-script directives are frozen at
 * build time too, so the runtime never re-reads `R2_ENDPOINT` (or any other
 * environment) to build the policy. If the tokens are still present (dev, a
 * plain `next build`, unit tests) no nonce CSP is emitted at all, so a raw
 * placeholder token can never reach a browser.
 */
export const PHASE0_CSP_SCRIPT_SRC_PLACEHOLDER = "__PHASE0_CSP_SCRIPT_SRC__";
export const PHASE0_CSP_POLICY_PREFIX_PLACEHOLDER = "__PHASE0_CSP_POLICY_PREFIX__";
export const PHASE0_CSP_POLICY_REST_PLACEHOLDER = "__PHASE0_CSP_POLICY_REST__";
export const PHASE0_CSP_PRERENDERED_ROUTES_PLACEHOLDER = "__PHASE0_CSP_PRERENDERED_ROUTES__";

export const PHASE0_CSP_SCRIPT_SRC = "script-src 'self' __PHASE0_CSP_SCRIPT_SRC__";
/** `default-src 'self'; ` — everything before `script-src` in next.config. */
export const PHASE0_CSP_POLICY_PREFIX = "__PHASE0_CSP_POLICY_PREFIX__";
/** `; style-src ...` — everything after `script-src` in next.config. */
export const PHASE0_CSP_POLICY_REST = "__PHASE0_CSP_POLICY_REST__";
/** Comma-separated prerendered route paths, e.g. `/home,/about`. */
export const PHASE0_CSP_PRERENDERED_ROUTES = "__PHASE0_CSP_PRERENDERED_ROUTES__";

/** `'self'` plus zero or more sorted build-time script hashes, nothing else. */
const HASHED_SCRIPT_SRC = /^script-src 'self'(?: 'sha256-[A-Za-z0-9+/]{43}=')*$/;
const POLICY_PREFIX = /^[A-Za-z0-9-]+(?: [^;]*)?; $/;
const POLICY_REST = /^(?:; [A-Za-z0-9-]+(?: [^;]*)?)+$/;
const PLACEHOLDER_TOKEN = /__PHASE0_CSP_[A-Z_]+__/;
/** Next's own parser accepts `[A-Za-z0-9+/_-]+={0,2}`; keep a sane entropy floor. */
const NONCE_VALUE = /^[A-Za-z0-9+/_-]{22,128}={0,2}$/;

export interface CspRequestView {
  method: string;
  pathname: string;
  /** Raw `?a=b` query string; the Node proxy runtime never sees RSC headers. */
  search?: string;
  headers: { get(name: string): string | null };
}

export interface CspTemplate {
  policyPrefix: string;
  scriptSrc: string;
  policyRest: string;
  prerenderedRoutes: readonly string[];
}

export function parsePrerenderedRoutes(raw: string): readonly string[] {
  const value = raw.trim();
  if (!value || PLACEHOLDER_TOKEN.test(value)) return [];
  return value
    .split(",")
    .map((route) => route.trim())
    .filter(Boolean);
}

/**
 * Exported as a mutable object on purpose: the build step rewrites the string
 * tokens in the compiled chunk, and tests replace the fields to exercise a
 * finalized build without a full `next build`.
 */
export const PHASE0_CSP_TEMPLATE: CspTemplate = {
  policyPrefix: PHASE0_CSP_POLICY_PREFIX,
  scriptSrc: PHASE0_CSP_SCRIPT_SRC,
  policyRest: PHASE0_CSP_POLICY_REST,
  prerenderedRoutes: parsePrerenderedRoutes(PHASE0_CSP_PRERENDERED_ROUTES),
};

export function isCspTemplateResolved(template: CspTemplate): boolean {
  // `parsePrerenderedRoutes` collapses a surviving routes placeholder to an
  // empty list, and a finalized build always has at least one complete route
  // (plus `/feed.xml`), so an empty list means the token was never replaced.
  // Without this check a chunk whose three policy tokens were patched but whose
  // routes token survived would look "resolved" and mint nonces for on-demand
  // static pages again.
  return (
    !PLACEHOLDER_TOKEN.test(template.policyPrefix) &&
    !PLACEHOLDER_TOKEN.test(template.scriptSrc) &&
    !PLACEHOLDER_TOKEN.test(template.policyRest) &&
    template.prerenderedRoutes.length > 0
  );
}

function normalizePathname(pathname: string): string {
  const value = pathname.startsWith("/") ? pathname : "/" + pathname;
  if (value.length > 1 && value.endsWith("/")) return value.slice(0, -1);
  return value;
}

/** Exact, normalized lookup in the frozen prerendered-route list. */
export function isPrerenderedRoute(
  pathname: string,
  routes: readonly string[] = PHASE0_CSP_TEMPLATE.prerenderedRoutes,
): boolean {
  const normalized = normalizePathname(pathname);
  return routes.some((route) => normalizePathname(route) === normalized);
}

function assertTemplatePolicy(template: CspTemplate, scriptSrc: string): void {
  if (!isCspTemplateResolved(template)) {
    throw new Error("Unpatched Phase 0 CSP template");
  }
  if (!HASHED_SCRIPT_SRC.test(scriptSrc)) {
    throw new Error("Invalid Phase 0 CSP script-src template");
  }
  for (const part of [template.policyPrefix, template.policyRest]) {
    if (PLACEHOLDER_TOKEN.test(part) || /script-src|nonce-/.test(part)) {
      throw new Error("Invalid Phase 0 CSP policy template");
    }
  }
  if (!POLICY_PREFIX.test(template.policyPrefix) || !POLICY_REST.test(template.policyRest)) {
    throw new Error("Invalid Phase 0 CSP policy template");
  }
}

/** Exact CSP hash source form, identical to the finalizer's shape. */
function stableScriptHash(source: string): string {
  return "'sha256-" + createHash("sha256").update(source, "utf8").digest("base64") + "'";
}

/**
 * Inline scripts frozen in `packages/contracts` and rendered by UI-owned markup on
 * per-request nonce documents. CSP allows mixing hashes and nonces in `script-src`,
 * so these keep the contract's "authorized by exact SHA-256" guarantee without
 * core editing UI markup to thread a nonce prop (e.g. `/`'s pre-paint epigraph
 * selector). The hash is derived from the frozen source at module load, never
 * from request data, so it is identical in every deploy and cannot authorize a
 * script the contract did not freeze.
 */
export const PHASE0_CSP_STABLE_INLINE_SCRIPT_HASHES: readonly string[] = Object.freeze([
  stableScriptHash(THEME_INIT_SCRIPT),
  stableScriptHash(PROLOGUE_EPIGRAPH_INIT_SCRIPT),
]);

/**
 * Same directives as the production CSP in `apps/web/next.config.ts`, except
 * that script-src combines the frozen build-time hashes, the stable contract
 * hashes and `'nonce-<nonce>'`.
 * `'strict-dynamic'` is deliberately absent: it would ignore the hashes and
 * block the prerendered static shell. `'unsafe-inline'` never enters script-src.
 * The non-script directives come from the build-time template, not from the
 * request-time environment.
 */
export function buildCspPolicy(nonce: string, template: CspTemplate = PHASE0_CSP_TEMPLATE): string {
  if (!NONCE_VALUE.test(nonce)) throw new Error("Invalid CSP nonce");
  const scriptSrc = template.scriptSrc.trim();
  assertTemplatePolicy(template, scriptSrc);
  const stable = PHASE0_CSP_STABLE_INLINE_SCRIPT_HASHES.join(" ");
  return (
    template.policyPrefix +
    scriptSrc +
    (stable.length > 0 ? " " + stable : "") +
    " 'nonce-" +
    nonce +
    "'" +
    template.policyRest
  );
}

/** Base64 of a random UUID, exactly what Next's nonce parser expects. */
export function createCspNonce(): string {
  return Buffer.from(randomUUID()).toString("base64");
}

function isHtmlNavigation(request: CspRequestView): boolean {
  const { pathname } = request;
  if (normalizePathname(pathname) === "/feed.xml") return false;
  const accept = request.headers.get("accept");
  // A real RSC/prefetch fetch asks for `text/x-component`; it is data, not a document.
  if (accept && /text\/x-component/i.test(accept)) return false;
  // `Sec-Fetch-Dest: document` is the browser's own navigation signal, used when
  // Accept is missing or generic (`*/*`) but the request is still a document load.
  const destination = request.headers.get("sec-fetch-dest")?.trim().toLowerCase();
  if (destination === "document") return true;
  return Boolean(accept && /text\/html/i.test(accept));
}

/**
 * Only production HTML document navigations to routes Next cannot serve from a
 * shared cache get the per-request nonce. Prerendered/ISR/PPR routes keep the
 * hash-only header so their cached body never disagrees with a fresh nonce.
 * Dev keeps the frozen build-time header, and API/RSC/prefetch/mutating
 * requests must not pay for (or be pinned by) a document CSP.
 *
 * The Node proxy runtime strips the flight headers (`rsc`,
 * `next-router-prefetch`, ...) before invoking the proxy, so a real RSC or
 * client prefetch reaches us as a plain GET. Keep the header checks for
 * runtimes/matchers where they are visible; the response is `private, no-store`
 * anyway, so an inert nonce on such a request can never be shared.
 */
export function shouldApplyHtmlNonceCsp(
  request: CspRequestView,
  template: CspTemplate = PHASE0_CSP_TEMPLATE,
  nodeEnv: string | undefined = process.env.NODE_ENV,
): boolean {
  if (nodeEnv !== "production") return false;
  if (!isCspTemplateResolved(template)) return false;
  const method = request.method.toUpperCase();
  if (method !== "GET" && method !== "HEAD") return false;
  const { pathname } = request;
  if (pathname === "/api" || pathname.startsWith("/api/")) return false;
  if (!isHtmlNavigation(request)) return false;
  if (new URLSearchParams(request.search ?? "").has("_rsc")) return false;
  const headers = request.headers;
  if (headers.get("rsc") !== null) return false;
  if (headers.get("next-router-prefetch") !== null) return false;
  const purpose = headers.get("purpose");
  if (purpose && purpose.split(",").some((value) => value.trim().toLowerCase() === "prefetch")) {
    return false;
  }
  if (isPrerenderedRoute(pathname, template.prerenderedRoutes)) return false;
  return true;
}
