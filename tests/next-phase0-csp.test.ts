import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { PROLOGUE_EPIGRAPH_INIT_SCRIPT, THEME_INIT_SCRIPT } from "@powlshaw/contracts";
import {
  PHASE0_CSP_POLICY_PREFIX,
  PHASE0_CSP_POLICY_PREFIX_PLACEHOLDER,
  PHASE0_CSP_POLICY_REST,
  PHASE0_CSP_POLICY_REST_PLACEHOLDER,
  PHASE0_CSP_PRERENDERED_ROUTES,
  PHASE0_CSP_PRERENDERED_ROUTES_PLACEHOLDER,
  PHASE0_CSP_SCRIPT_SRC,
  PHASE0_CSP_SCRIPT_SRC_PLACEHOLDER,
} from "../apps/web/src/lib/server/csp";

const builds: string[] = [];
const policy =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; media-src 'self'";
const frozenPrefix = "default-src 'self'; ";
const frozenRest = "; style-src 'self' 'unsafe-inline'; media-src 'self'";
const regex = "^/(?:.*)$";
const initialHeaders = [{ key: "Content-Security-Policy", value: policy }];
const turbopack =
  '(globalThis["TURBOPACK"] || (globalThis["TURBOPACK"] = [])).push({"otherChunks":["static/chunks/3qw2g-bnza932.js","static/chunks/3cacvxpnjqwzl.js","static/chunks/1idtyyprnwyxt.js"],"runtimeModuleIds":[71419]});';
const boot = "(self.__next_f=self.__next_f||[]).push([0])";
const home = 'self.__next_f.push([1,"home"])';
const error = 'self.__next_f.push([1,"error"])';
const hash = (script: string) =>
  "'sha256-" + createHash("sha256").update(script).digest("base64") + "'";

interface ProxyTemplateOptions {
  prefix?: string;
  scriptSrc?: string;
  rest?: string;
  routes?: string;
}

/**
 * Mirrors the compiled proxy chunk: it carries the four CSP template tokens that
 * phase0-csp.mjs rewrites. `.js.map` keeps the same source verbatim in
 * `sourcesContent`, which is why the finalizer must patch maps too.
 */
function proxyChunkSource(options: ProxyTemplateOptions = {}): string {
  return (
    '"use strict";\n' +
    'const scriptSrcTemplate = "' +
    (options.scriptSrc ?? PHASE0_CSP_SCRIPT_SRC) +
    '";\n' +
    'const policyPrefix = "' +
    (options.prefix ?? PHASE0_CSP_POLICY_PREFIX) +
    '";\n' +
    'const policyRest = "' +
    (options.rest ?? PHASE0_CSP_POLICY_REST) +
    '";\n' +
    'const prerenderedRoutes = "' +
    (options.routes ?? PHASE0_CSP_PRERENDERED_ROUTES) +
    '";\n' +
    "module.exports = { scriptSrcTemplate, policyPrefix, policyRest, prerenderedRoutes };\n"
  );
}

async function fixture(options: { proxyChunk?: string | null } = {}) {
  const dist = await mkdtemp(join(tmpdir(), "powlshaw-phase0-csp-"));
  builds.push(dist);
  await mkdir(join(dist, "server", "app"), { recursive: true });
  await writeFile(
    join(dist, "server", "app", "index.html"),
    '<script src="/_next/static/boot.js"></script><script-data></script-data>' +
      "<!-- <script>ignored</script> -->" +
      '<script id="ps-epigraph-pool" type="application/json">["哦，对了，甲。","哦，对了，乙。"]</script>' +
      "<script>" +
      THEME_INIT_SCRIPT +
      "</script><script>" +
      PROLOGUE_EPIGRAPH_INIT_SCRIPT +
      "</script><script>" +
      turbopack +
      "</script><script>" +
      boot +
      "</script><script>\r\n" +
      home +
      "</script>",
  );
  await writeFile(
    join(dist, "server", "app", "_not-found.html"),
    "<script>" + boot + "</script><script>" + error + "</script>",
  );
  await writeFile(
    join(dist, "routes-manifest.json"),
    JSON.stringify({
      version: 3,
      headers: [{ source: "/:path*", regex, headers: initialHeaders }],
    }),
  );
  await writeFile(
    join(dist, "prerender-manifest.json"),
    JSON.stringify({
      version: 4,
      routes: {
        "/": { response: "complete" },
        "/about": { response: "complete" },
        "/login": { response: "complete" },
        "/search": { response: "empty" },
      },
      dynamicRoutes: {},
    }),
  );
  if (options.proxyChunk !== null) {
    await mkdir(join(dist, "server", "chunks"), { recursive: true });
    const chunk = options.proxyChunk ?? proxyChunkSource();
    await writeFile(proxyChunkPath(dist), chunk);
    await writeFile(
      proxyChunkPath(dist) + ".map",
      JSON.stringify({ version: 3, sources: ["proxy.ts"], sourcesContent: [chunk] }),
    );
  }
  return dist;
}

