import { NextResponse, type NextRequest } from "next/server";
import { getDatabase } from "../../../packages/db/src/client";
import { evaluateGate, type ProxyDecision } from "./server/proxy/gate";
import {
  isRetiredLabSubpath,
  isRetiredLoreMediaPath,
  resolveV6StaticRedirect,
} from "./server/proxy/v6-redirects";
import {
  INTERNAL_REWRITE_HEADER,
  applyNoindex,
  applyPrivateNoStore,
  clearedSessionCookies,
  readRequestCookie,
  stripInternalHeaders,
  verifyInternalRewrite,
} from "./server/proxy/internal-signature";
import { buildCspPolicy, createCspNonce, shouldApplyHtmlNonceCsp } from "./lib/server/csp";
import { createForbiddenResponse } from "./server/http/forbidden-response";
import { requestOriginDecision } from "./server/http/origin";

export const SESSION_COOKIE_NAME = "ps_session";

function internalSecret(): string | null {
  const configured = process.env.INTERNAL_REWRITE_SECRET;
  if (configured && configured.length > 0) return configured;
  if (process.env.NODE_ENV !== "production") return "powlshaw-dev-internal-rewrite-secret";
  return null;
}

function plain(status: number, headers?: Record<string, string>): NextResponse {
  return new NextResponse(null, headers ? { status, headers } : { status });
}

function applyDecisionHeaders(response: NextResponse, decision: ProxyDecision): void {
  if (decision.privateNoStore) applyPrivateNoStore(response.headers);
  if ("noindex" in decision && decision.noindex) applyNoindex(response.headers);
  if (decision.clearCookies) {
    // Mirror `secureCookies()`: production never downgrades, and a local
    // `PS_SECURE_COOKIES=1` keeps the cleared cookie attributes in step with
    // the issued one.
    const secure =
      process.env.NODE_ENV === "production" || process.env["PS_SECURE_COOKIES"] === "1";
    for (const { name, ...options } of clearedSessionCookies(secure)) {
      response.cookies.set(name, "", options);
    }
  }
  response.headers.set("x-ps-gate", "1");
}

const SPECIMEN_WHEEL_EDITION_PATH = /^\/specimen\/wheel\/([^/]+)\/?$/;

/**
 * `(editorial)/specimen/wheel/[edition]` clamps any edition to 1..10 and the
 * build only prerenders `/specimen/wheel/1` … `/specimen/wheel/10`. Next 16.4
 * treats the other editions as on-demand static (dynamicRoutes with a null
 * fallback), so its internal route cache can replay a body rendered for an
 * earlier request — with that request's nonce and runtime Flight scripts that
 * the build-time hash allowlist cannot cover. Rewriting to the canonical
 * prerendered edition keeps the URL and the gate decision, but the render now
 * comes from the static shell with a hash-only CSP. This mirrors the page's
 * own parseInt/clamp so `/specimen/wheel/11`, `/specimen/wheel/01`, `1abc` and
 * `/specimen/wheel/foo` behave exactly as before.
 */
export function canonicalSpecimenWheelPath(pathname: string): string | null {
  const match = SPECIMEN_WHEEL_EDITION_PATH.exec(pathname);
  if (!match) return null;
  let edition: string;
  try {
    edition = decodeURIComponent(match[1] ?? "");
  } catch {
    return null;
  }
  const parsed = Number.parseInt(edition, 10);
  const clamped = Number.isFinite(parsed) && parsed >= 1 && parsed <= 10 ? parsed : 10;
  const canonical = "/specimen/wheel/" + clamped;
  return pathname === canonical ? null : canonical;
}

function nextWithHeaders(
  request: NextRequest,
  decision: Extract<ProxyDecision, { kind: "pass" }>,
): NextResponse {
  const headers = new Headers(request.headers);
  stripInternalHeaders(headers);
  const canonicalPath = canonicalSpecimenWheelPath(request.nextUrl.pathname);
  // Judge the CSP against the route that will actually render. The canonical
  // edition is a build-time prerendered route, so it must stay hash-only and
  // must not receive a nonce that its cached shell cannot carry.
  const effectivePathname = canonicalPath ?? request.nextUrl.pathname;
  const csp = shouldApplyHtmlNonceCsp({
    method: request.method,
    pathname: effectivePathname,
    search: request.nextUrl.search,
    headers: request.headers,
  })
    ? buildCspPolicy(createCspNonce())
    : null;
  // Next only stamps the nonce onto per-request scripts when it finds the
  // policy on the *request* headers it is about to render.
  if (csp) headers.set("Content-Security-Policy", csp);
  const response = canonicalPath
    ? NextResponse.rewrite(new URL(canonicalPath + request.nextUrl.search, request.url), {
        request: { headers },
      })
    : NextResponse.next({ request: { headers } });
  applyDecisionHeaders(response, decision);
  // Same policy on the response so the browser also hashes the static shell and
  // accepts the nonce-bearing dynamic scripts. This overwrites the frozen
  // next.config header for navigations.
  if (csp) {
    response.headers.set("Content-Security-Policy", csp);
    // A per-request nonce must never be shared through a cache. Dynamic routes
    // already render `private, no-store`; pin it here too so a route that later
    // becomes cacheable cannot leak one request's nonce to another.
    response.headers.set("Cache-Control", "private, no-store");
    // Defence in depth: if a route is ever served from an ISR/route cache while
    // carrying a nonce, the cache-state headers must not advertise it as
    // shareable. (The poisoned route-cache regression is covered by the tests.)
    response.headers.delete("x-nextjs-cache");
    response.headers.delete("x-vercel-cache");
  }
  return response;
}

