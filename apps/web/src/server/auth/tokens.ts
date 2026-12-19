/**
 * 01 §4 R5 / 03 §4 R1 — opaque token helpers.
 *
 * Security tokens never leave the server in plaintext except in the cookie or
 * the one-time string handed to an operator. Only their SHA-256 digest is
 * persisted, so a database read cannot replay a session or reset code.
 */
import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

export const RESET_CODE_LENGTH = 12;
export const RESET_CODE_TTL_MINUTES = 15;
export const RESET_CODE_TTL_MS = RESET_CODE_TTL_MINUTES * 60 * 1000;
/** Ambiguous glyphs (`0/O`, `1/I`) are omitted so a code can be read aloud. */
export const RESET_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export const INBOX_RSS_TOKEN_BYTES = 32;
export const INVITE_CODE_MIN_LENGTH = 4;
export const INVITE_CODE_MAX_LENGTH = 64;

export function randomUrlSafeToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function sha256Hex(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

export function constantTimeStringEqual(left: string, right: string): boolean {
  const a = Buffer.from(left, "utf8");
  const b = Buffer.from(right, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** Uppercase and strip spaces/hyphens — "abcd-efgh ijkl" → "ABCDEFGHIJKL". */
export function normalizeResetCode(raw: string): string {
  return raw
    .normalize("NFKC")
    .toUpperCase()
    .replace(/[\s-]+/gu, "");
}

export function isWellFormedResetCode(raw: string): boolean {
  const code = normalizeResetCode(raw);
  if (code.length !== RESET_CODE_LENGTH) return false;
  for (const character of code) {
    if (!RESET_CODE_ALPHABET.includes(character)) return false;
  }
  return true;
}

export function generateResetCode(): string {
  let code = "";
  for (let index = 0; index < RESET_CODE_LENGTH; index += 1) {
    code += RESET_CODE_ALPHABET[randomInt(0, RESET_CODE_ALPHABET.length)];
  }
  return code;
}

export function hashResetCode(raw: string): string {
  return sha256Hex(normalizeResetCode(raw));
}

export function generateInboxRssToken(): string {
  return randomUrlSafeToken(INBOX_RSS_TOKEN_BYTES);
}

/** Raised when the deployment cannot prove where the client IP came from. */
export const UNTRUSTED_CLIENT_IP = "untrusted";
/** Stable bucket key for every request whose client IP cannot be trusted. */
export const UNTRUSTED_IP_HASH = sha256Hex(`ps-ip:${UNTRUSTED_CLIENT_IP}`);

/**
 * Official Cloudflare origin-egress ranges (`https://www.cloudflare.com/ips-v4`
 * and `/ips-v6`). Used strictly to decide whether a platform-attested peer IP
 * (`x-vercel-forwarded-for` / `x-real-ip`) arrived via Cloudflare Proxy so that
 * `cf-connecting-ip` can be trusted without letting direct-to-Vercel callers
 * spoof it.
 */
const CLOUDFLARE_IPV4_CIDRS: ReadonlyArray<readonly [string, number]> = [
  ["173.245.48.0", 20],
  ["103.21.244.0", 22],
  ["103.22.200.0", 22],
  ["103.31.4.0", 22],
  ["141.101.64.0", 18],
  ["108.162.192.0", 18],
  ["190.93.240.0", 20],
  ["188.114.96.0", 20],
  ["197.234.240.0", 22],
  ["198.41.128.0", 17],
  ["162.158.0.0", 15],
  ["104.16.0.0", 13],
  ["104.24.0.0", 14],
  ["172.64.0.0", 13],
  ["131.0.72.0", 22],
];

const CLOUDFLARE_IPV6_CIDRS: ReadonlyArray<readonly [string, number]> = [
  ["2400:cb00::", 32],
  ["2606:4700::", 32],
  ["2803:f800::", 32],
  ["2405:b500::", 32],
  ["2405:8100::", 32],
  ["2a06:98c0::", 29],
  ["2c0f:f248::", 32],
];

function parseIpv4(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    if (part.length > 1 && part.startsWith("0")) return null;
    const octet = Number(part);
    if (octet < 0 || octet > 255) return null;
    value = value * 256 + octet;
  }
  return value >>> 0;
}

function parseIpv6(ip: string): bigint | null {
  const lower = ip.toLowerCase();
  if (!lower.includes(":")) return null;
  const doubleColonParts = lower.split("::");
  if (doubleColonParts.length > 2) return null;

  const parseSegmentList = (raw: string): number[] | null => {
    if (raw.length === 0) return [];
    const tokens = raw.split(":");
    const groups: number[] = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i] ?? "";
      if (token.includes(".")) {
        if (i !== tokens.length - 1) return null;
        const ipv4 = parseIpv4(token);
        if (ipv4 === null) return null;
        groups.push((ipv4 >>> 16) & 0xffff, ipv4 & 0xffff);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
        groups.push(Number.parseInt(token, 16));
      }
    }
    return groups;
  };

  const left = parseSegmentList(doubleColonParts[0] ?? "");
  if (left === null) return null;
  let groups: number[];
  if (doubleColonParts.length === 2) {
    const right = parseSegmentList(doubleColonParts[1] ?? "");
    if (right === null) return null;
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    groups = [...left, ...new Array<number>(missing).fill(0), ...right];
  } else {
    if (left.length !== 8) return null;
    groups = left;
  }

  let value = 0n;
  for (const group of groups) {
    value = (value << 16n) | BigInt(group);
  }
  return value;
}

