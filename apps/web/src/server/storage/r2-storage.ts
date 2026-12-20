import { createHash } from "node:crypto";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import {
  assertSafeKey,
  PRIVATE_MEDIA_CACHE_CONTROL,
  type BucketName,
  type ObjectDigest,
  type PresignGetOptions,
  type PresignOptions,
  type PutOptions,
  type StorageProvider,
  type StoredObject,
} from "./types";

export interface BucketCredential {
  accessKeyId: string;
  secretAccessKey: string;
}

export interface R2BucketConfig {
  name: string;
  /**
   * 01 §3.2 / R8 — each bucket may use a dedicated credential. The backups
   * bucket is written with a write-only key and read with a read-only key so
   * no single token can both destroy and validate a backup.
   */
  credentials?: BucketCredential;
}

export interface R2Config {
  endpoint: string;
  /** Shared credential fallback; bucket-specific credentials take precedence. */
  accessKeyId?: string;
  secretAccessKey?: string;
  buckets: Record<BucketName, string | R2BucketConfig>;
  region?: string;
}

function credentialFromEnv(env: NodeJS.ProcessEnv, prefix: string): BucketCredential | undefined {
  const accessKeyId = env[`${prefix}_ACCESS_KEY_ID`];
  const secretAccessKey = env[`${prefix}_SECRET_ACCESS_KEY`];
  if (!accessKeyId || !secretAccessKey) return undefined;
  return { accessKeyId, secretAccessKey };
}

function bucketNameOf(entry: string | R2BucketConfig): string {
  return typeof entry === "string" ? entry : entry.name;
}

export function r2ConfigFromEnv(env: NodeJS.ProcessEnv = process.env): R2Config | null {
  const endpoint = env["R2_ENDPOINT"];
  const staging = env["R2_BUCKET_STAGING"];
  const media = env["R2_BUCKET_MEDIA"];
  const backups = env["R2_BUCKET_BACKUPS"];
  if (!endpoint || !staging || !media || !backups) return null;
  const shared = credentialFromEnv(env, "R2");
  const buckets = {} as Record<BucketName, R2BucketConfig>;
  const names: Record<BucketName, string> = { staging, media, backups };
  for (const bucket of ["staging", "media", "backups"] as const) {
    const own = credentialFromEnv(env, `R2_${bucket.toUpperCase()}`);
    const credentials =
      own ??
      shared ??
      (bucket === "backups" ? credentialFromEnv(env, "R2_BACKUPS_READONLY") : undefined);
    if (!credentials) return null;
    buckets[bucket] = { name: names[bucket], credentials };
  }
  return {
    endpoint,
    ...(shared ? { accessKeyId: shared.accessKeyId, secretAccessKey: shared.secretAccessKey } : {}),
    buckets,
    ...(env["R2_REGION"] ? { region: env["R2_REGION"] } : {}),
  };
}

/**
 * 01 §3.2 — the cleanup gate must read the backups bucket with a credential
 * that cannot write or delete. Never fall back to app or publisher credentials.
 */
