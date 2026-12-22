import type { NextConfig } from "next";

function httpsOrigin(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.hostname.includes("*")
    ) {
      return url.origin;
    }
  } catch {
    // Invalid or absent configuration never widens the CSP.
  }
  return undefined;
}

// The staging and media clients use path-style URLs on the same S3 endpoint.
const r2Origin = httpsOrigin(process.env.R2_ENDPOINT);
const productionHttps =
  process.env.VERCEL_ENV === "production" ||
  (!process.env.VERCEL_ENV &&
    process.env.NODE_ENV === "production" &&
    Boolean(httpsOrigin(process.env.NEXT_PUBLIC_SITE_URL)));
const csp = [
  "default-src 'self'",
  // The production build finalizes these headers with hashes of the emitted Flight & authorized inline scripts.
  process.env.NODE_ENV === "development"
    ? "script-src 'self' 'unsafe-inline'"
    : "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  ["img-src 'self' data: blob:", r2Origin].filter(Boolean).join(" "),
  "font-src 'self'",
  ["connect-src 'self'", r2Origin].filter(Boolean).join(" "),
  "worker-src 'self' blob:",
  // V6 (`01 §3.1`, `D20`): allow self-hosted or R2 prologue hidden audio stream.
  ["media-src 'self'", r2Origin].filter(Boolean).join(" "),
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "upgrade-insecure-requests",
].join("; ");

const config: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  outputFileTracingExcludes: {
    "/**": ["./scripts/migrations/**"],
  },
  // Keep Next build type-checking in a worker thread rather than spawning the tsc CLI.
  experimental: { useTypeScriptCli: false, workerThreads: true },
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: csp },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=(), interest-cohort=()",
          },
          ...(productionHttps
            ? [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }]
            : []),
        ],
      },
      ...["fonts", "plates", "textures", "audio", "brand"].map((directory) => ({
        source: "/" + directory + "/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      })),
      ...[
        "favicon.ico",
        "favicon.svg",
        "apple-touch-icon.png",
        "brand-mark.svg",
        "manifest.webmanifest",
      ].map((asset) => ({
        source: "/" + asset,
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=86400, s-maxage=604800, stale-while-revalidate=604800",
          },
        ],
      })),
      ...["offline-shell.html", "offline-shell.js"].map((asset) => ({
        source: "/" + asset,
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400",
          },
        ],
      })),
      {
        source: "/sw.js",
        headers: [
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Service-Worker-Allowed", value: "/" },
        ],
      },
    ];
  },
  async rewrites() {
    return {
      beforeFiles: [
        { source: "/feed.xml", destination: "/api/feed/works" },
        { source: "/salon/feed.xml", destination: "/api/feed/salon" },
        { source: "/authors/:slug/feed.xml", destination: "/api/feed/authors/:slug" },
      ],
      afterFiles: [],
      fallback: [],
    };
  },
};

export default config;