export async function proxy(request: NextRequest): Promise<NextResponse> {
  const { pathname, search } = request.nextUrl;
  if (request.headers.has("cookie") && request.headers.has("authorization")) {
    return plain(401, { "x-ps-gate": "1", "cache-control": "private, no-store" });
  }
  // Public quote coordinates are always resolved against the live public text.
  if (request.method === "GET" && /^\/api\/works\/[^/]+\/quote-resolve$/.test(pathname)) {
    const headers = new Headers(request.headers);
    stripInternalHeaders(headers);
    headers.delete("cookie");
    headers.delete("authorization");
    const response = NextResponse.next({ request: { headers } });
    response.headers.set("Cache-Control", "no-store");
    return response;
  }
  // CSRF hardening runs before routing and before any gate query: a browser
  // request that did not originate here must not reach a write handler.
  const origin = requestOriginDecision(request);
  if (!origin.allowed) {
    const response = plain(403, { "x-ps-gate": "1" });
    applyPrivateNoStore(response.headers);
    response.headers.set("x-ps-origin", origin.reason ?? "rejected");
    return response;
  }
  const staticRedirect = resolveV6StaticRedirect(pathname, search);
  if (staticRedirect) {
    const response = NextResponse.redirect(new URL(staticRedirect, request.url), 308);
    response.headers.set("x-ps-gate", "1");
    return response;
  }
  if (isRetiredLabSubpath(pathname) || isRetiredLoreMediaPath(pathname)) {
    return plain(404, { "x-ps-gate": "1", "cache-control": "private, no-store" });
  }
  // D73: the lore teaser never existed in V6 and must stay unreachable without touching the DB.
  if (pathname === "/_lore-teaser" || pathname.startsWith("/_lore-teaser/")) {
    return plain(404, { "x-ps-gate": "1", "cache-control": "private, no-store" });
  }
  const secret = internalSecret();
  const incomingRewrite = request.headers.get(INTERNAL_REWRITE_HEADER);
  const nowSeconds = Math.floor(Date.now() / 1000);

  if (pathname === "/_forbidden") {
    const valid =
      secret !== null &&
      incomingRewrite !== null &&
      verifyInternalRewrite({
        secret,
        value: incomingRewrite,
        expectedTargetPath: pathname,
        nowSeconds,
      });
    if (!valid) return plain(404, { "x-ps-gate": "1", "cache-control": "private, no-store" });
    const headers = new Headers(request.headers);
    stripInternalHeaders(headers);
    const response = NextResponse.next({ request: { headers } });
    applyPrivateNoStore(response.headers);
    response.headers.set("x-ps-gate", "1");
    return response;
  }

  if (!secret && pathname !== "/api/health") {
    return plain(503, { "x-ps-gate": "1", "cache-control": "private, no-store" });
  }

  const sessionToken = readRequestCookie(request.headers.get("cookie"), SESSION_COOKIE_NAME);
  let decision: ProxyDecision;
  try {
    decision = await evaluateGate({
      client: (await getDatabase()).client,
      pathname,
      search,
      sessionToken,
      nowSeconds,
    });
  } catch {
    decision = {
      kind: "deny",
      status: 503,
      privateNoStore: true,
      noindex: false,
      clearCookies: false,
      reason: "gate_failure",
    };
  }

  switch (decision.kind) {
    case "pass":
      return nextWithHeaders(request, decision);
    case "redirect": {
      const response = NextResponse.redirect(new URL(decision.location, request.url), 307);
      applyDecisionHeaders(response, decision);
      return response;
    }
    case "rewrite": {
      // Next drops the status of a middleware rewrite (`resolve-routes.js`),
      // so a rewrite to the forbidden page would answer 200. Return the
      // script-free forbidden document directly instead; the gate decision
      // (kind/targetPath/status) still describes the same access rule and is
      // what the unit tests assert.
      const response = createForbiddenResponse();
      applyDecisionHeaders(response, decision);
      return response;
    }
    case "deny": {
      // Unknown content slugs are still decided in the gate, but the document
      // stays with the app: HTML navigations pass through so Next renders
      // `app/not-found.tsx` (the site's own 404 design) with a real 404 status.
      const wantsHtml =
        request.method === "GET" && (request.headers.get("accept") ?? "").includes("text/html");
      if (decision.status === 404 && wantsHtml) {
        return nextWithHeaders(request, {
          kind: "pass",
          actor: null,
          privateNoStore: decision.privateNoStore,
          noindex: decision.noindex ?? false,
          clearCookies: decision.clearCookies,
          reason: "content_not_found_passthrough",
        });
      }
      const response = plain(decision.status, { "x-ps-gate": "1" });
      applyDecisionHeaders(response, decision);
      return response;
    }
  }
}

export default proxy;

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|_vercel|fonts|plates|textures|audio|brand|brand-mark\\.svg|offline-shell\\.html|offline-shell\\.js|api/ping|api/app/download|favicon\\.ico|favicon\\.svg|apple-touch-icon\\.png|manifest\\.webmanifest|sw\\.js|robots\\.txt|sitemap\\.xml).*)",
  ],
};
