import { createHash, randomUUID } from "node:crypto";
import { cacheTag } from "@powlshaw/contracts";
import sharp from "sharp";
import type { LibsqlClient } from "../../../../../packages/db/src/client";
import { withWriteTransaction } from "../auth/identity";
import { mergePendingTagsInTransaction } from "../cache/pending-tags";
import { assertSafeKey, type StorageProvider } from "../storage/types";
import { readingPublicSql } from "./permissions";

export const MAX_READING_COVER_BYTES = 8 * 1024 * 1024;
const READING_COVER_PREFIX = "reading-covers/";

interface CoverAsset {
  readonly storageKey: string;
  readonly mimeType: string;
  readonly sha256: string;
}
export interface ReadingCoverMetadata extends CoverAsset {
  readonly source: "manual" | "auto";
  readonly version: number;
  readonly updatedAt: string;
}

type CoverChange = (CoverAsset & { source: "manual" | "auto" }) | { source: "removed" };
type CoverSetting =
  ReadingCoverMetadata | { source: "removed"; version: number; updatedAt: string };

export interface ResolvedReadingBookCover {
  readonly storageKey: string;
  readonly mimeType: string;
  readonly sha256: string;
  readonly versionTag: string;
}

export class ReadingCoverValidationError extends Error {
  readonly status: 400 | 404 | 413;

  constructor(message: string, status: 400 | 404 | 413 = 400) {
    super(message);
    this.name = "ReadingCoverValidationError";
    this.status = status;
  }
}

export function readingCoverSettingKey(bookId: string): string {
  return `reading.cover.${bookId}`;
}

export function publicReadingCoverUrl(slug: string, versionTag: string): string {
  return `/api/media/reading-covers/${encodeURIComponent(slug)}?v=${encodeURIComponent(
    versionTag.slice(0, 12),
  )}`;
}

export function publicCoverUrlFromSetting(
  slug: string,
  value: unknown,
  bookId: string,
): string | null {
  const metadata = parseReadingCoverMetadata(value, bookId);
  return metadata ? publicReadingCoverUrl(slug, metadata.sha256.slice(0, 12)) : null;
}

function isAllowedExplicitStorageKey(value: string, expectedBookId?: string): boolean {
  const match = /^reading-covers\/([\w.-]+)\/[\w.-]+$/u.exec(value);
  if (!match || (expectedBookId !== undefined && match[1] !== expectedBookId)) return false;
  try {
    return assertSafeKey(value) === value;
  } catch {
    return false;
  }
}

function parseCoverSetting(value: unknown, expectedBookId?: string): CoverSetting | null {
  if (typeof value !== "string") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const row = parsed as Record<string, unknown>;
  const storageKey = row["storageKey"];
  const mimeType = row["mimeType"];
  const sha256 = row["sha256"];
  const updatedAt = row["updatedAt"];
  // Older settings did not record provenance. Protect them as manual choices.
  const source = row["source"] === undefined ? "manual" : row["source"];
  const version = row["version"] === undefined ? 0 : row["version"];
  if (
    typeof updatedAt !== "string" ||
    typeof version !== "number" ||
    !Number.isSafeInteger(version) ||
    version < 0
  )
    return null;
  if (source === "removed") return { source, version, updatedAt };
  if (source !== "manual" && source !== "auto") return null;
  if (
    typeof storageKey !== "string" ||
    !isAllowedExplicitStorageKey(storageKey, expectedBookId) ||
    (mimeType !== "image/webp" && mimeType !== "image/png" && mimeType !== "image/jpeg") ||
    typeof sha256 !== "string" ||
    !/^[0-9a-f]{64}$/iu.test(sha256)
  ) {
    return null;
  }
  return { storageKey, mimeType, sha256, updatedAt, source, version };
}

export function parseReadingCoverMetadata(
  value: unknown,
  expectedBookId?: string,
): ReadingCoverMetadata | null {
  const setting = parseCoverSetting(value, expectedBookId);
  return setting?.source === "removed" ? null : setting;
}

function resolved(metadata: CoverAsset): ResolvedReadingBookCover {
  return {
    storageKey: metadata.storageKey,
    mimeType: metadata.mimeType,
    sha256: metadata.sha256,
    versionTag: metadata.sha256.slice(0, 12),
  };
}

async function explicitCoverSettings(
  client: Pick<LibsqlClient, "execute">,
  bookIds: readonly string[],
): Promise<Map<string, ReadingCoverMetadata>> {
  if (bookIds.length === 0) return new Map();
  const keys = bookIds.map(readingCoverSettingKey);
  const result = await client.execute({
    sql: `SELECT key,value_json FROM site_settings WHERE key IN (${keys.map(() => "?").join(",")})`,
    args: keys,
  });
  const found = new Map<string, ReadingCoverMetadata>();
  for (const row of result.rows) {
    const key = typeof row["key"] === "string" ? row["key"] : "";
    const bookId = key.startsWith("reading.cover.") ? key.slice("reading.cover.".length) : "";
    const metadata = parseReadingCoverMetadata(row["value_json"], bookId);
    if (bookId && metadata) found.set(bookId, metadata);
  }
  return found;
}

