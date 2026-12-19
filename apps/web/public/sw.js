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

const CACHE_NAME = "powlshaw-static-v2";
const MAX_CACHE_ENTRIES = 180;

const STATIC_PREFIXES = ["/_next/static/", "/fonts/", "/brand/", "/plates/", "/textures/"];
const SWR_PREFIXES = ["/plates/", "/brand/"];
const STATIC_EXACT_PATHS = new Set([
  "/favicon.ico",
  "/favicon.svg",
  "/apple-touch-icon.png",
  "/manifest.webmanifest",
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

async function trimCache(cache) {
  const keys = await cache.keys();
  if (keys.length <= MAX_CACHE_ENTRIES) return;
  const excess = keys.length - MAX_CACHE_ENTRIES;
  await Promise.all(keys.slice(0, excess).map((req) => cache.delete(req)));
}

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  if (url.origin !== self.location.origin) return;
  if (!isCacheableStaticPath(url.pathname)) return;

  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      const cached = await cache.match(request);
      if (cached) {
        // Revalidate non-hashed manifest/icons/brand/plate assets silently in the background.
        if (shouldRevalidate(url.pathname)) {
          void fetch(request)
            .then((fresh) => {
              if (isSafeToStore(fresh)) {
                return cache.put(request, fresh.clone()).then(() => trimCache(cache));
              }
              return undefined;
            })
            .catch(() => {});
        }
        return cached;
      }

      const networkResponse = await fetch(request);
      if (isSafeToStore(networkResponse)) {
        void cache
          .put(request, networkResponse.clone())
          .then(() => trimCache(cache))
          .catch(() => {});
      }
      return networkResponse;
    }),
  );
});
