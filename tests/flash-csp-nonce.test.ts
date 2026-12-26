import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, readFileSync, readdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const gate = vi.hoisted(() => ({ evaluate: vi.fn() }));

vi.mock("../apps/web/src/server/proxy/gate", () => ({
  evaluateGate: gate.evaluate,
}));

vi.mock("../packages/db/src/client", () => ({
  getDatabase: vi.fn(async () => ({ client: {} })),
}));

import {
  PHASE0_CSP_POLICY_PREFIX,
  PHASE0_CSP_POLICY_PREFIX_PLACEHOLDER,
  PHASE0_CSP_POLICY_REST,
  PHASE0_CSP_POLICY_REST_PLACEHOLDER,
  PHASE0_CSP_PRERENDERED_ROUTES,
  PHASE0_CSP_PRERENDERED_ROUTES_PLACEHOLDER,
  PHASE0_CSP_SCRIPT_SRC,
  PHASE0_CSP_SCRIPT_SRC_PLACEHOLDER,
  PHASE0_CSP_STABLE_INLINE_SCRIPT_HASHES,
  PHASE0_CSP_TEMPLATE,
  buildCspPolicy,
  createCspNonce,
  isCspTemplateResolved,
  isPrerenderedRoute,
  parsePrerenderedRoutes,
  shouldApplyHtmlNonceCsp,
  type CspRequestView,
  type CspTemplate,
} from "../apps/web/src/lib/server/csp";
import { canonicalSpecimenWheelPath, proxy } from "../apps/web/src/proxy";
import { FORBIDDEN_TARGET } from "../apps/web/src/server/proxy/internal-signature";

const SECRET = "flash-csp-nonce-test-secret";
const passDecision = {
  kind: "pass",
  actor: null,
  privateNoStore: false,
  noindex: false,
  clearCookies: false,
  reason: "public",
} as const;

const frozenRest =
  "; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; " +
  "connect-src 'self'; worker-src 'self' blob:; media-src 'self'; object-src 'none'; " +
  "base-uri 'self'; form-action 'self'; frame-ancestors 'none'; upgrade-insecure-requests";

function hash(script: string): string {
  return "'sha256-" + createHash("sha256").update(script).digest("base64") + "'";
}

function finalizedTemplate(overrides: Partial<CspTemplate> = {}): CspTemplate {
  return {
    policyPrefix: "default-src 'self'; ",
    scriptSrc: "script-src 'self' " + [hash("shell-b"), hash("shell-a")].sort().join(" "),
    policyRest: frozenRest,
    prerenderedRoutes: [
      "/",
      "/about",
      "/feed.xml",
      "/home",
      "/login",
      "/specimen",
      "/specimen/wheel/1",
      "/specimen/wheel/10",
    ],
    ...overrides,
  };
}

function useTemplate(template: CspTemplate = finalizedTemplate()): CspTemplate {
  Object.assign(PHASE0_CSP_TEMPLATE, template);
  return PHASE0_CSP_TEMPLATE;
}

function requestFor(
  pathname: string,
  init: { method?: string; headers?: Record<string, string>; search?: string } = {},
): CspRequestView {
  const url = new URL("http://localhost" + pathname + (init.search ?? ""));
  return {
    method: init.method ?? "GET",
    pathname: url.pathname,
    search: url.search,
    headers: new Headers({ accept: "text/html,application/xhtml+xml", ...(init.headers ?? {}) }),
  };
}

function asNextRequest(request: CspRequestView): never {
  return {
    method: request.method,
    url: "http://localhost" + request.pathname + (request.search ?? ""),
    nextUrl: new URL("http://localhost" + request.pathname + (request.search ?? "")),
    headers: request.headers,
  } as never;
}

function directive(policy: string, name: string): string | undefined {
  return policy.split("; ").find((entry) => entry.startsWith(name + " "));
}

function scriptSrc(policy: string): string {
  const value = directive(policy, "script-src");
  if (!value) throw new Error("Missing script-src in " + policy);
  return value;
}

function nonceSource(policy: string): string {
  const source = scriptSrc(policy)
    .split(" ")
    .find((entry) => entry.startsWith("'nonce-"));
  if (!source) throw new Error("Missing nonce source in " + policy);
  return source;
}

function nonceValue(policy: string): string {
  return nonceSource(policy).slice("'nonce-".length, -1);
}

// The same parser Next uses at render time (get-script-nonce-from-header.js).
async function nextNonceFromHeaders(headers: Record<string, string>): Promise<string | undefined> {
  const loaded = (await import(
    /* @vite-ignore */ "../apps/web/node_modules/next/dist/server/app-render/get-script-nonce-from-header.js"
  )) as {
    getScriptNonceFromHeaders?: (headers: Record<string, string>) => string | undefined;
    default?: {
      getScriptNonceFromHeaders: (headers: Record<string, string>) => string | undefined;
    };
  };
  const parse = loaded.getScriptNonceFromHeaders ?? loaded.default?.getScriptNonceFromHeaders;
  if (!parse) throw new Error("Next nonce parser is unavailable");
  return parse(headers);
}

