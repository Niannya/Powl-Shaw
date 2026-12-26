import { connection, NextResponse } from "next/server";

/**
 * Lightweight zero-DB reachability probe for weak Mainland China networks and
 * Capacitor native offline-center line diagnostics (`offline.html`).
 *
 * Strictly reflects CORS headers ONLY for bundled Capacitor shell origins
 * (`https://localhost`, `capacitor://localhost`) so the native offline shell can
 * verify real HTTP 200 status (catching 502/503/522/524 gateway outages instead
 * of opaque `no-cors` false positives) without opening wildcard cross-origin access.
 */
const ALLOWED_SHELL_ORIGINS = new Set(["https://localhost", "capacitor://localhost"]);

function pingHeaders(request: Request): Headers {
  const headers = new Headers({
    "cache-control": "no-store, max-age=0",
    "x-content-type-options": "nosniff",
    vary: "Origin",
  });
  const origin = request.headers.get("origin");
  if (origin && ALLOWED_SHELL_ORIGINS.has(origin)) {
    headers.set("access-control-allow-origin", origin);
    headers.set("access-control-allow-methods", "GET, HEAD, OPTIONS");
    headers.set("access-control-max-age", "3600");
  }
  return headers;
}

export async function GET(request: Request): Promise<Response> {
  await connection();
  const headers = pingHeaders(request);
  headers.set("content-type", "application/json");
  return new NextResponse(JSON.stringify({ ok: true, ts: Date.now() }), {
    status: 200,
    headers,
  });
}

export async function HEAD(request: Request): Promise<Response> {
  await connection();
  return new NextResponse(null, {
    status: 200,
    headers: pingHeaders(request),
  });
}

export async function OPTIONS(request: Request): Promise<Response> {
  await connection();
  return new NextResponse(null, {
    status: 204,
    headers: pingHeaders(request),
  });
}
