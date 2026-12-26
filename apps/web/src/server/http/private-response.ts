/**
 * P2 — private JSON responses share the 01 §4 R5 cache contract.
 *
 * Every authenticated or non-public route calls `withPrivateNoStore()`; valid
 * sessions must never be served from the edge cache. `Vary: Cookie` is part of
 * the contract because the cookie is the credential.
 */
import { applyPrivateNoStore } from "../proxy/internal-signature";

export { PRIVATE_CACHE_CONTROL, PRIVATE_PRAGMA, PRIVATE_VARY } from "../proxy/internal-signature";

/** Returns the same Headers instance with the private no-store contract applied. */
export function withPrivateNoStore(headers: Headers = new Headers()): Headers {
  return applyPrivateNoStore(headers);
}

export function privateJsonHeaders(extra?: HeadersInit): Headers {
  const headers = new Headers(extra);
  return withPrivateNoStore(headers);
}

/** Response helper for route handlers that do not need NextResponse features. */
export function privateJson(body: unknown, status = 200, extra?: HeadersInit): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: withPrivateNoStore(
      new Headers({ "content-type": "application/json", ...toObject(extra) }),
    ),
  });
}

function toObject(init: HeadersInit | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!init) return result;
  new Headers(init).forEach((value, key) => {
    result[key] = value;
  });
  return result;
}