beforeEach(() => {
  gate.evaluate.mockReset();
  gate.evaluate.mockResolvedValue(passDecision);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("Phase 0 CSP template", () => {
  it("ships four build-time placeholder tokens and refuses an unpatched template", () => {
    expect(PHASE0_CSP_SCRIPT_SRC_PLACEHOLDER).toBe("__PHASE0_CSP_SCRIPT_SRC__");
    expect(PHASE0_CSP_POLICY_PREFIX_PLACEHOLDER).toBe("__PHASE0_CSP_POLICY_PREFIX__");
    expect(PHASE0_CSP_POLICY_REST_PLACEHOLDER).toBe("__PHASE0_CSP_POLICY_REST__");
    expect(PHASE0_CSP_PRERENDERED_ROUTES_PLACEHOLDER).toBe("__PHASE0_CSP_PRERENDERED_ROUTES__");
    expect(PHASE0_CSP_SCRIPT_SRC).toBe("script-src 'self' " + PHASE0_CSP_SCRIPT_SRC_PLACEHOLDER);
    expect(PHASE0_CSP_POLICY_PREFIX).toBe(PHASE0_CSP_POLICY_PREFIX_PLACEHOLDER);
    expect(PHASE0_CSP_POLICY_REST).toBe(PHASE0_CSP_POLICY_REST_PLACEHOLDER);
    expect(PHASE0_CSP_PRERENDERED_ROUTES).toBe(PHASE0_CSP_PRERENDERED_ROUTES_PLACEHOLDER);

    expect(isCspTemplateResolved(PHASE0_CSP_TEMPLATE)).toBe(false);
    expect(
      shouldApplyHtmlNonceCsp(requestFor("/works/essay"), PHASE0_CSP_TEMPLATE, "production"),
    ).toBe(false);
    expect(() => buildCspPolicy(createCspNonce(), PHASE0_CSP_TEMPLATE)).toThrow(
      /Unpatched Phase 0 CSP template/,
    );
  });

  it("treats a surviving prerendered-routes placeholder as unresolved", () => {
    // A partially patched chunk (three policy tokens replaced, routes token kept)
    // must not look finalized: an empty route list would mint nonces for the
    // on-demand static editions and bring back the stale-nonce body.
    const template: CspTemplate = {
      policyPrefix: "default-src 'self'; ",
      scriptSrc: "script-src 'self' " + hash("shell-a"),
      policyRest: frozenRest,
      prerenderedRoutes: parsePrerenderedRoutes(PHASE0_CSP_PRERENDERED_ROUTES),
    };
    expect(template.prerenderedRoutes).toEqual([]);
    expect(isCspTemplateResolved(template)).toBe(false);
    expect(shouldApplyHtmlNonceCsp(requestFor("/works/essay"), template, "production")).toBe(false);
    expect(() => buildCspPolicy(createCspNonce(), template)).toThrow(
      /Unpatched Phase 0 CSP template/,
    );
  });

  it("appends the nonce after the frozen hashes without unsafe-inline or strict-dynamic", () => {
    const template = useTemplate();
    const nonce = createCspNonce();
    const policy = buildCspPolicy(nonce, template);

    expect(scriptSrc(policy)).toBe(
      template.scriptSrc +
        " " +
        PHASE0_CSP_STABLE_INLINE_SCRIPT_HASHES.join(" ") +
        " " +
        nonceSource(policy),
    );
    expect(policy.startsWith(template.policyPrefix)).toBe(true);
    expect(policy.endsWith(template.policyRest)).toBe(true);
    expect(scriptSrc(policy)).not.toContain("unsafe-inline");
    expect(scriptSrc(policy)).not.toContain("strict-dynamic");
    expect(policy).not.toMatch(/__PHASE0_CSP_[A-Z_]+__/);
  });

  it("rejects script-src templates that would weaken or break the static shell", () => {
    const nonce = createCspNonce();
    const invalid = [
      "script-src 'self' 'unsafe-inline'",
      "script-src 'self' 'strict-dynamic'",
      "script-src *",
      "script-src 'self' https://cdn.example.com",
      "script-src 'nonce-abc'",
      "default-src 'self'",
      "",
    ];
    for (const scriptSrcTemplate of invalid) {
      expect(() =>
        buildCspPolicy(nonce, finalizedTemplate({ scriptSrc: scriptSrcTemplate })),
      ).toThrow(/script-src template/);
    }
  });

  it("rejects non-script directives that smuggle script-src, nonces or placeholders", () => {
    const nonce = createCspNonce();
    expect(() =>
      buildCspPolicy(nonce, finalizedTemplate({ policyPrefix: PHASE0_CSP_POLICY_PREFIX })),
    ).toThrow(/Unpatched Phase 0 CSP template/);
    for (const policyPrefix of ["default-src 'self'; script-src 'self'; ", "nonce-abc "]) {
      expect(() => buildCspPolicy(nonce, finalizedTemplate({ policyPrefix }))).toThrow(
        /policy template/,
      );
    }
    expect(() =>
      buildCspPolicy(nonce, finalizedTemplate({ policyRest: "; " + PHASE0_CSP_POLICY_REST })),
    ).toThrow(/Unpatched Phase 0 CSP template/);
    expect(() =>
      buildCspPolicy(nonce, finalizedTemplate({ policyRest: "; script-src 'self'" })),
    ).toThrow(/policy template/);
  });

  it("rejects malformed nonces", () => {
    for (const nonce of ["", "not a nonce", "'nonce-x", "nonce-x", "a".repeat(400)]) {
      expect(() => buildCspPolicy(nonce, finalizedTemplate())).toThrow(/nonce/i);
    }
  });

  it("creates unique base64 nonces that Next's parser accepts", async () => {
    const nonces = new Set(Array.from({ length: 64 }, () => createCspNonce()));
    expect(nonces.size).toBe(64);
    for (const nonce of nonces) {
      expect(nonce).toMatch(/^[A-Za-z0-9+/]{43,48}={0,2}$/);
      const policy = buildCspPolicy(nonce, finalizedTemplate());
      const headers = { "content-security-policy": policy };
      expect(await nextNonceFromHeaders(headers)).toBe(nonce);
    }
  });

  it("never re-reads R2_ENDPOINT at request time because the directives are frozen", () => {
    const template = finalizedTemplate();
    const strip = (value: string) =>
      value
        .split("; ")
        .filter((entry) => !entry.startsWith("script-src "))
        .join("; ");
    vi.stubEnv("R2_ENDPOINT", "https://media-r2.example.com");
    const buildTime = strip(buildCspPolicy(createCspNonce(), template));
    expect(buildTime).toContain("media-src 'self'");
    vi.stubEnv("R2_ENDPOINT", "");
    expect(strip(buildCspPolicy(createCspNonce(), template))).toBe(buildTime);
    vi.stubEnv("R2_ENDPOINT", "https://other-r2.example.com");
    expect(strip(buildCspPolicy(createCspNonce(), template))).toBe(buildTime);
  });

  it("reproduces every non-script directive from apps/web/next.config.ts", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("R2_ENDPOINT", "https://media-r2.example.com");
    const { default: config } = await import("../apps/web/next.config");
    const routes = await config.headers?.();
    const production = routes
      ?.find(({ source }) => source === "/:path*")
      ?.headers.find(({ key }) => key === "Content-Security-Policy")?.value;
    if (!production) throw new Error("next.config production CSP is missing");
    const directives = production.split("; ");
    const scriptIndex = directives.findIndex((entry) => entry.startsWith("script-src "));
    expect(scriptIndex).toBeGreaterThanOrEqual(0);
    const policyPrefix = directives.slice(0, scriptIndex).join("; ") + "; ";
    const policyRest = directives
      .slice(scriptIndex + 1)
      .map((entry) => "; " + entry)
      .join("");
    const policy = buildCspPolicy(
      createCspNonce(),
      finalizedTemplate({ policyPrefix, policyRest }),
    );
    const actual = policy.split("; ").filter((entry) => !entry.startsWith("script-src "));
    const expected = directives.filter((entry) => !entry.startsWith("script-src "));
    expect(actual).toEqual(expected);
    expect(expected).toContain("style-src 'self' 'unsafe-inline'");
    expect(expected).toContain("media-src 'self' https://media-r2.example.com");
  });

  it("keeps the production script-src free of unsafe-inline and the dev exception documented", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("R2_ENDPOINT", "https://media-r2.example.com");
    const { default: config } = await import("../apps/web/next.config");
    const routes = await config.headers?.();
    const production = routes
      ?.find(({ source }) => source === "/:path*")
      ?.headers.find(({ key }) => key === "Content-Security-Policy")?.value;
    if (!production) throw new Error("next.config production CSP is missing");
    const productionScriptSrc = production
      .split("; ")
      .find((entry) => entry.startsWith("script-src "));
    // next.config only adds 'unsafe-inline' to script-src inside its dev branch
    // (`NODE_ENV !== "production"`), and the proxy never emits the dev policy.
    expect(productionScriptSrc).toBe("script-src 'self'");
    expect(productionScriptSrc).not.toContain("unsafe-inline");
    expect(productionScriptSrc).not.toContain("unsafe-eval");

    // A plain `next build` leaves the placeholders unpatched: the production
    // fallback must refuse to emit a nonce CSP rather than weaken script-src.
    const unpatched: CspTemplate = {
      policyPrefix: PHASE0_CSP_POLICY_PREFIX,
      scriptSrc: PHASE0_CSP_SCRIPT_SRC,
      policyRest: PHASE0_CSP_POLICY_REST,
      prerenderedRoutes: parsePrerenderedRoutes(PHASE0_CSP_PRERENDERED_ROUTES),
    };
    expect(isCspTemplateResolved(unpatched)).toBe(false);
    expect(shouldApplyHtmlNonceCsp(requestFor("/works/essay"), unpatched, "production")).toBe(
      false,
    );
    expect(() => buildCspPolicy(createCspNonce(), unpatched)).toThrow(/Unpatched Phase 0 CSP/);
  });
});