function proxyChunkPath(dist: string): string {
  return join(dist, "server", "chunks", "proxy.js");
}

interface FinalizerResult {
  finalized: boolean;
  hashes: number;
  prerenderedRoutes: number;
  patch: { files: number; occurrences: number; skipped: boolean };
}

async function runFinalizer(dist: string, adapter = false): Promise<FinalizerResult> {
  // This deployment helper is plain Node ESM, outside the app's TypeScript graph.
  const path = "../apps/web/scripts/phase0-csp.mjs";
  const { applyPhase0Csp } = (await import(/* @vite-ignore */ path)) as {
    applyPhase0Csp(dist: string, adapter?: boolean): Promise<FinalizerResult>;
  };
  return applyPhase0Csp(dist, adapter);
}

async function readProxyChunk(dist: string): Promise<string> {
  return readFile(proxyChunkPath(dist), "utf8");
}

function expectedScriptSrc(): string {
  return (
    "script-src 'self' " +
    [
      hash(THEME_INIT_SCRIPT),
      hash(PROLOGUE_EPIGRAPH_INIT_SCRIPT),
      hash(turbopack),
      hash(boot),
      hash("\n" + home),
      hash(error),
    ]
      .sort()
      .join(" ")
  );
}

function expectedRouteList(): string {
  return ["/", "/about", "/login", "/feed.xml"].sort().join(",");
}

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.resetModules();
  await Promise.all(builds.splice(0).map((dist) => rm(dist, { recursive: true, force: true })));
});

it("keeps production shells prerendered with V6 media-src and immutable /audio headers", async () => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("R2_ENDPOINT", "https://media-r2.example.com");
  const { default: config } = await import("../apps/web/next.config");
  const routes = await config.headers?.();
  const cspHeader = routes
    ?.find(({ source }) => source === "/:path*")
    ?.headers.find(({ key }) => key === "Content-Security-Policy")?.value;

  expect(config.cacheComponents).toBe(true);
  expect(cspHeader?.split("; ").find((directive) => directive.startsWith("script-src "))).toBe(
    "script-src 'self'",
  );
  expect(cspHeader?.split("; ").find((directive) => directive.startsWith("media-src "))).toBe(
    "media-src 'self' https://media-r2.example.com",
  );
  expect(routes?.some(({ source }) => source === "/audio/:path*")).toBe(true);
});

it("authorizes Flight, Turbopack, THEME_INIT_SCRIPT, and PROLOGUE_EPIGRAPH_INIT_SCRIPT in both manifests and the compiled proxy", async () => {
  const dist = await fixture();
  const vercelManifest = join(dist, "output", "config.json");
  const nextManifest = join(dist, "routes-manifest.json");
  await mkdir(join(dist, "output"));
  await writeFile(
    vercelManifest,
    JSON.stringify({
      version: 3,
      routes: [{ src: "/(.*)", headers: { "content-security-policy": policy }, continue: true }],
    }),
  );

  const result = await runFinalizer(dist, true);
  const [next, vercel, proxy, proxyMap] = await Promise.all([
    readFile(nextManifest, "utf8"),
    readFile(vercelManifest, "utf8"),
    readProxyChunk(dist),
    readFile(proxyChunkPath(dist) + ".map", "utf8"),
  ]);
  const scriptSrc = expectedScriptSrc();
  const expected = policy.replace("script-src 'self'", scriptSrc);
  expect(result).toMatchObject({
    finalized: false,
    hashes: 6,
    prerenderedRoutes: 4,
    patch: { skipped: false },
  });
  expect(JSON.parse(next)).toEqual({
    version: 3,
    headers: [
      { source: "/:path*", regex, headers: [{ key: "Content-Security-Policy", value: expected }] },
    ],
  });
  expect(JSON.parse(vercel)).toEqual({
    version: 3,
    routes: [{ src: "/(.*)", headers: { "content-security-policy": expected }, continue: true }],
  });
  expect(proxy).toContain('const scriptSrcTemplate = "' + scriptSrc + '";');
  expect(proxy).toContain('const policyPrefix = "' + frozenPrefix + '";');
  expect(proxy).toContain('const policyRest = "' + frozenRest + '";');
  expect(proxy).toContain('const prerenderedRoutes = "' + expectedRouteList() + '";');
  for (const placeholder of [
    PHASE0_CSP_SCRIPT_SRC_PLACEHOLDER,
    PHASE0_CSP_POLICY_PREFIX_PLACEHOLDER,
    PHASE0_CSP_POLICY_REST_PLACEHOLDER,
    PHASE0_CSP_PRERENDERED_ROUTES_PLACEHOLDER,
  ]) {
    expect(proxy).not.toContain(placeholder);
    expect(proxyMap).not.toContain(placeholder);
  }
  expect(proxyMap).toContain(scriptSrc);
});