export function r2BackupReadConfigFromEnv(env: NodeJS.ProcessEnv = process.env): R2Config | null {
  const base = r2ConfigFromEnv(env);
  const read = credentialFromEnv(env, "R2_BACKUPS_READONLY");
  if (!base || !read) return null;
  const otherCredentials = ["R2", "R2_STAGING", "R2_MEDIA", "R2_BACKUPS", "R2_BACKUPS_WRITE"];
  if (otherCredentials.some((prefix) => env[`${prefix}_ACCESS_KEY_ID`] === read.accessKeyId)) {
    return null;
  }
  return {
    ...base,
    buckets: {
      ...base.buckets,
      backups: { name: bucketNameOf(base.buckets.backups), credentials: read },
    },
  };
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Production cloud mode: Cloudflare R2 through the S3 API. */
export class R2StorageProvider implements StorageProvider {
  readonly mode = "r2" as const;
  private readonly clients = new Map<string, S3Client>();
  private readonly config: R2Config;

  constructor(config: R2Config) {
    this.config = config;
  }

  private clientFor(bucket: BucketName): S3Client {
    const entry = this.config.buckets[bucket];
    const credentials =
      (typeof entry === "string" ? undefined : entry.credentials) ??
      (this.config.accessKeyId && this.config.secretAccessKey
        ? { accessKeyId: this.config.accessKeyId, secretAccessKey: this.config.secretAccessKey }
        : undefined);
    const cacheKey = `${bucket}:${credentials?.accessKeyId ?? "default"}`;
    const existing = this.clients.get(cacheKey);
    if (existing) return existing;
    const client = new S3Client({
      region: this.config.region ?? "auto",
      endpoint: this.config.endpoint,
      // Keep presigned URLs on the single R2_ENDPOINT origin allowed by CSP (`next.config.ts`),
      // and avoid embedding empty-payload CRC32 query checksums into browser presigned PUTs.
      forcePathStyle: true,
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
      ...(credentials ? { credentials } : {}),
    });
    this.clients.set(cacheKey, client);
    return client;
  }

  private bucketName(bucket: BucketName): string {
    return bucketNameOf(this.config.buckets[bucket]);
  }

  async putObject(
    bucket: BucketName,
    key: string,
    body: Uint8Array,
    options: PutOptions,
  ): Promise<StoredObject> {
    const safeKey = assertSafeKey(key);
    if (options.contentLength !== undefined && options.contentLength !== body.byteLength) {
      throw new Error(
        `content-length mismatch: declared ${options.contentLength}, received ${body.byteLength}`,
      );
    }
    await this.clientFor(bucket).send(
      new PutObjectCommand({
        Bucket: this.bucketName(bucket),
        Key: safeKey,
        Body: body,
        ContentType: options.contentType,
        ContentLength: body.byteLength,
        ...(options.contentDisposition ? { ContentDisposition: options.contentDisposition } : {}),
        ...(options.cacheControl ? { CacheControl: options.cacheControl } : {}),
      }),
    );
    return { bucket, key: safeKey, byteSize: body.byteLength, sha256: sha256Hex(body) };
  }

  /** Read the ciphertext and its creation metadata from the same object version. */
  async read(key: string): Promise<{ bytes: Uint8Array; metadata: Record<string, string> } | null> {
    try {
      const result = await this.clientFor("backups").send(
        new GetObjectCommand({ Bucket: this.bucketName("backups"), Key: assertSafeKey(key) }),
      );
      if (!result.Body) throw new Error(`missing backup response body: ${key}`);
      return { bytes: await result.Body.transformToByteArray(), metadata: result.Metadata ?? {} };
    } catch (error) {
      if ((error as { name?: string }).name === "NoSuchKey") return null;
      throw error;
    }
  }

  /** Never replace an existing object, including when another writer wins a race. */
  async create(
    key: string,
    bytes: Uint8Array,
    metadata?: Record<string, string>,
  ): Promise<boolean> {
    try {
      await this.clientFor("backups").send(
        new PutObjectCommand({
          Bucket: this.bucketName("backups"),
          Key: assertSafeKey(key),
          Body: bytes,
          ContentType: "application/octet-stream",
          ContentLength: bytes.byteLength,
          IfNoneMatch: "*",
          ...(metadata ? { Metadata: metadata } : {}),
        }),
      );
      return true;
    } catch (error) {
      if (
        (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 412
      ) {
        return false;
      }
      throw error;
    }
  }

  async getObject(bucket: BucketName, key: string): Promise<Uint8Array | null> {
    try {
      const result = await this.clientFor(bucket).send(
        new GetObjectCommand({ Bucket: this.bucketName(bucket), Key: assertSafeKey(key) }),
      );
      if (!result.Body) return null;
      return await result.Body.transformToByteArray();
    } catch {
      return null;
    }
  }

  async hashObject(bucket: BucketName, key: string): Promise<ObjectDigest | null> {
    try {
      const result = await this.clientFor(bucket).send(
        new GetObjectCommand({ Bucket: this.bucketName(bucket), Key: assertSafeKey(key) }),
      );
      if (!result.Body) return null;
      const hash = createHash("sha256");
      let byteSize = 0;
      for await (const chunk of result.Body as unknown as AsyncIterable<Uint8Array>) {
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
      const result = await this.clientFor(bucket).send(
        new HeadObjectCommand({ Bucket: this.bucketName(bucket), Key: assertSafeKey(key) }),
      );
      return { byteSize: Number(result.ContentLength ?? 0) };
    } catch {
      return null;
    }
  }

  async readPrefix(bucket: BucketName, key: string, length: number): Promise<Uint8Array | null> {
    const size = Math.max(0, Math.floor(length));
    if (size === 0) return new Uint8Array(0);
    try {
      const result = await this.clientFor(bucket).send(
        new GetObjectCommand({
          Bucket: this.bucketName(bucket),
          Key: assertSafeKey(key),
          Range: `bytes=0-${size - 1}`,
        }),
      );
      if (!result.Body) return null;
      const bytes = await result.Body.transformToByteArray();
      return bytes.subarray(0, size);
    } catch {
      return null;
    }
  }

  async deleteObject(bucket: BucketName, key: string): Promise<void> {
    await this.clientFor(bucket).send(
      new DeleteObjectCommand({ Bucket: this.bucketName(bucket), Key: assertSafeKey(key) }),
    );
  }

  /**
   * 01 §5.7 change 4 — the byte response, not the 307, carries the policy: the cache directive
   * is signed into the GET for private media and survives any range override.
   */
  async signGetUrl(
    bucket: BucketName,
    key: string,
    expiresInSeconds: number,
    options: PresignGetOptions = {},
  ): Promise<string> {
    const responseCacheControl =
      bucket === "media" ? PRIVATE_MEDIA_CACHE_CONTROL : options.responseCacheControl;
    const command = new GetObjectCommand({
      Bucket: this.bucketName(bucket),
      Key: assertSafeKey(key),
      ...(responseCacheControl ? { ResponseCacheControl: responseCacheControl } : {}),
      ...(options.responseContentDisposition
        ? { ResponseContentDisposition: options.responseContentDisposition }
        : {}),
      ...(options.responseContentType ? { ResponseContentType: options.responseContentType } : {}),
      ...(options.range ? { Range: options.range } : {}),
    });
    return getSignedUrl(this.clientFor(bucket), command, {
      expiresIn: Math.min(expiresInSeconds, 3600),
      ...(options.range ? { signableHeaders: new Set(["range"]) } : {}),
    });
  }

  async signHeadUrl(bucket: BucketName, key: string, expiresInSeconds: number): Promise<string> {
    return getSignedUrl(
      this.clientFor(bucket),
      new HeadObjectCommand({
        Bucket: this.bucketName(bucket),
        Key: assertSafeKey(key),
      }),
      { expiresIn: Math.min(expiresInSeconds, 3600) },
    );
  }

  async signPutUrl(bucket: BucketName, key: string, options: PresignOptions): Promise<string> {
    return getSignedUrl(
      this.clientFor(bucket),
      new PutObjectCommand({
        Bucket: this.bucketName(bucket),
        Key: assertSafeKey(key),
        ...(options.contentType ? { ContentType: options.contentType } : {}),
        ...(options.contentLength !== undefined ? { ContentLength: options.contentLength } : {}),
      }),
      { expiresIn: Math.min(options.expiresInSeconds, 3600) },
    );
  }
}
