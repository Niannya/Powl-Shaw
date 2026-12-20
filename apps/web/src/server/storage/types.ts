export const BUCKETS = ["staging", "media", "backups"] as const;
export type BucketName = (typeof BUCKETS)[number];

export function isBucketName(value: string): value is BucketName {
  return (BUCKETS as readonly string[]).includes(value);
}

export interface PutOptions {
  contentType: string;
  /** Exact byte length declared by the client; storage rejects mismatches. */
  contentLength?: number;
  /** Optional Content-Disposition metadata persisted on the object (e.g. attachment). */
  contentDisposition?: string;
  /** Optional Cache-Control metadata persisted on the object. */
  cacheControl?: string;
}

export interface StoredObject {
  bucket: BucketName;
  key: string;
  byteSize: number;
  sha256: string;
}

export interface PresignOptions {
  expiresInSeconds: number;
  contentLength?: number;
  contentType?: string;
}

/**
 * 01 §5.7 change 4 — private media byte responses (including range responses) must never be
 * cached by a browser or an intermediary.
 */
export const PRIVATE_MEDIA_CACHE_CONTROL = "private, no-store";

export interface PresignGetOptions {
  /**
   * Response cache policy signed into the GET. Private media pins
   * PRIVATE_MEDIA_CACHE_CONTROL regardless of this value.
   */
  responseCacheControl?: string;
  /** Optional Content-Disposition override signed into the GET response. */
  responseContentDisposition?: string;
  /** Optional Content-Type override signed into the GET response. */
  responseContentType?: string;
  /** Optional fixed byte range for the signed GET; the cache policy always survives. */
  range?: string;
}

export interface ObjectDigest {
  byteSize: number;
  sha256: string;
}

export interface StorageProvider {
  readonly mode: "local" | "r2";
  putObject(
    bucket: BucketName,
    key: string,
    body: Uint8Array,
    options: PutOptions,
  ): Promise<StoredObject>;
  getObject(bucket: BucketName, key: string): Promise<Uint8Array | null>;
  headObject(bucket: BucketName, key: string): Promise<{ byteSize: number } | null>;
  /**
   * Optional cheap prefix read used to validate encrypted artifacts without
   * downloading them (for example the age header magic). Providers that cannot
   * range-read may omit it; callers fall back to getObject().
   */
  readPrefix?(bucket: BucketName, key: string, length: number): Promise<Uint8Array | null>;
  /**
   * Optional streaming digest. Ops that must hash large backup artifacts use this
   * when available and fall back to getObject() only for lightweight providers.
   */
  hashObject?(bucket: BucketName, key: string): Promise<ObjectDigest | null>;
  deleteObject(bucket: BucketName, key: string): Promise<void>;
  signGetUrl(
    bucket: BucketName,
    key: string,
    expiresInSeconds: number,
    options?: PresignGetOptions,
  ): Promise<string>;
  /** Optional presigned HEAD URL for direct metadata/size probing (R2/S3). */
  signHeadUrl?(bucket: BucketName, key: string, expiresInSeconds: number): Promise<string>;
  signPutUrl(bucket: BucketName, key: string, options: PresignOptions): Promise<string>;
}

/** 01 §4 R4 — exactly these file names: pure random UUIDv4 + extension. */
export function randomMediaFileName(extension: string): string {
  const normalized = extension.replace(/^\./, "").toLowerCase();
  if (!/^[a-z0-9]{1,8}$/u.test(normalized)) {
    throw new Error(`invalid media extension: ${extension}`);
  }
  return `${crypto.randomUUID()}.${normalized}`;
}

export function assertSafeKey(key: string): string {
  const normalized = key.replace(/\\/g, "/").replace(/^\/+/, "");
  if (
    normalized.length === 0 ||
    normalized.split("/").some((part) => part === ".." || part === ".")
  ) {
    throw new Error(`unsafe storage key: ${key}`);
  }
  return normalized;
}
