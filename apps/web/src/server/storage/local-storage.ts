import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import {
  assertSafeKey,
  PRIVATE_MEDIA_CACHE_CONTROL,
  type BucketName,
  type PresignGetOptions,
  type PresignOptions,
  type ObjectDigest,
  type PutOptions,
  type StorageProvider,
  type StoredObject,
} from "./types";

export const DEFAULT_LOCAL_STORAGE_ROOT = resolve(
  /* turbopackIgnore: true */ process.env["POWLSHAW_LOCAL_STORAGE_DIR"] ??
    resolve(/* turbopackIgnore: true */ process.cwd(), ".local-storage"),
);

// Both dev handlers and URL signers run in this process. A restart invalidates
// development URLs unless the operator explicitly configures a local secret.
const processLocalSecret = Symbol.for("powlshaw.local-storage-signing-secret");
const devContext = globalThis as typeof globalThis & { [processLocalSecret]?: string };

export function storageSigningSecret(): string {
  return (
    process.env["STORAGE_SIGNING_SECRET"] ||
    (devContext[processLocalSecret] ??= randomBytes(32).toString("hex"))
  );
}

function signingPayload(
  bucket: string,
  key: string,
  method: "GET" | "PUT",
  expiresAt: number,
  overrides?: PresignGetOptions,
): string {
  const base = `${bucket}:${key}:${method}:${expiresAt}`;
  if (overrides?.responseCacheControl === undefined && overrides?.range === undefined) return base;
  return `${base}:${overrides.responseCacheControl ?? ""}:${overrides.range ?? ""}`;
}

export function signStoragePayload(
  secret: string,
  bucket: string,
  key: string,
  method: "GET" | "PUT",
  expiresAt: number,
  overrides?: PresignGetOptions,
): string {
  return createHmac("sha256", secret)
    .update(signingPayload(bucket, key, method, expiresAt, overrides))
    .digest("hex");
}

export function verifyStorageSignature(input: {
  secret: string;
  bucket: string;
  key: string;
  method: "GET" | "PUT";
  expiresAt: number;
  signature: string;
  nowSeconds?: number;
  overrides?: PresignGetOptions;
}): { ok: true } | { ok: false; reason: "expired" | "invalid" } {
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (!Number.isFinite(input.expiresAt) || input.expiresAt < now)
    return { ok: false, reason: "expired" };
  const expected = Buffer.from(
    signStoragePayload(
      input.secret,
      input.bucket,
      input.key,
      input.method,
      input.expiresAt,
      input.overrides,
    ),
    "hex",
  );
  let provided: Buffer;
  try {
    provided = Buffer.from(input.signature, "hex");
  } catch {
    return { ok: false, reason: "invalid" };
  }
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
    return { ok: false, reason: "invalid" };
  }
  return { ok: true };
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Local stand-in for the three R2 buckets (01 §3.2 dual mode). */
export class LocalStorageProvider implements StorageProvider {
  readonly mode = "local" as const;
  readonly root: string;
  readonly secret: string;

  constructor(root = DEFAULT_LOCAL_STORAGE_ROOT, secret = storageSigningSecret()) {
    // turbopackIgnore: the storage root is a runtime path, not a bundled asset.
    this.root = resolve(/* turbopackIgnore: true */ root);
    this.secret = secret;
  }

  private pathFor(bucket: BucketName, key: string): string {
    return join(this.root, bucket, assertSafeKey(key));
  }

  async putObject(
    bucket: BucketName,
    key: string,
    body: Uint8Array,
    options: PutOptions,
  ): Promise<StoredObject> {
    if (options.contentLength !== undefined && options.contentLength !== body.byteLength) {
      throw new Error(
        `content-length mismatch: declared ${options.contentLength}, received ${body.byteLength}`,
      );
    }
    if (body.byteLength === 0) throw new Error("empty uploads are rejected");
    const path = this.pathFor(bucket, key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, body);
    return { bucket, key: assertSafeKey(key), byteSize: body.byteLength, sha256: sha256Hex(body) };
  }

  async getObject(bucket: BucketName, key: string): Promise<Uint8Array | null> {
    try {
      return new Uint8Array(await readFile(this.pathFor(bucket, key)));
    } catch {
      return null;
    }
  }

  async hashObject(bucket: BucketName, key: string): Promise<ObjectDigest | null> {
    try {
      const hash = createHash("sha256");
      let byteSize = 0;
      for await (const chunk of createReadStream(this.pathFor(bucket, key))) {
        hash.update(chunk);
        byteSize += chunk.length;
      }
      return { byteSize, sha256: hash.digest("hex") };
    } catch {
      return null;
    }
  }

  async headObject(bucket: BucketName, key: string): Promise<{ byteSize: number } | null> {
    try {
      const info = await stat(this.pathFor(bucket, key));
      return { byteSize: info.size };
    } catch {
      return null;
    }
  }

  async readPrefix(bucket: BucketName, key: string, length: number): Promise<Uint8Array | null> {
    try {
      const bytes = new Uint8Array(await readFile(this.pathFor(bucket, key)));
      return bytes.subarray(0, Math.max(0, Math.min(length, bytes.byteLength)));
    } catch {
      return null;
    }
  }

  async deleteObject(bucket: BucketName, key: string): Promise<void> {
    await rm(this.pathFor(bucket, key), { force: true });
  }

  private buildUrl(
    bucket: BucketName,
    key: string,
    method: "GET" | "PUT",
    expiresInSeconds: number,
    options: PresignGetOptions = {},
  ): string {
    const expiresAt = Math.floor(Date.now() / 1000) + Math.max(1, Math.min(expiresInSeconds, 3600));
    const safeKey = assertSafeKey(key);
    const responseCacheControl =
      method === "GET" && bucket === "media"
        ? PRIVATE_MEDIA_CACHE_CONTROL
        : options.responseCacheControl;
    let overrides: PresignGetOptions | undefined;
    if (responseCacheControl !== undefined || options.range !== undefined) {
      overrides = {};
      if (responseCacheControl !== undefined) {
        overrides.responseCacheControl = responseCacheControl;
      }
      if (options.range !== undefined) overrides.range = options.range;
    }
    const signature = signStoragePayload(
      this.secret,
      bucket,
      safeKey,
      method,
      expiresAt,
      overrides,
    );
    const encoded = safeKey
      .split("/")
      .map((part) => encodeURIComponent(part))
      .join("/");
    const queryParts = [`expires=${expiresAt}`, `sig=${signature}`];
    if (responseCacheControl !== undefined) {
      queryParts.push(`response-cache-control=${encodeURIComponent(responseCacheControl)}`);
    }
    if (options.range !== undefined) {
      queryParts.push(`range=${encodeURIComponent(options.range)}`);
    }
    return `/api/internal/local-r2/${bucket}/${encoded}?${queryParts.join("&")}`;
  }

  async signGetUrl(
    bucket: BucketName,
    key: string,
    expiresInSeconds: number,
    options?: PresignGetOptions,
  ): Promise<string> {
    return this.buildUrl(bucket, key, "GET", expiresInSeconds, options);
  }

  async signPutUrl(bucket: BucketName, key: string, options: PresignOptions): Promise<string> {
    const base = this.buildUrl(bucket, key, "PUT", options.expiresInSeconds);
    if (options.contentLength === undefined) return base;
    const separator = base.includes("?") ? "&" : "?";
    return `${base}${separator}contentLength=${options.contentLength}`;
  }
}
