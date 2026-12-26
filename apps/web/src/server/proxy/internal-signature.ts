import { createHmac, timingSafeEqual } from "node:crypto";

export const INTERNAL_REWRITE_HEADER = "x-ps-internal-rewrite";
export const INTERNAL_HEADER_PREFIX = "x-ps-internal-";
export const INTERNAL_SIGNATURE_WINDOW_SECONDS = 5;

export const PRIVATE_CACHE_CONTROL = "private, no-store, no-cache, must-revalidate, max-age=0";
export const PRIVATE_PRAGMA = "no-cache";
export const PRIVATE_VARY = "Cookie";
export const PRIVATE_ROBOTS = "noindex, nofollow, noarchive";
export const NOINDEX_ROBOTS = "noindex, nofollow";

export const FORBIDDEN_TARGET = "/_forbidden";
export const LOGIN_FALLBACK = "/home";

const NEXT_PATH_PATTERN = /^\/(?!\/|\\)/;

/** Validates a post-login redirect target; rejects protocol-relative and backslash paths. */
export function safeNextPath(value: string | null | undefined): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 2048) return LOGIN_FALLBACK;
  if (!NEXT_PATH_PATTERN.test(value)) return LOGIN_FALLBACK;
  if (/[\u0000-\u001f]/.test(value)) return LOGIN_FALLBACK;
  return value;
}

function hmac(secret: string, payload: string): Buffer {
  return createHmac("sha256", secret).update(payload, "utf8").digest();
}

function constantTimeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function encodePath(path: string): string {
  return Buffer.from(path, "utf8").toString("base64url");
}

function decodePath(encoded: string): string | null {
  try {
    return Buffer.from(encoded, "base64url").toString("utf8");
  } catch {
    return null;
  }
}

export interface RewriteSignatureInput {
  secret: string;
  targetPath: string;
  nowSeconds: number;
}

/** Header format: v1.<ts>.<pathB64>.<hmac(targetPath:ts)> */
export function signInternalRewrite(input: RewriteSignatureInput): string {
  const payload = `${input.targetPath}:${input.nowSeconds}`;
  const signature = hmac(input.secret, payload).toString("base64url");
  return `v1.${input.nowSeconds}.${encodePath(input.targetPath)}.${signature}`;
}

export interface VerifyRewriteInput {
  secret: string;
  value: string | null | undefined;
  expectedTargetPath: string;
  nowSeconds: number;
}

export function verifyInternalRewrite(input: VerifyRewriteInput): boolean {
  if (!input.value) return false;
  const parts = input.value.split(".");
  if (parts.length !== 4 || parts[0] !== "v1") return false;
  const ts = Number(parts[1]);
  if (
    !Number.isInteger(ts) ||
    ts <= 0 ||
    Math.abs(input.nowSeconds - ts) > INTERNAL_SIGNATURE_WINDOW_SECONDS
  ) {
    return false;
  }
  const targetPath = decodePath(parts[2] ?? "");
  if (targetPath === null || targetPath !== input.expectedTargetPath) return false;
  const expected = hmac(input.secret, `${targetPath}:${ts}`).toString("base64url");
  return constantTimeEqual(expected, parts[3] ?? "");
}

/**
 * Proxy-internal headers never reach a render. The signed user header was
 * removed in V6.1 (no consumer existed, and a cacheable copy could replay one
 * request's actor into another); the prefix sweep stays as a defence in depth
 * so an upstream that still sets any `x-ps-internal-*` value is stripped.
 */
export function stripInternalHeaders(headers: Headers): void {
  const doomed: string[] = [];
  headers.forEach((_value, key) => {
    if (key.toLowerCase().startsWith(INTERNAL_HEADER_PREFIX)) doomed.push(key);
  });
  for (const key of doomed) headers.delete(key);
}

export function applyPrivateNoStore(headers: Headers): Headers {
  headers.set("cache-control", PRIVATE_CACHE_CONTROL);
  headers.set("pragma", PRIVATE_PRAGMA);
  headers.set("vary", PRIVATE_VARY);
  headers.set("x-robots-tag", PRIVATE_ROBOTS);
  return headers;
}

export function applyNoindex(headers: Headers): Headers {
  headers.set("x-robots-tag", NOINDEX_ROBOTS);
  return headers;
}

/** Parses a Cookie header without depending on Next.js request objects. */
export function readRequestCookie(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const trimmed = part.trim();
    const index = trimmed.indexOf("=");
    if (index <= 0) continue;
    if (trimmed.slice(0, index) !== name) continue;
    const raw = trimmed.slice(index + 1);
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return null;
}

export interface ClearedCookie {
  name: string;
  httpOnly: boolean;
  maxAge: 0;
  path: "/";
  sameSite: "lax";
  secure: boolean;
}

export function clearedSessionCookies(secure: boolean): ClearedCookie[] {
  return [
    { name: "ps_session", httpOnly: true, maxAge: 0, path: "/", sameSite: "lax", secure },
    { name: "ps_logged_in", httpOnly: false, maxAge: 0, path: "/", sameSite: "lax", secure },
  ];
}
