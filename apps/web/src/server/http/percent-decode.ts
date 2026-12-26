/**
 * M10 — malformed percent-encoding must never surface as a 500.
 *
 * Next already decodes a route param once; handlers that decode again (to
 * support double-encoded file names) can receive a lone `%` from a request
 * like `/api/media/works/%25/x.png`, and `decodeURIComponent` throws
 * `URIError: URI malformed` for it. This helper turns that throw into `null`
 * so the caller can answer 404/401 instead of crashing the handler.
 */
export function tryDecodeURIComponent(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

/** Decodes every path segment, returning `null` as soon as one is malformed. */
export function tryDecodePathSegments(segments: readonly string[]): string[] | null {
  const decoded: string[] = [];
  for (const segment of segments) {
    const value = tryDecodeURIComponent(segment);
    if (value === null) return null;
    decoded.push(value);
  }
  return decoded;
}
