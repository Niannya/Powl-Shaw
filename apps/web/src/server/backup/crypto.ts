import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
  type KeyObject,
} from "node:crypto";

/**
 * Pure-Node implementation of the standard age v1 file format (X25519
 * recipient, no armor, no passphrase), interoperable with the reference
 * implementation:
 *
 *   age-encryption.org/v1
 *   -> X25519 <unpadded base64 ephemeral share>
 *   <unpadded base64 ChaCha20-Poly1305 wrapped file key>
 *   --- <unpadded base64 header HMAC>
 *   <16-byte payload nonce><STREAM chunks>
 *
 * Stanza key   = HKDF-SHA256(X25519(ephemeral, recipient), share||recipient, "age-encryption.org/v1/X25519")
 * File key     = 16 random bytes, wrapped with ChaCha20-Poly1305 and an all-zero 12-byte nonce
 * Header MAC   = HMAC-SHA256(HKDF-SHA256(fileKey, "", "header"), header-without-MAC)
 * Payload key  = HKDF-SHA256(fileKey, payloadNonce, "payload")
 * STREAM nonce = 11-byte big-endian counter || 0x01 on the last chunk
 */
const AGE_INTRO = "age-encryption.org/v1";
const CHUNK_SIZE = 64 * 1024;
const BECH32_CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const PKCS8_X25519_PREFIX = Buffer.from("302e020100300506032b656e04220420", "hex");
const SPKI_X25519_PREFIX = Buffer.from("302a300506032b656e032100", "hex");

function polymod(values: number[]): number {
  const generators = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const value of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ value;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= generators[i]!;
  }
  return chk;
}

function hrpExpand(hrp: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < hrp.length; i++) out.push(hrp.charCodeAt(i) >>> 5);
  out.push(0);
  for (let i = 0; i < hrp.length; i++) out.push(hrp.charCodeAt(i) & 31);
  return out;
}

function convertBits(data: number[], from: number, to: number, pad: boolean): number[] {
  let acc = 0;
  let bits = 0;
  const out: number[] = [];
  const maxValue = (1 << to) - 1;
  for (const value of data) {
    if (value < 0 || value >> from !== 0) throw new Error("invalid bech32 data");
    acc = (acc << from) | value;
    bits += from;
    while (bits >= to) {
      bits -= to;
      out.push((acc >>> bits) & maxValue);
    }
  }
  if (pad) {
    if (bits > 0) out.push((acc << (to - bits)) & maxValue);
  } else if (bits >= from || ((acc << (to - bits)) & maxValue) !== 0) {
    throw new Error("invalid bech32 padding");
  }
  return out;
}

function bech32Encode(hrp: string, data: number[]): string {
  // bech32 checksums are defined over the lowercase form; callers may
  // uppercase the finished identity for display.
  const normalized = hrp.toLowerCase();
  const values = [...hrpExpand(normalized), ...data, 0, 0, 0, 0, 0, 0];
  const mod = polymod(values) ^ 1;
  const checksum: number[] = [];
  for (let i = 0; i < 6; i++) checksum.push((mod >>> (5 * (5 - i))) & 31);
  return normalized + "1" + [...data, ...checksum].map((v) => BECH32_CHARSET[v]).join("");
}

function bech32Decode(value: string): { hrp: string; data: number[] } {
  const lower = value.trim().toLowerCase();
  const separator = lower.lastIndexOf("1");
  if (separator < 1 || separator + 7 > lower.length) throw new Error("invalid bech32 string");
  const hrp = lower.slice(0, separator);
  const payload = [...lower.slice(separator + 1)].map((char) => {
    const index = BECH32_CHARSET.indexOf(char);
    if (index < 0) throw new Error("invalid bech32 character");
    return index;
  });
  if (polymod([...hrpExpand(hrp), ...payload]) !== 1) throw new Error("invalid bech32 checksum");
  return { hrp, data: payload.slice(0, -6) };
}

function decodeRecipient(recipient: string): Buffer {
  const { hrp, data } = bech32Decode(recipient);
  if (hrp !== "age") throw new Error("not an age recipient");
  const bytes = Buffer.from(convertBits(data, 5, 8, false));
  if (bytes.length !== 32) throw new Error("age recipient must be 32 bytes");
  return bytes;
}

function decodeIdentity(identity: string): Buffer {
  const { hrp, data } = bech32Decode(identity);
  if (hrp !== "age-secret-key-") throw new Error("not an age identity");
  const bytes = Buffer.from(convertBits(data, 5, 8, false));
  if (bytes.length !== 32) throw new Error("age identity must be 32 bytes");
  return bytes;
}

