/**
 * 01 §4 R5 / 03 §4 R1 — Node native scrypt password hashing.
 *
 * Stored format: `scrypt$N$r$p$<saltBase64url>$<hashBase64url>`.
 * The cost parameters travel with the digest so a later rehash can upgrade
 * them without a schema change. Parsing is bounded so a tampered row cannot
 * turn a login attempt into an unbounded memory/CPU allocation.
 */
import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { ScryptOptions } from "node:crypto";

const scryptAsync = promisify(scryptCallback) as (
  password: string,
  salt: Buffer,
  keyLength: number,
  options: ScryptOptions,
) => Promise<Buffer>;

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 200;
export const PASSWORD_HASH_ALGORITHM = "scrypt";

export const SCRYPT_PARAMS = Object.freeze({
  N: 16_384,
  r: 8,
  p: 1,
  keyLength: 64,
} as const);

const SALT_BYTES = 16;
const MAX_COST_N = 1 << 20;
const MAX_COST_R = 32;
const MAX_COST_P = 16;
const MAX_KEY_LENGTH = 128;

export interface ScryptCost {
  N: number;
  r: number;
  p: number;
  keyLength: number;
}

function maxmemFor(cost: ScryptCost): number {
  // scrypt needs roughly 128 * N * r bytes; add headroom and stay above 32 MiB.
  const needed = 128 * cost.N * cost.r * cost.p + 8 * 1024 * 1024;
  return Math.max(64 * 1024 * 1024, needed);
}

/** Length-only check; composition rules are intentionally not imposed. */
export function isAcceptablePassword(password: unknown): password is string {
  return (
    typeof password === "string" &&
    password.length >= PASSWORD_MIN_LENGTH &&
    password.length <= PASSWORD_MAX_LENGTH
  );
}

export async function hashPassword(
  password: string,
  params: ScryptCost = SCRYPT_PARAMS,
): Promise<string> {
  if (!isAcceptablePassword(password)) {
    throw new RangeError("password_length_out_of_bounds");
  }
  const salt = randomBytes(SALT_BYTES);
  const derived = await scryptAsync(password, salt, params.keyLength, {
    N: params.N,
    r: params.r,
    p: params.p,
    maxmem: maxmemFor(params),
  });
  return [
    PASSWORD_HASH_ALGORITHM,
    params.N,
    params.r,
    params.p,
    salt.toString("base64url"),
    derived.toString("base64url"),
  ].join("$");
}

interface ParsedPasswordHash {
  cost: ScryptCost;
  salt: Buffer;
  digest: Buffer;
}

function parsePasswordHash(hash: string): ParsedPasswordHash | null {
  const parts = hash.split("$");
  if (parts.length !== 6 || parts[0] !== PASSWORD_HASH_ALGORITHM) return null;
  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  if (
    !Number.isInteger(N) ||
    !Number.isInteger(r) ||
    !Number.isInteger(p) ||
    N < 2 ||
    N > MAX_COST_N ||
    r < 1 ||
    r > MAX_COST_R ||
    p < 1 ||
    p > MAX_COST_P
  ) {
    return null;
  }
  let salt: Buffer;
  let digest: Buffer;
  try {
    salt = Buffer.from(parts[4] ?? "", "base64url");
    digest = Buffer.from(parts[5] ?? "", "base64url");
  } catch {
    return null;
  }
  if (salt.length < 8 || salt.length > 64) return null;
  if (digest.length < 32 || digest.length > MAX_KEY_LENGTH) return null;
  return { cost: { N, r, p, keyLength: digest.length }, salt, digest };
}

/** Constant-time verification; malformed digests fail closed. */
export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  if (typeof password !== "string" || password.length === 0) return false;
  if (password.length > PASSWORD_MAX_LENGTH) return false;
  const parsed = parsePasswordHash(hash);
  if (!parsed) return false;
  const derived = await scryptAsync(password, parsed.salt, parsed.cost.keyLength, {
    N: parsed.cost.N,
    r: parsed.cost.r,
    p: parsed.cost.p,
    maxmem: maxmemFor(parsed.cost),
  });
  if (derived.length !== parsed.digest.length) return false;
  return timingSafeEqual(derived, parsed.digest);
}

/** True when an existing digest still uses the active cost parameters. */
export function passwordHashNeedsRehash(hash: string): boolean {
  const parsed = parsePasswordHash(hash);
  if (!parsed) return true;
  return (
    parsed.cost.N !== SCRYPT_PARAMS.N ||
    parsed.cost.r !== SCRYPT_PARAMS.r ||
    parsed.cost.p !== SCRYPT_PARAMS.p
  );
}