describe("canonical specimen wheel rewrite", () => {
  it("clamps editions to the page's parseInt/1..10 semantics", () => {
    expect(canonicalSpecimenWheelPath("/specimen/wheel/11")).toBe("/specimen/wheel/10");
    expect(canonicalSpecimenWheelPath("/specimen/wheel/0")).toBe("/specimen/wheel/10");
    expect(canonicalSpecimenWheelPath("/specimen/wheel/-2")).toBe("/specimen/wheel/10");
    expect(canonicalSpecimenWheelPath("/specimen/wheel/01")).toBe("/specimen/wheel/1");
    expect(canonicalSpecimenWheelPath("/specimen/wheel/1abc")).toBe("/specimen/wheel/1");
    expect(canonicalSpecimenWheelPath("/specimen/wheel/foo")).toBe("/specimen/wheel/10");
    expect(canonicalSpecimenWheelPath("/specimen/wheel/7")).toBeNull();
    expect(canonicalSpecimenWheelPath("/specimen/wheel/7/")).toBe("/specimen/wheel/7");
    expect(canonicalSpecimenWheelPath("/specimen/wheel/11/more")).toBeNull();
    expect(canonicalSpecimenWheelPath("/works/essay")).toBeNull();
  });

  it("rewrites a non-canonical edition and judges CSP against the prerendered target", async () => {
    useTemplate();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("INTERNAL_REWRITE_SECRET", SECRET);

    const response = await proxy(
      asNextRequest(requestFor("/specimen/wheel/11", { search: "?x=1" })),
    );
    const rewrite = response.headers.get("x-middleware-rewrite") ?? "";
    expect(rewrite).toContain("/specimen/wheel/10?x=1");
    // The rewritten route is prerendered, so it must never get a per-request
    // nonce (and therefore must not be pinned to private, no-store either).
    expect(response.headers.get("content-security-policy")).toBeNull();
    expect(response.headers.get("x-middleware-request-content-security-policy")).toBeNull();
    expect(response.headers.get("cache-control")).toBeNull();
    expect(response.headers.get("x-ps-gate")).toBe("1");

    const canonical = await proxy(asNextRequest(requestFor("/specimen/wheel/10")));
    expect(canonical.headers.get("x-middleware-rewrite")).toBeNull();
    expect(canonical.headers.get("content-security-policy")).toBeNull();
  });
});