function publicKeyFromRaw(raw: Buffer): KeyObject {
  return createPublicKey({
    key: Buffer.concat([SPKI_X25519_PREFIX, raw]),
    format: "der",
    type: "spki",
  });
}

function privateKeyFromRaw(raw: Buffer): KeyObject {
  return createPrivateKey({
    key: Buffer.concat([PKCS8_X25519_PREFIX, raw]),
    format: "der",
    type: "pkcs8",
  });
}

function rawPublic(key: KeyObject): Buffer {
  const der = key.export({ format: "der", type: "spki" });
  return Buffer.from(der).subarray(-32);
}

function rawPrivate(key: KeyObject): Buffer {
  const der = key.export({ format: "der", type: "pkcs8" });
  return Buffer.from(der).subarray(-32);
}

function hkdf(ikm: Buffer, salt: Buffer, info: string): Buffer {
  return Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from(info, "utf8"), 32));
}

/** age uses RFC 4648 base64 without padding everywhere in the header. */
function b64(bytes: Buffer): string {
  return bytes.toString("base64").replace(/=+$/, "");
}

function b64decode(value: string): Buffer {
  return Buffer.from(value, "base64");
}

function seal(key: Buffer, nonce: Buffer, plaintext: Buffer): Buffer {
  const cipher = createCipheriv("chacha20-poly1305", key, nonce, { authTagLength: 16 });
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([ciphertext, cipher.getAuthTag()]);
}

