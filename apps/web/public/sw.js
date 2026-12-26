/*
 * PowlShaw Safe Static-Asset Service Worker (`docs/specs/mobile-app/spec.md`)
 *
 * Strictly caches ONLY immutable/public static assets (self-hosted CJK fonts,
 * Next.js static chunks, brand/plate/texture imagery, and manifest metadata)
 * to eliminate multi-MB font reloads on weak mobile connections.
 *
 * NEVER caches HTML documents, `/api/*`, authenticated/private routes, or any
 * response carrying `Set-Cookie` / `private` / `no-store` headers — preserving
 * per-request CSP nonces, blind-review isolation, and co-reading spoiler locks.
 */

const CACHE_NAME = "powlshaw-static-v5";
const MAX_CACHE_ENTRIES = 260;
const OFFLINE_SHELL_PATH = "/offline-shell.html";
const OFFLINE_SHELL_SCRIPT_PATH = "/offline-shell.js";
const PINNED_CACHE_PATHS = new Set([OFFLINE_SHELL_PATH, OFFLINE_SHELL_SCRIPT_PATH]);

const STATIC_PREFIXES = [
  "/_next/static/",
  "/fonts/",
  "/brand/",
  "/plates/",
  "/textures/",
  "/audio/",
];
const SWR_PREFIXES = ["/plates/", "/brand/"];
const STATIC_EXACT_PATHS = new Set([
  "/favicon.ico",
  "/favicon.svg",
  "/brand-mark.svg",
  "/apple-touch-icon.png",
  "/manifest.webmanifest",
  OFFLINE_SHELL_PATH,
  OFFLINE_SHELL_SCRIPT_PATH,
]);

function isCacheableStaticPath(pathname) {
  if (STATIC_EXACT_PATHS.has(pathname)) return true;
  return STATIC_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

function shouldRevalidate(pathname) {
  if (STATIC_EXACT_PATHS.has(pathname)) return true;
  return SWR_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

function isSafeToStore(response) {
  if (!response || response.status !== 200 || response.type !== "basic") return false;
  const cacheControl = (response.headers.get("cache-control") || "").toLowerCase();
  if (cacheControl.includes("private") || cacheControl.includes("no-store")) return false;
  if (response.headers.has("set-cookie")) return false;
  return true;
}

let trimCachePending = null;

async function trimCache(cache) {
  if (trimCachePending) return trimCachePending;
  trimCachePending = (async () => {
    const keys = await cache.keys();
    const nonFontEvictable = [];
    const fontEvictable = [];
    for (const req of keys) {
      let pathname = "";
      try {
        pathname = new URL(req.url).pathname;
      } catch {
        nonFontEvictable.push(req);
        continue;
      }
      if (PINNED_CACHE_PATHS.has(pathname)) continue;
      // Keep self-hosted CJK fonts alive ahead of chunk/avatar churn on slow mobile connections.
      if (pathname.startsWith("/fonts/")) {
        fontEvictable.push(req);
      } else {
        nonFontEvictable.push(req);
      }
    }
    const evictable = nonFontEvictable.concat(fontEvictable);
    if (evictable.length <= MAX_CACHE_ENTRIES) return;
    const excess = evictable.length - MAX_CACHE_ENTRIES;
    await Promise.all(evictable.slice(0, excess).map((req) => cache.delete(req)));
  })().finally(() => {
    trimCachePending = null;
  });
  return trimCachePending;
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then(async (cache) => {
        // Core offline shell MUST cache cleanly before activating; failing here preserves the existing working SW cache.
        await Promise.all(
          [OFFLINE_SHELL_PATH, OFFLINE_SHELL_SCRIPT_PATH].map(async (assetPath) => {
            const res = await fetch(assetPath, { cache: "no-store" });
            if (!isSafeToStore(res)) {
              throw new Error("Failed to precache offline shell asset: " + assetPath);
            }
            await cache.put(assetPath, res);
          }),
        );
        // Optional brand icons stay best-effort so weak networks never block SW upgrades.
        await Promise.all(
          ["/favicon.svg", "/brand-mark.svg"].map((assetPath) =>
            fetch(assetPath, { cache: "no-store" })
              .then((res) => (isSafeToStore(res) ? cache.put(assetPath, res) : undefined))
              .catch(() => undefined),
          ),
        );
      })
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith("powlshaw-static-") && key !== CACHE_NAME)
            .map((key) => caches.delete(key)),
        ),
      )
      .catch(() => undefined)
      .then(() => self.clients.claim()),
  );
});

async function storeStatic(cache, request, response) {
  if (!isSafeToStore(response)) return;
  await cache.put(request, response.clone());
  await trimCache(cache);
}

async function serveStatic(request, pathname) {
  let cache;
  let cached;
  try {
    cache = await caches.open(CACHE_NAME);
    cached = await cache.match(request);
  } catch {
    return { response: await fetch(request) };
  }

  if (cached) {
    const update = shouldRevalidate(pathname)
      ? fetch(request).then((fresh) => storeStatic(cache, request, fresh))
      : undefined;
    return { response: cached, update };
  }

  const response = await fetch(request);
  return { response, update: storeStatic(cache, request, response) };
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET" || request.headers.has("range")) return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  if (url.origin !== self.location.origin) return;

  // Offline navigation fallback strictly for `/offline`: never caches dynamic user HTML (`P2-09`),
  // falls back to the public static shell only when the network is unreachable.
  if (request.mode === "navigate" && url.pathname === "/offline") {
    event.respondWith(
      fetch(request)
        .catch(async () => {
          const cache = await caches.open(CACHE_NAME);
          return (await cache.match(OFFLINE_SHELL_PATH)) ?? Response.error();
        })
        .catch(() => Response.error()),
    );
    return;
  }

  if (!isCacheableStaticPath(url.pathname)) return;

  // Register both promises during dispatch. Writes may outlive the response.
  const result = serveStatic(request, url.pathname);
  event.respondWith(result.then(({ response }) => response));
  event.waitUntil(result.then(({ update }) => update).catch(() => undefined));
});