describe("production build wiring", () => {
  const readJson = (relative: string): { scripts?: Record<string, string> } =>
    JSON.parse(readFileSync(join(process.cwd(), relative), "utf8")) as {
      scripts?: Record<string, string>;
    };

  it("routes every production build through the Phase 0 finalizer", () => {
    expect(readJson("apps/web/package.json").scripts?.build).toBe(
      "next build && node scripts/phase0-csp.mjs",
    );
    expect(readJson("package.json").scripts?.build).toBe("pnpm --filter @powlshaw/web build");
    // Release builds must use `pnpm build`; a bare `next build` intentionally leaves
    // the placeholders and the proxy then emits no nonce CSP at all (see above).
  });

  it("leaves a real .next build finalized with hashes and no placeholder tokens", () => {
    const dist = join(process.cwd(), "apps", "web", ".next");
    const manifestPath = join(dist, "routes-manifest.json");
    const mustCheckBuild = process.env.CSP_BUILD_CHECK === "1";
    if (!existsSync(manifestPath)) {
      // The default unit phase runs before `pnpm build`; the post-build CI step
      // sets CSP_BUILD_CHECK=1 so a missing artifact can never pass silently.
      if (mustCheckBuild) {
        throw new Error("CSP_BUILD_CHECK=1 requires a finalized apps/web/.next build");
      }
      return;
    }

    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      headers?: Array<{ headers?: Array<{ key: string; value: string }> }>;
    };
    const policies = (manifest.headers ?? []).flatMap((route) =>
      (route.headers ?? [])
        .filter((header) => header.key.toLowerCase() === "content-security-policy")
        .map((header) => header.value),
    );
    expect(policies).toHaveLength(1);
    const policy = policies[0] ?? "";
    const hashes = policy
      .split(" ")
      .filter((entry) => entry.startsWith("'sha256-"))
      .map((entry) => entry.replace(/;$/, ""));
    const productionScriptSrc = policy.split("; ").find((entry) => entry.startsWith("script-src "));
    if (!productionScriptSrc) throw new Error("Missing script-src in the built CSP");
    expect(productionScriptSrc).not.toContain("'nonce-");
    expect(productionScriptSrc).not.toContain("unsafe-inline");
    expect(productionScriptSrc).not.toContain("strict-dynamic");
    expect(hashes.length).toBeGreaterThan(0);
    for (const token of [
      PHASE0_CSP_SCRIPT_SRC_PLACEHOLDER,
      PHASE0_CSP_POLICY_PREFIX_PLACEHOLDER,
      PHASE0_CSP_POLICY_REST_PLACEHOLDER,
      PHASE0_CSP_PRERENDERED_ROUTES_PLACEHOLDER,
    ]) {
      expect(policy).not.toContain(token);
    }

    const prerender = JSON.parse(readFileSync(join(dist, "prerender-manifest.json"), "utf8")) as {
      routes?: Record<string, { response?: string; initialRevalidateSeconds?: number | false }>;
    };
    const completeRoutes = Object.entries(prerender.routes ?? {})
      .filter(([, entry]) => entry.response === "complete")
      .map(([route]) => route)
      .sort();

    // `/`, `/home`, `/wander` and the other data pages render per request after the
    // CSP fix, so their HTML can no longer be regenerated into a state the build-time
    // hash list does not cover. Only the shells that never regenerate and the UI-owned
    // routes still waiting for their patch may keep a build-time hash. A new complete
    // route fails here until it is classified.
    expect(completeRoutes).toEqual(COMPLETE_BUILD_ROUTES);
    // Ruling A: the gate is now a per-request nonce document, not a hash-elected shell.
    expect(prerender.routes?.["/"]?.response).toBe("empty");
    for (const dynamicRoute of [...PER_REQUEST_NONCE_ROUTES, "/desk", "/authors/me"]) {
      expect(completeRoutes).not.toContain(dynamicRoute);
    }
    // The feeds read the DB behind `connection()`: no build snapshot, no manifest entry.
    for (const requestTimeRoute of REQUEST_TIME_NON_HTML_ROUTES) {
      expect(completeRoutes).not.toContain(requestTimeRoute);
    }

    // Everything else derived from the build must match: recompute the finalizer's
    // shell discovery independently and require set equality with the proxy
    // template, in both directions (no missing hash, no stale extra hash).
    const shellHashes = new Set<string>();
    for (const file of shellHtmlFiles(join(dist, "server"))) {
      for (const script of inlineScripts(readFileSync(file, "utf8"))) {
        if (script.hasSrc || script.type === "application/json") continue;
        shellHashes.add(hashOf(script.body));
      }
    }
    expect([...shellHashes].sort()).toEqual([...hashes].sort());

    const chunks = join(dist, "server", "chunks");
    if (!existsSync(chunks)) {
      if (mustCheckBuild) throw new Error("CSP_BUILD_CHECK=1 requires compiled proxy chunks");
      return;
    }
    const proxyChunk = readdirSync(chunks)
      .filter((file) => file.endsWith(".js"))
      .map((file) => readFileSync(join(chunks, file), "utf8"))
      .find((source) => source.includes("x-ps-gate"));
    if (!proxyChunk) throw new Error("Compiled proxy chunk is missing");
    expect(proxyChunk).toContain("script-src 'self' 'sha256-");
    // The frozen chunk must carry exactly the manifest's hash list (each hash
    // identical) and the hash-only route list the proxy classifies against.
    const proxyHashes = proxyChunk.match(/'sha256-[A-Za-z0-9+/]{43}='/g) ?? [];
    expect([...proxyHashes].sort()).toEqual([...hashes].sort());
    expect(proxyChunk).toContain([...COMPLETE_BUILD_ROUTES, "/feed.xml"].sort().join(","));
    // The frozen list is exactly the complete routes plus the `/feed.xml` rewrite
    // target: a request-time feed reappearing here would mean a stale build hash.
    const frozenRouteList = (proxyChunk.match(/\/_forbidden[^"]*/) ?? [""])[0].split(",");
    expect(frozenRouteList.sort()).toEqual([...COMPLETE_BUILD_ROUTES, "/feed.xml"].sort());
    for (const token of [
      PHASE0_CSP_SCRIPT_SRC_PLACEHOLDER,
      PHASE0_CSP_POLICY_PREFIX_PLACEHOLDER,
      PHASE0_CSP_POLICY_REST_PLACEHOLDER,
      PHASE0_CSP_PRERENDERED_ROUTES_PLACEHOLDER,
    ]) {
      expect(proxyChunk).not.toContain(token);
    }
  });
});

describe("shouldApplyHtmlNonceCsp", () => {
  it("applies only to production HTML document navigations", () => {
    const template = useTemplate();
    expect(shouldApplyHtmlNonceCsp(requestFor("/works/essay"), template, "production")).toBe(true);
    expect(shouldApplyHtmlNonceCsp(requestFor("/search"), template, "production")).toBe(true);
    expect(
      shouldApplyHtmlNonceCsp(
        requestFor("/works/essay", { method: "HEAD" }),
        template,
        "production",
      ),
    ).toBe(true);

    expect(
      shouldApplyHtmlNonceCsp(
        requestFor("/works/essay", { headers: { accept: "*/*", "sec-fetch-dest": "document" } }),
        template,
        "production",
      ),
    ).toBe(true);
    expect(shouldApplyHtmlNonceCsp(requestFor("/works/essay"), template, "development")).toBe(
      false,
    );
    expect(shouldApplyHtmlNonceCsp(requestFor("/works/essay"), template, "test")).toBe(false);
    expect(
      shouldApplyHtmlNonceCsp(requestFor("/works/essay"), finalizedTemplate(), "production"),
    ).toBe(true);
  });

  it("skips APIs, feeds, RSC, prefetches and non-GET requests", () => {
    const template = useTemplate();
    expect(shouldApplyHtmlNonceCsp(requestFor("/api/health"), template, "production")).toBe(false);
    expect(shouldApplyHtmlNonceCsp(requestFor("/api"), template, "production")).toBe(false);
    expect(shouldApplyHtmlNonceCsp(requestFor("/feed.xml"), template, "production")).toBe(false);
    expect(
      shouldApplyHtmlNonceCsp(
        requestFor("/works/essay", { headers: { accept: "text/x-component" } }),
        template,
        "production",
      ),
    ).toBe(false);
    expect(
      shouldApplyHtmlNonceCsp(
        requestFor("/works/essay", { headers: { accept: "*/*" } }),
        template,
        "production",
      ),
    ).toBe(false);
    expect(
      shouldApplyHtmlNonceCsp(
        requestFor("/works/essay", {
          headers: { accept: "text/x-component", "sec-fetch-dest": "document" },
        }),
        template,
        "production",
      ),
    ).toBe(false);
    expect(
      shouldApplyHtmlNonceCsp(
        requestFor("/works/essay", {
          headers: { accept: "text/html,application/xhtml+xml", "sec-fetch-dest": "empty" },
        }),
        template,
        "production",
      ),
    ).toBe(true);
    expect(
      shouldApplyHtmlNonceCsp(
        requestFor("/works/essay", { headers: { "next-router-prefetch": "1" } }),
        template,
        "production",
      ),
    ).toBe(false);
    expect(
      shouldApplyHtmlNonceCsp(
        requestFor("/works/essay", { headers: { rsc: "1" } }),
        template,
        "production",
      ),
    ).toBe(false);
    expect(
      shouldApplyHtmlNonceCsp(
        requestFor("/works/essay", { headers: { purpose: "Prefetch, prefetch" } }),
        template,
        "production",
      ),
    ).toBe(false);
    expect(
      shouldApplyHtmlNonceCsp(
        requestFor("/works/essay", { search: "?_rsc=abc123" }),
        template,
        "production",
      ),
    ).toBe(false);
    expect(
      shouldApplyHtmlNonceCsp(
        requestFor("/works/essay", { method: "POST" }),
        template,
        "production",
      ),
    ).toBe(false);
    expect(
      shouldApplyHtmlNonceCsp(
        requestFor("/works/essay", { method: "DELETE" }),
        template,
        "production",
      ),
    ).toBe(false);
  });

  it("skips prerendered and ISR routes so their cached body never carries a stale nonce", () => {
    const template = useTemplate();
    for (const pathname of [
      "/",
      "/home",
      "/about",
      "/login",
      "/specimen",
      "/specimen/wheel/1",
      "/home/",
    ]) {
      expect(shouldApplyHtmlNonceCsp(requestFor(pathname), template, "production")).toBe(false);
    }
    expect(isPrerenderedRoute("/home/", template.prerenderedRoutes)).toBe(true);
    expect(isPrerenderedRoute("/home/extra", template.prerenderedRoutes)).toBe(false);
    expect(shouldApplyHtmlNonceCsp(requestFor("/works/essay"), template, "production")).toBe(true);
    expect(shouldApplyHtmlNonceCsp(requestFor("/authors/me"), template, "production")).toBe(true);
  });
});

describe("proxy nonce wiring", () => {
  async function responseFor(pathname: string, init: Parameters<typeof requestFor>[1] = {}) {
    const request = asNextRequest(requestFor(pathname, init));
    return proxy(request);
  }

  it("sends the same nonce on the request and response headers and pins private, no-store", async () => {
    useTemplate();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("INTERNAL_REWRITE_SECRET", SECRET);
    const response = await responseFor("/works/essay");
    const responsePolicy = response.headers.get("content-security-policy");
    const requestPolicy = response.headers.get("x-middleware-request-content-security-policy");
    if (!responsePolicy || !requestPolicy) throw new Error("Missing CSP header");

    expect(requestPolicy).toBe(responsePolicy);
    expect(response.headers.get("x-middleware-override-headers")).toContain(
      "content-security-policy",
    );
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(scriptSrc(responsePolicy)).not.toContain("unsafe-inline");
    expect(scriptSrc(responsePolicy)).not.toContain("strict-dynamic");
    expect(responsePolicy).not.toMatch(/__PHASE0_CSP_[A-Z_]+__/);

    const nonce = nonceValue(responsePolicy);
    expect(scriptSrc(responsePolicy)).toContain(hash("shell-a"));
    expect(await nextNonceFromHeaders({ "content-security-policy": requestPolicy })).toBe(nonce);
    expect(response.headers.get("x-ps-gate")).toBe("1");
  });

  it("issues a fresh nonce for every navigation", async () => {
    useTemplate();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("INTERNAL_REWRITE_SECRET", SECRET);
    const first = await responseFor("/works/essay");
    const second = await responseFor("/works/essay");
    const firstPolicy = first.headers.get("content-security-policy") ?? "";
    const secondPolicy = second.headers.get("content-security-policy") ?? "";
    expect(nonceValue(firstPolicy)).not.toBe(nonceValue(secondPolicy));
  });

  it("leaves dev, prerendered routes and non-documents on the frozen build-time policy", async () => {
    useTemplate();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("INTERNAL_REWRITE_SECRET", SECRET);
    for (const pathname of ["/", "/home", "/feed.xml", "/api/health"]) {
      const response = await responseFor(pathname);
      expect(response.headers.get("content-security-policy")).toBeNull();
    }

    vi.stubEnv("NODE_ENV", "development");
    const dev = await responseFor("/works/essay");
    expect(dev.headers.get("content-security-policy")).toBeNull();
  });

  it("skips RSC/prefetch/side-effect requests", async () => {
    useTemplate();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("INTERNAL_REWRITE_SECRET", SECRET);
    for (const init of [
      { search: "?_rsc=abc123" },
      { headers: { rsc: "1" } },
      { headers: { "next-router-prefetch": "1" } },
      { headers: { purpose: "prefetch" } },
      { headers: { accept: "text/x-component" } },
      { method: "POST" },
      { method: "OPTIONS" },
    ] satisfies Array<Parameters<typeof requestFor>[1]>) {
      const response = await responseFor("/works/essay", init);
      expect(response.headers.get("content-security-policy")).toBeNull();
    }
  });

  it("never attaches a nonce CSP to redirect, rewrite or deny responses", async () => {
    useTemplate();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("INTERNAL_REWRITE_SECRET", SECRET);

    gate.evaluate.mockResolvedValueOnce({
      kind: "redirect",
      location: "/login?next=%2Fworks%2Fsealed",
      privateNoStore: true,
      clearCookies: false,
      reason: "login-required",
    });
    const redirect = await responseFor("/works/sealed");
    expect(redirect.headers.get("content-security-policy")).toBeNull();

    gate.evaluate.mockResolvedValueOnce({
      kind: "rewrite",
      targetPath: FORBIDDEN_TARGET,
      status: 403,
      privateNoStore: true,
      noindex: true,
      clearCookies: false,
      reason: "forbidden",
    });
    const rewrite = await responseFor("/desk/editor");
    // The forbidden branch now answers with its own script-free document, so it
    // carries a frozen CSP instead of the nonce policy. It must never mint a
    // nonce: the document has no scripts and is never cached.
    expect(rewrite.status).toBe(403);
    const rewritePolicy = rewrite.headers.get("content-security-policy") ?? "";
    expect(rewritePolicy).toContain("default-src 'none'");
    expect(rewritePolicy).not.toContain("nonce-");
    expect(rewrite.headers.get("cache-control")).toContain("no-store");

    gate.evaluate.mockResolvedValueOnce({
      kind: "deny",
      status: 503,
      privateNoStore: true,
      noindex: true,
      clearCookies: false,
      reason: "db-unavailable",
    });
    const denied = await responseFor("/works/essay");
    expect(denied.headers.get("content-security-policy")).toBeNull();
  });

  it("adds the nonce CSP without forwarding an internal actor header", async () => {
    useTemplate();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("INTERNAL_REWRITE_SECRET", SECRET);
    gate.evaluate.mockResolvedValueOnce({
      ...passDecision,
      actor: {
        id: "user-1",
        username: "editor",
        role: "editor",
        status: "active",
        sessionId: "session-1",
      },
    });
    const response = await responseFor("/works/essay");
    expect(response.headers.get("content-security-policy")).not.toBeNull();
    // r2 retired the signed actor header: it had no consumer, and a cacheable
    // copy could replay one request's actor into another request's render.
    expect(response.headers.get("x-middleware-request-x-ps-internal-user")).toBeNull();
  });
});

const enabled = process.env.CSP_E2E === "1";
const e2e = enabled ? describe : describe.skip;
const E2E_SECRET = "0123456789abcdef".repeat(4);

/**
 * UI-worktree routes that still serve a build-time hash-authorized shell.
 *
 * Core cannot make them dynamic (their pages live under `apps/web/src/app/(editorial)`
 * and `(prologue)`, which the UI worktree owns), so until the UI patch lands their
 * 86400 s ISR regeneration can rewrite the inlined Flight payload exactly like
 * `/home` did. The required UI patch is one of:
 *   - `await connection()` in the page or its data query -> per-request render + nonce.
 *
 * `await connection()` is the only valid fix: with `cacheComponents` enabled Next 16
 * removes the `revalidate` route-segment config, and legacy `revalidate = false` only
 * blocked time-based regeneration anyway — an on-demand `revalidateTag` of a layout
 * tag (`site-copy`) would still regenerate the shell and invalidate the build hashes.
 *
 * Handed off in the T6 report so `docs/handoff/state-core.md` can mirror it. A new
 * complete route that is not classified here fails the build-wiring test.
 */
const PENDING_UI_HANDOFF_ROUTES = [] as const;

/**
 * Routes rendered per request under a nonce. All `(editorial)` and `(prologue)` routes
 * call `await connection()` (directly or via their data query) so `revalidateTag('site-copy')`
 * or content updates never desynchronize Flight inline scripts from build-time hashes.
 */
const PER_REQUEST_NONCE_ROUTES = [
  "/",
  "/about",
  "/home",
  "/lab",
  "/login",
  "/register",
  "/reset-password",
  "/salon",
  "/salon/notes",
  "/salon/threads",
  "/search",
  "/wander",
] as const;

/** Prerendered HTML shells that never regenerate, so their hashes stay valid. */
const HASH_ONLY_STATIC_ROUTES = [
  "/_forbidden",
  "/_global-error",
  "/_not-found",
  "/manifest.webmanifest",
  "/robots.txt",
  "/sitemap.xml",
  ...PENDING_UI_HANDOFF_ROUTES,
] as const;

/**
 * Request-time, non-HTML routes that must never be baked into a build snapshot.
 * Each handler awaits `connection()` before its `'use cache'` feed read, so Next
 * renders the body per request and records no `prerender-manifest.json` entry at
 * all — the finalizer therefore cannot freeze them into the proxy's hash-only
 * route list. They are non-HTML, so they carry no inline scripts and never need
 * a nonce CSP (`shouldApplyHtmlNonceCsp` excludes `/api/*` and `/feed.xml`).
 *
 * Asserted absent from both the manifest and the frozen proxy list below, so a
 * regression back to a prerendered `STATIC` feed fails loudly instead of being
 * silently tolerated.
 */
const REQUEST_TIME_NON_HTML_ROUTES = ["/api/feed/salon", "/api/feed/works"] as const;

/**
 * Every `response: "complete"` route the build must emit, hash-only. Request-time
 * routes (`REQUEST_TIME_NON_HTML_ROUTES`) are excluded on purpose: they have no
 * build-time body, so there is no hash-authorized shell to protect.
 */
const COMPLETE_BUILD_ROUTES = [...HASH_ONLY_STATIC_ROUTES].sort();

function hashOf(script: string): string {
  return "'sha256-" + createHash("sha256").update(script).digest("base64") + "'";
}

interface InlineScript {
  nonce: string | null;
  hasSrc: boolean;
  type: string | null;
  body: string;
}

/** Minimal inline-script reader; only Next-generated documents are parsed. */
function inlineScripts(html: string): InlineScript[] {
  const elements =
    /<!--[\s\S]*?-->|<(script|style|textarea|title)(?=[\t\n\f\r />])((?:[^<>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/\1\s*>|<\/?[a-z](?:[^<>"']|"[^"]*"|'[^']*')*>/gi;
  const attributes = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  const scripts: InlineScript[] = [];
  for (const [, tag, attrs, body] of html.matchAll(elements)) {
    if (tag?.toLowerCase() !== "script" || !body) continue;
    const props = new Map<string, string>();
    for (const [, name, quoted, singleQuoted, unquoted] of (attrs ?? "").matchAll(attributes)) {
      if (!name) continue;
      if (!props.has(name.toLowerCase())) {
        props.set(name.toLowerCase(), quoted ?? singleQuoted ?? unquoted ?? "");
      }
    }
    scripts.push({
      nonce: props.get("nonce") || null,
      hasSrc: props.has("src"),
      type: props.get("type") ?? null,
      body: body.replace(/\r\n?/g, "\n"),
    });
  }
  return scripts;
}

function headerScriptSrc(headers: Headers): string | null {
  const policy = headers.get("content-security-policy");
  if (!policy) return null;
  return policy.split("; ").find((entry) => entry.startsWith("script-src ")) ?? null;
}

function headerHashes(scriptSrc: string): Set<string> {
  return new Set(scriptSrc.split(" ").filter((entry) => entry.startsWith("'sha256-")));
}

function noncesOf(scriptSrc: string): string[] {
  return scriptSrc
    .split(" ")
    .filter((entry) => entry.startsWith("'nonce-"))
    .map((entry) => entry.slice("'nonce-".length, -1));
}

/**
 * Inline scripts that are neither nonce-authorized nor covered by the hash list.
 * `<script type="application/json">` blocks are data, not executable code, so CSP
 * does not apply to them (the Phase 0 finalizer skips them too).
 */
function uncoveredInlineScripts(html: string, hashes: Set<string>): InlineScript[] {
  return inlineScripts(html).filter(
    (script) =>
      !script.hasSrc &&
      script.type !== "application/json" &&
      script.nonce === null &&
      !hashes.has(hashOf(script.body)),
  );
}

/**
 * Mirrors `phase0-csp.mjs` shell discovery: every HTML file under `server/app` a build
 * emitted plus the legacy `server/pages/{404,500}.html` shells. Kept independent
 * of the finalizer so the test proves the same hash set from raw artifacts.
 */
function shellHtmlFiles(serverDir: string, currentDir = join(serverDir, "app")): string[] {
  const files: string[] = [];
  let entries;
  try {
    entries = readdirSync(currentDir, { withFileTypes: true });
  } catch {
    return files;
  }
  for (const entry of entries) {
    const full = join(currentDir, entry.name);
    if (entry.isDirectory()) {
      files.push(...shellHtmlFiles(serverDir, full));
    } else if (entry.name.endsWith(".html")) {
      files.push(full);
    }
  }
  if (currentDir === join(serverDir, "app")) {
    for (const page of ["404", "500"]) {
      const file = join(serverDir, "pages", page + ".html");
      if (existsSync(file)) files.push(file);
    }
  }
  return files;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (typeof address === "string" || address === null) {
        reject(new Error("Could not allocate a port"));
        return;
      }
      const { port } = address;
      server.close(() => resolve(port));
    });
  });
}

async function waitForServer(base: string): Promise<void> {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(base + "/api/health");
      if (response.status < 500) return;
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("next start did not become ready");
}

function killTree(child: ChildProcess): void {
  if (child.pid === undefined) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    return;
  }
  child.kill("SIGKILL");
}

e2e("production CSP on the real next start runtime", () => {
  let child: ChildProcess | undefined;
  let base = "";
  let dataDir = "";
  let databasePath = "";
  /**
   * The proxy template the build froze into `routes-manifest.json`. Every hash-only
   * response must reproduce it exactly, and every nonce response must keep it as
   * the static-shell allowlist while appending exactly one nonce.
   */
  let frozenHashes = new Set<string>();

  /**
   * Nonce responses keep the frozen static-shell hashes and add the hashes of
   * contract-frozen inline scripts rendered by UI-owned markup (the `/` epigraph
   * selector). Both are content hashes, so `private, no-store` stays the only
   * per-request part of the header.
   */
  function expectedNonceHashes(): Set<string> {
    return new Set([...frozenHashes, ...PHASE0_CSP_STABLE_INLINE_SCRIPT_HASHES]);
  }

  function buildFrozenHashes(): Set<string> {
    const manifestPath = join(process.cwd(), "apps", "web", ".next", "routes-manifest.json");
    if (!existsSync(manifestPath)) {
      throw new Error("CSP_E2E=1 requires a finalized build: missing " + manifestPath);
    }
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      headers?: Array<{ headers?: Array<{ key: string; value: string }> }>;
    };
    const policy =
      (manifest.headers ?? []).flatMap((route) =>
        (route.headers ?? [])
          .filter((header) => header.key.toLowerCase() === "content-security-policy")
          .map((header) => header.value),
      )[0] ?? "";
    const scriptSrc = policy.split("; ").find((entry) => entry.startsWith("script-src ")) ?? "";
    const hashes = headerHashes(scriptSrc);
    if (hashes.size === 0) throw new Error("The built CSP has no script hashes");
    return hashes;
  }

  beforeAll(async () => {
    frozenHashes = buildFrozenHashes();
    dataDir = await mkdtemp(join(tmpdir(), "powlshaw-csp-e2e-"));
    databasePath = join(dataDir, "local.db");
    const databaseUrl = `file:${databasePath.replaceAll("\\", "/")}`;
    // Apply current migrations to the disposable copy even when local data predates the build.
    const repoDb = join(process.cwd(), ".local-data", "local.db");
    if (existsSync(repoDb)) {
      copyFileSync(repoDb, databasePath);
      for (const suffix of ["-wal", "-shm"]) {
        if (existsSync(repoDb + suffix)) copyFileSync(repoDb + suffix, databasePath + suffix);
      }
    }
    const prepared = spawnSync(
      process.execPath,
      ["scripts/db-fk-check.mjs", "--url", databaseUrl, "--keep"],
      { cwd: process.cwd(), encoding: "utf8" },
    );
    if (prepared.status !== 0) {
      throw new Error(
        "Could not prepare the E2E database: " + (prepared.stderr || prepared.stdout || ""),
      );
    }

    const port = await freePort();
    base = "http://127.0.0.1:" + port;
    child = spawn(
      process.execPath,
      ["node_modules/next/dist/bin/next", "start", "-p", String(port), "-H", "127.0.0.1"],
      {
        cwd: join(process.cwd(), "apps", "web"),
        env: {
          ...process.env,
          NODE_ENV: "production",
          NEXT_TELEMETRY_DISABLED: "1",
          POWLSHAW_LOCAL_DATA_DIR: dataDir,
          // Both the renderer and the mutations must use the same disposable DB,
          // even when the caller has configured a different local or cloud URL.
          TURSO_DATABASE_URL: databaseUrl,
          TURSO_AUTH_TOKEN: "",
          INTERNAL_REWRITE_SECRET: E2E_SECRET,
          REVALIDATE_SECRET: E2E_SECRET,
        },
        stdio: "ignore",
      },
    );
    await waitForServer(base);
  }, 100_000);

  afterAll(async () => {
    if (child) killTree(child);
    // Windows may briefly retain the SQLite handle after the Next process exits.
    if (dataDir)
      await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  });

  async function get(pathname: string, init?: RequestInit): Promise<Response> {
    return fetch(base + pathname, {
      headers: { accept: "text/html,application/xhtml+xml" },
      ...init,
    });
  }

  /** Runs one parameterized statement pair against the copied E2E database. */
  function runSql(
    eventsSql: string,
    settingsSql: string,
  ): { eventsChanged: number; settingsChanged: number } {
    const script = [
      'const { DatabaseSync } = require("node:sqlite");',
      "const db = new DatabaseSync(process.argv[1]);",
      "let eventsChanged = 0;",
      "let settingsChanged = 0;",
      "try {",
      "  eventsChanged = Number(db.prepare(process.argv[2]).run().changes);",
      "  settingsChanged = Number(db.prepare(process.argv[3]).run().changes);",
      "} finally {",
      "  db.close();",
      "}",
      "process.stdout.write(JSON.stringify({ eventsChanged, settingsChanged }));",
    ].join("\n");
    const result = spawnSync(
      process.execPath,
      ["-e", script, databasePath, eventsSql, settingsSql],
      {
        encoding: "utf8",
      },
    );
    if (result.status !== 0) {
      throw new Error("E2E database mutation failed: " + (result.stderr || result.stdout || ""));
    }
    return JSON.parse(result.stdout) as { eventsChanged: number; settingsChanged: number };
  }

  /**
   * A per-request rendered page: one nonce in the header, exactly that nonce on
   * every nonce-bearing script, the frozen hash allowlist untouched, no route
   * cache state and no uncovered inline script.
   */
  async function assertPerRequestCsp(
    response: Response,
    pathname: string,
  ): Promise<{ body: string; nonce: string }> {
    const scriptSrc = headerScriptSrc(response.headers);
    if (!scriptSrc) throw new Error("Missing CSP on " + pathname);
    const nonces = noncesOf(scriptSrc);
    expect(nonces, pathname).toHaveLength(1);
    const nonce = nonces[0] as string;
    expect(scriptSrc, pathname).not.toContain("unsafe-inline");
    expect(scriptSrc, pathname).not.toContain("strict-dynamic");
    expect(headerHashes(scriptSrc), pathname).toEqual(expectedNonceHashes());
    expect(response.headers.get("x-nextjs-cache"), pathname).toBeNull();
    const cacheControl = response.headers.get("cache-control") ?? "";
    expect(cacheControl, pathname).toContain("private");
    expect(cacheControl, pathname).toContain("no-store");

    const body = await response.text();
    const bodyNonces = new Set(
      inlineScripts(body)
        .filter((script) => !script.hasSrc && script.type !== "application/json")
        .map((script) => script.nonce)
        .filter((value): value is string => value !== null),
    );
    expect([...bodyNonces], pathname).toEqual([nonce]);
    expect(uncoveredInlineScripts(body, expectedNonceHashes()), pathname).toEqual([]);
    return { body, nonce };
  }

  it("serves every hash-only shell with the frozen hash list and nothing uncovered", async () => {
    const routes = [
      ...HASH_ONLY_STATIC_ROUTES.filter(
        (route) => !["/_forbidden", "/_global-error", "/_not-found"].includes(route),
      ),
      "/feed.xml",
    ];
    for (const pathname of routes) {
      const response = await get(
        pathname,
        pathname === "/feed.xml" ? { headers: { accept: "application/xml" } } : undefined,
      );
      expect(response.status, pathname).toBeLessThan(500);
      const scriptSrc = headerScriptSrc(response.headers);
      if (!scriptSrc) throw new Error("Missing CSP on " + pathname);
      expect(headerHashes(scriptSrc), pathname).toEqual(frozenHashes);
      const contentType = response.headers.get("content-type") ?? "";
      if (!contentType.includes("text/html")) continue;
      expect(scriptSrc, pathname).not.toContain("'nonce-");
      expect(uncoveredInlineScripts(await response.text(), frozenHashes), pathname).toEqual([]);
    }

    // All former handoff and P6 editorial routes now render per request under a fresh nonce.
    for (const pathname of ["/about", "/login", "/register", "/reset-password", "/salon", "/lab"]) {
      const response = await get(pathname);
      expect(response.status, pathname).toBe(200);
      await assertPerRequestCsp(response, pathname);
    }
  });
  it("renders the gate per request with a fresh nonce and refreshes it on prologue tags", async () => {
    const first = await get("/");
    expect(first.status).toBe(200);
    const firstRender = await assertPerRequestCsp(first, "/");
    const firstScriptSrc = headerScriptSrc(first.headers);
    if (!firstScriptSrc) throw new Error("Missing CSP on /");
    const epigraph = inlineScripts(firstRender.body).find((script) =>
      script.body.includes("ps-epigraph"),
    );
    if (!epigraph) throw new Error("Missing the / epigraph init script");
    expect(headerHashes(firstScriptSrc)).toContain(hashOf(epigraph.body));
    const second = await get("/");
    const secondRender = await assertPerRequestCsp(second, "/");
    expect(secondRender.nonce).not.toBe(firstRender.nonce);

    // Normal portal-copy invalidation (`savePrologueSettingsAction` revalidates these
    // two tags): the next request must show the new copy, under a fresh nonce, with no
    // unauthorized inline script. The old static shell could not survive this.
    const marker = "E2E门廊改名";
    runSql(
      "UPDATE events SET title = title WHERE 0",
      "INSERT INTO site_settings (key, value_json, updated_by_id, updated_at) VALUES ('site.copy_overrides', '{\"prologue.brandTitle\":\"" +
        marker +
        "\"}', NULL, '2026-01-02T00:00:00Z') ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
    );
    const revalidated = await fetch(base + "/api/internal/revalidate", {
      method: "POST",
      headers: { authorization: "Bearer " + E2E_SECRET, "content-type": "application/json" },
      body: JSON.stringify({ tags: ["prologue", "site-copy"] }),
    });
    expect(revalidated.status).toBe(200);

    const after = await get("/");
    const afterRender = await assertPerRequestCsp(after, "/");
    expect(afterRender.nonce).not.toBe(secondRender.nonce);
    expect(afterRender.body).toContain(marker);
  });

  it("renders /home and /wander per request with a fresh nonce and no cache replay", async () => {
    const seen = new Map<string, string>();
    for (const pathname of ["/home", "/wander"]) {
      const first = await get(pathname);
      expect(first.status, pathname).toBe(200);
      const firstRender = await assertPerRequestCsp(first, pathname);
      const second = await get(pathname);
      const secondRender = await assertPerRequestCsp(second, pathname);
      expect(secondRender.nonce, pathname).not.toBe(firstRender.nonce);
      seen.set(pathname, secondRender.nonce);
    }

    // Regression the old hash-only shell could not survive: change the data,
    // invalidate the tags, request again. The page re-renders under a new nonce
    // and still has no unauthorized inline script.
    const marker = "E2E回归改名";
    const mutated = runSql(
      "UPDATE events SET title = title || '（" + marker + "）'",
      "INSERT INTO site_settings (key, value_json, updated_by_id, updated_at) VALUES ('site.copy_overrides', '{\"pages.home.offseasonTitle\":\"" +
        marker +
        '","pages.wander.title":"' +
        marker +
        "\"}', NULL, '2026-01-01T00:00:00Z') ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
    );
    const revalidated = await fetch(base + "/api/internal/revalidate", {
      method: "POST",
      headers: { authorization: "Bearer " + E2E_SECRET, "content-type": "application/json" },
      body: JSON.stringify({ tags: ["home", "wander", "site-copy"] }),
    });
    expect(revalidated.status).toBe(200);

    const after = await get("/home");
    const afterRender = await assertPerRequestCsp(after, "/home");
    expect(afterRender.nonce).not.toBe(seen.get("/home"));
    const wanderAfter = await get("/wander");
    const wanderRender = await assertPerRequestCsp(wanderAfter, "/wander");
    expect(wanderRender.nonce).not.toBe(seen.get("/wander"));
    if (mutated.eventsChanged > 0 || mutated.settingsChanged > 0) {
      expect(afterRender.body).toContain(marker);
      expect(wanderRender.body).toContain(marker);
    }
  });

  it("gives /search a nonce that matches every nonce-bearing inline script and stays uncacheable", async () => {
    const response = await get("/search");
    expect(response.status).toBe(200);
    const render = await assertPerRequestCsp(response, "/search");
    expect(render.nonce).toMatch(/^[A-Za-z0-9+/]{43,48}={0,2}$/);
    expect(inlineScripts(render.body).length).toBeGreaterThan(0);
  });

  it("never puts a nonce on feeds or APIs", async () => {
    const feed = await get("/feed.xml", { headers: { accept: "application/xml" } });
    expect(feed.status).toBe(200);
    const feedScriptSrc = headerScriptSrc(feed.headers);
    if (!feedScriptSrc) throw new Error("Missing CSP on /feed.xml");
    expect(feedScriptSrc).not.toContain("'nonce-");
    expect(headerHashes(feedScriptSrc)).toEqual(frozenHashes);

    const api = await get("/api/health", { headers: { accept: "application/json" } });
    expect(api.status).toBe(200);
    const apiScriptSrc = headerScriptSrc(api.headers);
    if (!apiScriptSrc) throw new Error("Missing CSP on /api/health");
    expect(apiScriptSrc).not.toContain("'nonce-");
    expect(headerHashes(apiScriptSrc)).toEqual(frozenHashes);
  });

  it("keeps real RSC payloads, prefetches and the RSS feed on the frozen hash-only policy", async () => {
    // Next 16.4 strips the flight headers and `_rsc` before the Node proxy, so the
    // only reliable signal is the `Accept: text/x-component` RSC clients send.
    const rscHeaders = { accept: "text/x-component", RSC: "1" };
    const rsc = await get("/search", { headers: rscHeaders, redirect: "manual" });
    expect([200, 307]).toContain(rsc.status);
    const rscScriptSrc = headerScriptSrc(rsc.headers);
    if (!rscScriptSrc) throw new Error("Missing CSP on the RSC response");
    expect(rscScriptSrc).not.toContain("'nonce-");
    expect(headerHashes(rscScriptSrc)).toEqual(frozenHashes);

    const prefetch = await get("/home?_rsc=prefetchprobe", {
      headers: { ...rscHeaders, "next-router-prefetch": "1" },
      redirect: "manual",
    });
    const prefetchScriptSrc = headerScriptSrc(prefetch.headers);
    if (!prefetchScriptSrc) throw new Error("Missing CSP on the prefetch response");
    expect(prefetchScriptSrc).not.toContain("'nonce-");
    expect(headerHashes(prefetchScriptSrc)).toEqual(frozenHashes);

    const feed = await get("/feed.xml", { headers: { accept: "text/html,application/xhtml+xml" } });
    expect(feed.status).toBe(200);
    expect(feed.headers.get("content-type") ?? "").toContain("application/rss+xml");
    const feedScriptSrc = headerScriptSrc(feed.headers);
    if (!feedScriptSrc) throw new Error("Missing CSP on /feed.xml");
    expect(feedScriptSrc).not.toContain("'nonce-");
    expect(headerHashes(feedScriptSrc)).toEqual(frozenHashes);
  });

  it("keeps an inert nonce off the shared cache for RSC-marked request variants", async () => {
    // Next strips `_rsc`/`rsc` before the Node proxy sees them, so these requests
    // may still observe a nonce; it must be inert because the response is not
    // shareable and its body was rendered for this request.
    const response = await get("/search?_rsc=abc123", {
      headers: { accept: "text/html", rsc: "1" },
    });
    const cacheControl = response.headers.get("cache-control") ?? "";
    expect(cacheControl).toContain("no-store");
    const scriptSrc = headerScriptSrc(response.headers);
    if (scriptSrc) {
      expect(headerHashes(scriptSrc)).toEqual(
        scriptSrc.includes("'nonce-") ? expectedNonceHashes() : frozenHashes,
      );
    }
  });

  it("stamps the nonce the hash allowlist cannot cover on application inline scripts", async () => {
    const response = await get("/home");
    const scriptSrc = headerScriptSrc(response.headers);
    if (!scriptSrc) throw new Error("Missing CSP on /home");
    const body = await response.text();
    const uncovered = inlineScripts(body)
      .filter((script) => !script.hasSrc && script.type !== "application/json")
      .filter((script) => script.nonce === null)
      .filter((script) => !frozenHashes.has(hashOf(script.body)));
    expect(uncovered).toEqual([]);
    expect(inlineScripts(body).some((script) => script.nonce !== null)).toBe(true);
  });
});