function open(key: Buffer, nonce: Buffer, sealed: Buffer): Buffer {
  if (sealed.length < 16) throw new Error("age payload is truncated");
  const ciphertext = sealed.subarray(0, sealed.length - 16);
  const tag = sealed.subarray(sealed.length - 16);
  const decipher = createDecipheriv("chacha20-poly1305", key, nonce, { authTagLength: 16 });
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

/** 11-byte big-endian counter in bytes 0..10, last-chunk flag in byte 11. */
function streamNonce(counter: bigint, last: boolean): Buffer {
  const nonce = Buffer.alloc(12);
  let value = counter;
  for (let i = 10; i >= 0; i--) {
    nonce[i] = Number(value & 0xffn);
    value >>= 8n;
  }
  nonce[11] = last ? 1 : 0;
  return nonce;
}

function streamEncrypt(key: Buffer, plaintext: Buffer): Buffer {
  if (plaintext.length === 0) return seal(key, streamNonce(0n, true), plaintext);
  const chunks: Buffer[] = [];
  let counter = 0n;
  for (let offset = 0; offset < plaintext.length; offset += CHUNK_SIZE) {
    const end = Math.min(offset + CHUNK_SIZE, plaintext.length);
    chunks.push(
      seal(key, streamNonce(counter, end === plaintext.length), plaintext.subarray(offset, end)),
    );
    counter++;
  }
  return Buffer.concat(chunks);
}

function streamDecrypt(key: Buffer, ciphertext: Buffer): Buffer {
  const chunks: Buffer[] = [];
  let offset = 0;
  let counter = 0n;
  while (offset < ciphertext.length) {
    const remaining = ciphertext.length - offset;
    const last = remaining <= CHUNK_SIZE + 16;
    if (remaining < 16) throw new Error("age payload is truncated");
    const size = last ? remaining : CHUNK_SIZE + 16;
    chunks.push(open(key, streamNonce(counter, last), ciphertext.subarray(offset, offset + size)));
    offset += size;
    counter++;
  }
  return Buffer.concat(chunks);
}

export interface AgeIdentity {
  identity: string;
  recipient: string;
}

export function generateAgeIdentity(): AgeIdentity {
  const pair = generateKeyPairSync("x25519");
  const secret = rawPrivate(pair.privateKey);
  const publicKey = rawPublic(pair.publicKey);
  return {
    identity: bech32Encode("AGE-SECRET-KEY-", convertBits([...secret], 8, 5, true)).toUpperCase(),
    recipient: bech32Encode("age", convertBits([...publicKey], 8, 5, true)),
  };
}

/** Accepts either a bare identity or the first AGE-SECRET-KEY line of a key file. */
export function normalizeAgeIdentity(input: string): string {
  for (const line of input.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (/^age-secret-key-/i.test(trimmed)) return trimmed;
  }
  throw new Error("no AGE-SECRET-KEY identity found");
}

function wrapFileKey(
  fileKey: Buffer,
  shared: Buffer,
  ephemeralShare: Buffer,
  recipientRaw: Buffer,
): Buffer {
  const salt = Buffer.concat([ephemeralShare, recipientRaw]);
  const wrapKey = hkdf(shared, salt, "age-encryption.org/v1/X25519");
  return seal(wrapKey, Buffer.alloc(12), fileKey);
}

export function ageEncrypt(plaintext: Uint8Array, recipient: string): Buffer {
  const recipientRaw = decodeRecipient(recipient);
  const ephemeral = generateKeyPairSync("x25519");
  const share = rawPublic(ephemeral.publicKey);
  const shared = diffieHellman({
    privateKey: ephemeral.privateKey,
    publicKey: publicKeyFromRaw(recipientRaw),
  });
  const fileKey = randomBytes(16);
  const wrapped = wrapFileKey(fileKey, shared, share, recipientRaw);
  const stanza = `-> X25519 ${b64(share)}\n${b64(wrapped)}\n`;
  const headerNoMac = Buffer.from(`${AGE_INTRO}\n${stanza}---`, "utf8");
  const mac = createHmac("sha256", hkdf(fileKey, Buffer.alloc(0), "header"))
    .update(headerNoMac)
    .digest();
  const header = Buffer.concat([headerNoMac, Buffer.from(` ${b64(mac)}\n`, "utf8")]);
  const payloadNonce = randomBytes(16);
  const payloadKey = hkdf(fileKey, payloadNonce, "payload");
  return Buffer.concat([header, payloadNonce, streamEncrypt(payloadKey, Buffer.from(plaintext))]);
}

interface Stanza {
  args: string[];
  body: Buffer;
}

function parseStanzas(text: string): Stanza[] {
  const stanzas: Stanza[] = [];
  let current: { args: string[]; lines: Buffer[] } | null = null;
  for (const line of text.split("\n")) {
    if (line.startsWith("-> ")) {
      if (current) stanzas.push({ args: current.args, body: Buffer.concat(current.lines) });
      current = { args: line.slice(3).split(" "), lines: [] };
    } else if (current && line.length > 0) {
      current.lines.push(b64decode(line));
    }
  }
  if (current) stanzas.push({ args: current.args, body: Buffer.concat(current.lines) });
  return stanzas;
}

export function ageDecrypt(ciphertext: Uint8Array, identity: string): Buffer {
  const bytes = Buffer.from(ciphertext);
  const intro = Buffer.from(`${AGE_INTRO}\n`, "utf8");
  if (!bytes.subarray(0, intro.length).equals(intro)) throw new Error("not an age v1 file");
  const marker = bytes.indexOf(Buffer.from("--- "), intro.length);
  if (marker < 0) throw new Error("age header is truncated");
  const macLineEnd = bytes.indexOf(10, marker);
  if (macLineEnd < 0) throw new Error("age header is truncated");
  const headerNoMac = bytes.subarray(0, marker + 3);
  const mac = b64decode(bytes.subarray(marker + 4, macLineEnd).toString("utf8"));
  const stanzas = parseStanzas(bytes.subarray(intro.length, marker).toString("utf8"));

  const secret = decodeIdentity(normalizeAgeIdentity(identity));
  const privateKey = privateKeyFromRaw(secret);
  const recipientRaw = rawPublic(createPublicKey(privateKey));

  let fileKey: Buffer | null = null;
  for (const stanza of stanzas) {
    if (stanza.args.length !== 2 || stanza.args[0] !== "X25519") continue;
    const share = b64decode(stanza.args[1]!);
    if (share.length !== 32 || stanza.body.length !== 32) continue;
    const shared = diffieHellman({ privateKey, publicKey: publicKeyFromRaw(share) });
    const wrapKey = hkdf(
      shared,
      Buffer.concat([share, recipientRaw]),
      "age-encryption.org/v1/X25519",
    );
    try {
      fileKey = open(wrapKey, Buffer.alloc(12), stanza.body);
      break;
    } catch {
      // Try the next X25519 stanza.
    }
  }
  if (fileKey === null) throw new Error("no X25519 stanza matched the identity");

  const expectedMac = createHmac("sha256", hkdf(fileKey, Buffer.alloc(0), "header"))
    .update(headerNoMac)
    .digest();
  if (mac.length !== expectedMac.length || !timingSafeEqual(mac, expectedMac)) {
    throw new Error("age header MAC mismatch");
  }
  const rest = bytes.subarray(macLineEnd + 1);
  if (rest.length < 16) throw new Error("age payload is truncated");
  return streamDecrypt(hkdf(fileKey, rest.subarray(0, 16), "payload"), rest.subarray(16));
}