it("freezes only prerendered complete routes plus /feed.xml so dynamic routes keep the nonce", async () => {
  const dist = await fixture();
  await runFinalizer(dist);
  const proxy = await readProxyChunk(dist);
  const routes = /const prerenderedRoutes = "([^"]*)"/.exec(proxy)?.[1]?.split(",") ?? [];
  expect(routes).toEqual(["/", "/about", "/feed.xml", "/login"]);
  expect(routes).not.toContain("/search");
});

it("is a no-op on a finalized build so a CI double build succeeds without losing hashes", async () => {
  const dist = await fixture();
  const vercelManifest = join(dist, "output", "config.json");
  const nextManifest = join(dist, "routes-manifest.json");
  await mkdir(join(dist, "output"));
  await writeFile(
    vercelManifest,
    JSON.stringify({
      version: 3,
      routes: [{ src: "/(.*)", headers: { "content-security-policy": policy }, continue: true }],
    }),
  );
  const first = await runFinalizer(dist, true);
  expect(first.patch.skipped).toBe(false);
  const [next, vercel, proxy] = await Promise.all([
    readFile(nextManifest, "utf8"),
    readFile(vercelManifest, "utf8"),
    readProxyChunk(dist),
  ]);

  const second = await runFinalizer(dist, true);
  expect(second.patch).toMatchObject({ skipped: true, files: 0, occurrences: 0 });
  expect(await readFile(nextManifest, "utf8")).toBe(next);
  expect(await readFile(vercelManifest, "utf8")).toBe(vercel);
  expect(await readProxyChunk(dist)).toBe(proxy);
});

it("fails the build when the compiled proxy chunk lost the CSP placeholder", async () => {
  const dist = await fixture({ proxyChunk: null });
  const nextManifest = join(dist, "routes-manifest.json");
  const before = await readFile(nextManifest, "utf8");
  await expect(runFinalizer(dist)).rejects.toThrow(/Missing __PHASE0_CSP_SCRIPT_SRC__/);
  expect(await readFile(nextManifest, "utf8")).toBe(before);
});

it("fails the build when only part of the CSP template survives in the proxy chunk", async () => {
  const dist = await fixture({
    proxyChunk: '"use strict";\nconst template = "' + PHASE0_CSP_SCRIPT_SRC + '";\n',
  });
  await expect(runFinalizer(dist)).rejects.toThrow(/Missing __PHASE0_CSP_POLICY_PREFIX__/);
});

it("fails the build when the prerendered-routes token is the one that went missing", async () => {
  const dist = await fixture({
    proxyChunk:
      '"use strict";\nconst scriptSrcTemplate = "' +
      PHASE0_CSP_SCRIPT_SRC +
      '";\nconst policyPrefix = "' +
      PHASE0_CSP_POLICY_PREFIX +
      '";\nconst policyRest = "' +
      PHASE0_CSP_POLICY_REST +
      '";\n',
  });
  await expect(runFinalizer(dist)).rejects.toThrow(/Missing __PHASE0_CSP_PRERENDERED_ROUTES__/);
});

it("fails the build when the placeholder survives outside the patched chunks", async () => {
  const dist = await fixture();
  const leftover = join(dist, "server", "app", "leftover.json");
  await writeFile(leftover, JSON.stringify({ note: PHASE0_CSP_SCRIPT_SRC_PLACEHOLDER }));

  await expect(runFinalizer(dist)).rejects.toThrow(/survived finalization in .*leftover\.json/);
});

it("fails the build when the prerender manifest is missing", async () => {
  const dist = await fixture();
  await rm(join(dist, "prerender-manifest.json"));
  await expect(runFinalizer(dist)).rejects.toThrow(/prerender-manifest\.json/);
});