export async function resolveReadingBookCovers(
  client: Pick<LibsqlClient, "execute">,
  bookIds: readonly string[],
): Promise<Map<string, ResolvedReadingBookCover>> {
  const ids = [...new Set(bookIds.filter((id) => id.length > 0))];
  const explicit = await explicitCoverSettings(client, ids);
  const resolvedCovers = new Map<string, ResolvedReadingBookCover>();
  for (const [bookId, metadata] of explicit) resolvedCovers.set(bookId, resolved(metadata));
  return resolvedCovers;
}

export async function resolveReadingBookCover(
  client: Pick<LibsqlClient, "execute">,
  bookId: string,
): Promise<ResolvedReadingBookCover | null> {
  return (await resolveReadingBookCovers(client, [bookId])).get(bookId) ?? null;
}

export async function prepareReadingCover(rawBytes: Uint8Array): Promise<Uint8Array> {
  if (rawBytes.byteLength < 1) {
    throw new ReadingCoverValidationError("cover file is empty");
  }
  if (rawBytes.byteLength > MAX_READING_COVER_BYTES) {
    throw new ReadingCoverValidationError("cover file exceeds 8 MiB", 413);
  }
  let metadata;
  try {
    metadata = await sharp(rawBytes).metadata();
  } catch {
    throw new ReadingCoverValidationError("cover image could not be decoded");
  }
  if (!metadata.width || !metadata.height || metadata.format === "svg") {
    throw new ReadingCoverValidationError("cover image is invalid");
  }
  try {
    const encoded = await sharp(rawBytes)
      .rotate()
      .resize({ width: 600, height: 900, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 84 })
      .toBuffer();
    return new Uint8Array(encoded);
  } catch {
    throw new ReadingCoverValidationError("cover image could not be processed");
  }
}

// The caller holds the book write lock. Return only the object that is safe
// to discard after commit (the predecessor, or the rejected import candidate).
export async function replaceReadingCoverInTransaction(
  tx: Pick<LibsqlClient, "execute">,
  bookId: string,
  actorId: string | null,
  change: CoverChange,
): Promise<string | null> {
  const key = readingCoverSettingKey(bookId);
  const { rows } = await tx.execute({
    sql: `SELECT b.slug, s.value_json FROM reading_books b
          LEFT JOIN site_settings s ON s.key = ?
          WHERE b.id = ? ${change.source === "removed" ? "" : `AND ${readingPublicSql()}`} LIMIT 1`,
    args: [key, bookId],
  });
  const row = rows[0];
  if (!row) {
    if (change.source === "removed") return null;
    throw new ReadingCoverValidationError("book not found", 404);
  }
  const raw = row["value_json"];
  const previous = parseCoverSetting(raw, bookId);
  if (change.source === "auto" && raw != null && previous?.source !== "auto") {
    return change.storageKey;
  }
  const updatedAt = new Date().toISOString();
  const version = (previous?.version ?? 0) + 1;
  if (!Number.isSafeInteger(version))
    throw new ReadingCoverValidationError("invalid cover version");
  const setting: CoverSetting = { ...change, version, updatedAt };
  await tx.execute({
    sql: `INSERT INTO site_settings(key,value_json,updated_by_id,updated_at)
          VALUES(?,?,?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,
          updated_by_id=excluded.updated_by_id,updated_at=excluded.updated_at`,
    args: [key, JSON.stringify(setting), actorId, updatedAt],
  });
  // Book imports already queue these tags together with the chapter changes.
  if (change.source !== "auto") {
    await mergePendingTagsInTransaction(tx, [
      cacheTag.reading(String(row["slug"])),
      cacheTag.readingIndex(),
    ]);
  }
  return previous && previous.source !== "removed" ? previous.storageKey : null;
}

export async function saveReadingBookCover(
  client: LibsqlClient,
  storage: StorageProvider,
  actorId: string | null,
  bookId: string,
  rawBytes: Uint8Array,
): Promise<ResolvedReadingBookCover> {
  const bytes = await prepareReadingCover(rawBytes);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const storageKey = `${READING_COVER_PREFIX}${bookId}/${randomUUID()}.webp`;
  await storage.putObject("media", storageKey, bytes, {
    contentType: "image/webp",
    contentLength: bytes.byteLength,
    cacheControl: "private, no-store",
  });
  const metadata = { storageKey, mimeType: "image/webp", sha256, source: "manual" } as const;
  let oldKey: string | null;
  try {
    oldKey = await withWriteTransaction(client, (tx) =>
      replaceReadingCoverInTransaction(tx, bookId, actorId, metadata),
    );
  } catch (error) {
    await storage.deleteObject("media", storageKey).catch(() => undefined);
    throw error;
  }
  if (oldKey && oldKey !== storageKey) {
    await storage.deleteObject("media", oldKey).catch(() => undefined);
  }
  return resolved(metadata);
}

export async function clearReadingBookCover(
  client: LibsqlClient,
  storage: StorageProvider,
  bookId: string,
): Promise<void> {
  const oldKey = await withWriteTransaction(client, (tx) =>
    replaceReadingCoverInTransaction(tx, bookId, null, { source: "removed" }),
  );
  if (oldKey) {
    await storage.deleteObject("media", oldKey).catch(() => undefined);
  }
}
