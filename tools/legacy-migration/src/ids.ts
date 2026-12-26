/**
 * 确定性命名空间 ID（D56）。
 *
 * `deterministicId()`:
 *   sha256("powlshaw:legacy:v1:" + entityType + ":" + legacySourceId)
 *   取前 16 字节（128 bit）放入 130 bit 低位（高 2 位补零），再按 5 bit 一组
 *   编码为 26 字符 Crockford Base32（小写）。首字符恒为 0–7。
 *
 * 该实现只依赖 `node:crypto`，不读时钟、不读随机源，跨进程/跨机器稳定。
 */
import { createHash } from "node:crypto";

export const CROCKFORD_BASE32 = "0123456789abcdefghjkmnpqrstvwxyz";

const ID_PREFIX = "powlshaw:legacy:v1:";
const ID_LENGTH = 26;

export function sha256Hex(input: string | Uint8Array): string {
  return createHash("sha256").update(input).digest("hex");
}

/**
 * Crockford Base32（小写）编码 130 bit。
 * 前 2 位为零位，因此 26 字符中的首字符只可能是 0–7。
 */
export function encodeCrockfordBase32(digest: Uint8Array): string {
  if (digest.length < 16) {
    throw new Error(`encodeCrockfordBase32: need at least 16 bytes, got ${digest.length}`);
  }
  let value = 0n;
  for (let i = 0; i < 16; i += 1) {
    const byte = digest[i];
    if (byte === undefined) throw new Error("encodeCrockfordBase32: unreachable");
    value = (value << 8n) | BigInt(byte);
  }
  // 128 bit 原值直接放进 130 bit 低位，高 2 位为零 → 26 * 5 bit。
  let out = "";
  for (let i = ID_LENGTH - 1; i >= 0; i -= 1) {
    const index = Number((value >> BigInt(i * 5)) & 31n);
    out += CROCKFORD_BASE32[index] ?? "0";
  }
  return out;
}

/** 26 字符确定性 ID；大小写不敏感（输入 entityType/sourceId 原样参与哈希）。 */
export function deterministicId(entityType: string, legacySourceId: string): string {
  const digest = createHash("sha256")
    .update(`${ID_PREFIX}${entityType}:${legacySourceId}`, "utf8")
    .digest();
  return encodeCrockfordBase32(digest.subarray(0, 16));
}

/** 稳定的 8 位短哈希（小写 hex），用于 slug 后缀。 */
export function shortHash8(text: string): string {
  return sha256Hex(text).slice(0, 8);
}

/** 仅用于测试/诊断：验证字符串是否为 26 位 Crockford Base32。 */
export function isDeterministicId(value: string): boolean {
  return value.length === ID_LENGTH && /^[0-7][0-9a-hjkmnp-tv-z]{25}$/.test(value);
}