it("patches Vercel output function bundles when the adapter emits them", async () => {
  const dist = await fixture();
  const vercelManifest = join(dist, "output", "config.json");
  const functionBundle = join(dist, "output", "functions", "app", "main.js");
  await mkdir(join(dist, "output", "functions", "app"), { recursive: true });
  await writeFile(
    vercelManifest,
    JSON.stringify({
      version: 3,
      routes: [{ src: "/(.*)", headers: { "content-security-policy": policy }, continue: true }],
    }),
  );
  await writeFile(functionBundle, proxyChunkSource());

  await runFinalizer(dist, true);
  const bundle = await readFile(functionBundle, "utf8");
  const next = JSON.parse(await readFile(join(dist, "routes-manifest.json"), "utf8"));
  const patched = next.headers[0].headers[0].value
    .split("; ")
    .find((directive: string) => directive.startsWith("script-src "));
  expect(bundle).toContain('const scriptSrcTemplate = "' + patched + '";');
  expect(bundle).toContain('const policyPrefix = "' + frozenPrefix + '";');
  expect(bundle).not.toContain(PHASE0_CSP_SCRIPT_SRC_PLACEHOLDER);
});

it("rejects a Turbopack bootstrap that references a non-chunk path", async () => {
  const dist = await fixture();
  const shell = join(dist, "server", "app", "index.html");
  const html = await readFile(shell, "utf8");
  await writeFile(shell, html.replace("static/chunks/3qw2g-bnza932.js", "images/example.svg"));
  await expect(runFinalizer(dist)).rejects.toThrow(/Unexpected inline script/);
});

it("does not publish partial results when the active Vercel output manifest is missing", async () => {
  const dist = await fixture();
  const nextManifest = join(dist, "routes-manifest.json");
  const before = await readFile(nextManifest, "utf8");
  await expect(runFinalizer(dist, true)).rejects.toThrow(/Missing Vercel build output/);
  expect(await readFile(nextManifest, "utf8")).toBe(before);
});

it("fails the build if the default not-found shell is missing", async () => {
  const dist = await fixture();
  await rm(join(dist, "server", "app", "_not-found.html"));
  await expect(runFinalizer(dist)).rejects.toThrow(/not-found/);
});

it("allows a blank or missing index shell because a dynamic / renders per request", async () => {
  const blank = await fixture();
  await writeFile(join(blank, "server", "app", "index.html"), "");
  await expect(runFinalizer(blank)).resolves.toMatchObject({ finalized: false });

  const missing = await fixture();
  await rm(join(missing, "server", "app", "index.html"));
  await expect(runFinalizer(missing)).resolves.toMatchObject({ finalized: false });
});

it("still rejects a non-blank index shell without a Flight payload", async () => {
  const dist = await fixture();
  await writeFile(
    join(dist, "server", "app", "index.html"),
    "<script>" + THEME_INIT_SCRIPT + "</script>",
  );
  await expect(runFinalizer(dist)).rejects.toThrow(
    /Missing prerendered Next Flight scripts in server\/app\/index\.html/,
  );
});

it("rejects a blank default not-found shell even when index is dynamic", async () => {
  const dist = await fixture();
  await writeFile(join(dist, "server", "app", "index.html"), "");
  await writeFile(join(dist, "server", "app", "_not-found.html"), "   ");
  await expect(runFinalizer(dist)).rejects.toThrow(
    /Missing prerendered Next Flight scripts in server\/app\/_not-found\.html/,
  );
});

it("rejects unexpected executable inline scripts but ignores framework JSON data", async () => {
  const accepted = await fixture();
  const acceptedFallback = join(accepted, "server", "pages", "500.html");
  await mkdir(join(accepted, "server", "pages"));
  await writeFile(
    acceptedFallback,
    '<script id="__NEXT_DATA__" type="application/json">{"page":"/_error"}</script>',
  );
  await expect(runFinalizer(accepted)).resolves.toBeDefined();

  const rejected = await fixture();
  const rejectedFallback = join(rejected, "server", "pages", "500.html");
  await mkdir(join(rejected, "server", "pages"));
  await writeFile(rejectedFallback, "<script>globalThis.unexpected = 1</script>");
  await expect(runFinalizer(rejected)).rejects.toThrow(/Unexpected inline script/);
});

it("rejects a Vercel CSP rule that only covers one route", async () => {
  const dist = await fixture();
  await mkdir(join(dist, "output"));
  await writeFile(
    join(dist, "output", "config.json"),
    JSON.stringify({
      version: 3,
      routes: [{ src: "^/$", headers: { "content-security-policy": policy }, continue: true }],
    }),
  );
  await expect(runFinalizer(dist, true)).rejects.toThrow(/catch-all CSP in Vercel/);
});

it("rejects overriding script-src-attr without patching the manifest", async () => {
  const dist = await fixture();
  const manifest = join(dist, "routes-manifest.json");
  const unsafe = (await readFile(manifest, "utf8")).replace(
    policy,
    policy + "; script-src-attr 'unsafe-inline'",
  );
  await writeFile(manifest, unsafe);
  await expect(runFinalizer(dist)).rejects.toThrow(/Unexpected production script policy/);
  expect(await readFile(manifest, "utf8")).toBe(unsafe);
});