const CLOUDFLARE_IPV4_NETS = CLOUDFLARE_IPV4_CIDRS.map(([base, prefix]) => {
  const ip = parseIpv4(base)!;
  const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
  return { network: (ip & mask) >>> 0, mask };
});

const CLOUDFLARE_IPV6_NETS = CLOUDFLARE_IPV6_CIDRS.map(([base, prefix]) => {
  const ip = parseIpv6(base)!;
  const shift = BigInt(128 - prefix);
  return { prefixValue: ip >> shift, shift };
});

export function isCloudflareProxyIp(ip: string): boolean {
  const v4 = parseIpv4(ip);
  if (v4 !== null) {
    return CLOUDFLARE_IPV4_NETS.some(({ network, mask }) => (v4 & mask) >>> 0 === network);
  }
  const v6 = parseIpv6(ip);
  if (v6 === null) return false;
  // Unwrap IPv4-mapped IPv6 addresses (`::ffff:a.b.c.d`).
  if (v6 >> 32n === 0xffffn) {
    const mappedV4 = Number(v6 & 0xffffffffn) >>> 0;
    return CLOUDFLARE_IPV4_NETS.some(({ network, mask }) => (mappedV4 & mask) >>> 0 === network);
  }
  return CLOUDFLARE_IPV6_NETS.some(({ prefixValue, shift }) => v6 >> shift === prefixValue);
}

function normalizeCandidateIp(raw: string | null): string | null {
  if (!raw) return null;
  const candidate = (raw.split(",")[0] ?? "").trim();
  if (!/^[0-9a-fA-F:.]{3,45}$/.test(candidate)) return null;
  if (parseIpv4(candidate) === null && parseIpv6(candidate) === null) return null;
  return candidate.toLowerCase();
}

/**
 * M14 — `x-vercel-forwarded-for` / `x-real-ip` are trustworthy only when the
 * platform itself overwrites them. On Vercel that is `VERCEL=1`; a self-hosted
 * deployment behind its own proxy can opt in with `PS_TRUST_PROXY_IP=1` only
 * when that proxy strips client-supplied copies. Everywhere else the headers
 * are attacker-controlled, so all requests collapse into one honest,
 * rate-limited bucket instead of granting a fresh bucket per rotated header.
 */
export function isPlatformClientIpTrusted(): boolean {
  return process.env.VERCEL === "1" || process.env.PS_TRUST_PROXY_IP === "1";
}

/**
 * IP only comes from trusted platform forwarding headers (01 §4 R5).
 * When the platform-attested peer IP is an official Cloudflare Proxy egress IP
 * (or `PS_TRUST_CF_CONNECTING_IP=1`), unwrap `cf-connecting-ip` so visitors
 * behind Cloudflare do not share one rate-limit bucket per edge node; direct
 * callers that spoof `cf-connecting-ip` are ignored. Anything malformed
 * collapses to a single bucket; the hash keeps addresses out of the limiter
 * table and out of logs.
 */
export function clientIpFromHeaders(headers: Headers): string {
  if (!isPlatformClientIpTrusted()) return UNTRUSTED_CLIENT_IP;
  const platformRaw = headers.get("x-vercel-forwarded-for") ?? headers.get("x-real-ip");
  const platformIp = normalizeCandidateIp(platformRaw);
  if (!platformIp) return "unknown";
  if (process.env.PS_TRUST_CF_CONNECTING_IP === "1" || isCloudflareProxyIp(platformIp)) {
    const cfIp = normalizeCandidateIp(headers.get("cf-connecting-ip"));
    if (cfIp) return cfIp;
  }
  return platformIp;
}

export function hashIp(ip: string): string {
  return sha256Hex(`ps-ip:${ip}`);
}
