import { salonChapterSlug } from "../salon/quotes.ts";
import {
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  randomUUID,
  sign as signBytes,
  verify as verifyBytes,
} from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { DORMANT_TABLE_NAMES } from "../../../../../packages/contracts/src/entities/table-names";
import {
  MOBILE_TABLE_NAMES,
  TABLE_NAMES,
  type TableName,
} from "../../../../../packages/db/src/table-names";
import type { LibsqlClient } from "../../../../../packages/db/src/client";
import { createDatabase, migrate } from "../../../../../packages/db/src/index";
import { assertSafeKey, type StorageProvider } from "../storage/types";
import { published } from "../askbox/policy";
import { ageDecrypt, ageEncrypt } from "./crypto";

export const BACKUP_FORMAT = "powlshaw-disaster-manifest";
export const BACKUP_FORMAT_VERSION = 1;
export const BACKUP_HASH_ALGORITHM = "sha256";
export const BACKUP_ARTIFACT_MIME = "application/octet-stream";
const CAS_KEY_PREFIX = "cas/";
const CAS_FILE_PATTERN = /^[0-9a-f]{64}\.age$/u;

const TABLE_SET = new Set<string>(TABLE_NAMES);
const DORMANT_TABLES = new Set<string>(DORMANT_TABLE_NAMES);

// Only the FTS pair shares rowids. All five WITHOUT ROWID tables, including
// circle_book_list_items, round-trip through their declared keys alone.
function preservesRowid(name: TableName): boolean {
  return name === "search_documents" || name === "search_documents_fts";
}

/** `age` v1 emits this ASCII header before the stanza body. */
const AGE_MAGIC = new Uint8Array(Buffer.from("age-encryption.org/v1\n", "utf8"));

function startsWithMagic(bytes: Uint8Array, magic: Uint8Array): boolean {
  if (bytes.byteLength < magic.byteLength) return false;
  for (let index = 0; index < magic.byteLength; index += 1) {
    if (bytes[index] !== magic[index]) return false;
  }
  return true;
}

/** 01 §R8 — the only artifact name the daily job produces. */
export function backupArtifactName(dateKey: string): string {
  return `disaster-${dateKey}.tar.zst.age`;
}

/** Detached Ed25519 signature over the exact manifest bytes the gate reads. */
export function manifestSignatureKey(dateKey: string, digest?: string): string {
  const name = `manifest-${dateKey}.json.sig`;
  return digest ? `signatures/${digest}/${name}` : name;
}

export function signManifestBytes(manifestBytes: Uint8Array, privateKeyBase64: string): string {
  const key = createPrivateKey({
    key: Buffer.from(privateKeyBase64, "base64"),
    format: "der",
    type: "pkcs8",
  });
  return signBytes(null, manifestBytes, key).toString("base64");
}

export function verifyManifestBytes(
  manifestBytes: Uint8Array,
  signatureBase64: string,
  publicKeyBase64: string,
): boolean {
  try {
    const key = createPublicKey({
      key: Buffer.from(publicKeyBase64, "base64"),
      format: "der",
      type: "spki",
    });
    return verifyBytes(null, manifestBytes, key, Buffer.from(signatureBase64.trim(), "base64"));
  } catch {
    return false;
  }
}

async function readPrefix(
  provider: StorageProvider,
  bucket: "backups",
  key: string,
  length: number,
): Promise<Uint8Array | null> {
  if (provider.readPrefix) return provider.readPrefix(bucket, key, length);
  const bytes = await provider.getObject(bucket, key);
  return bytes ? bytes.subarray(0, Math.min(length, bytes.byteLength)) : null;
}

export interface TableDump {
  name: TableName;
  rows: Array<Record<string, unknown>>;
}

export interface DatabaseDump {
  readonly publicAskboxIds?: readonly string[];
  formatVersion: number;
  capturedAt: string;
  tables: TableDump[];
}

export interface MediaEntry {
  storageKey: string;
  sha256: string;
  bytes: number;
  casKey: string;
  /** SHA-256 of the sealed CAS ciphertext; verified independently by the gate. */
  cipherSha256?: string;
  /** Ciphertext byte length; the gate compares it with the stored object size. */
  cipherBytes?: number;
}

export interface BackupArtifact {
  name: string;
  sha256: string;
  bytes: number;
  codec: "zstd" | "gzip" | "none";
  encrypted: boolean;
}

export interface DisasterManifest {
  format: typeof BACKUP_FORMAT;
  formatVersion: number;
  dateKey: string;
  createdAt: string;
  databaseSha256: string;
  databaseBytes: number;
  tables: Array<{ name: string; rows: number }>;
  media: MediaEntry[];
  artifact: BackupArtifact | null;
  /** Cloud publication uses digest-addressed dependencies and commits the day last. */
  publication?: "immutable-v1";
}

export interface RestoreReport {
  ok: boolean;
  tables: Record<string, number>;
  expectedTables: number;
  fkViolations: number;
  mediaVerified: number;
  mediaFailed: string[];
  ftsAvailable: boolean;
  errors: string[];
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Content-addressed name for one sealed plaintext digest.
 *
 * `namespace` scopes the HMAC to the backup recipient/key generation, so a
 * recipient rotation never reuses ciphertext sealed to the previous key while
 * the default (no namespace) preserves existing pools byte for byte.
 */
export function casObjectKey(plainSha256: string, hmacKey: string, namespace?: string): string {
  const material = namespace ? `${namespace}:${plainSha256}` : plainSha256;
  const digest = createHmac("sha256", hmacKey).update(material).digest("hex");
  return `${CAS_KEY_PREFIX}${digest}.age`;
}

/** Rejects manifest CAS keys that are not exactly cas/<64 hex>.age. */
export function casFileName(casKey: string): string {
  const safe = assertSafeKey(casKey);
  if (!safe.startsWith(CAS_KEY_PREFIX)) throw new Error(`unsafe CAS key: ${casKey}`);
  const fileName = basename(safe);
  if (safe !== `${CAS_KEY_PREFIX}${fileName}` || !CAS_FILE_PATTERN.test(fileName)) {
    throw new Error(`unsafe CAS key: ${casKey}`);
  }
  return fileName;
}

/** Resolves a restore target below mediaDir and refuses path traversal. */
export function resolveRestoreMediaTarget(mediaDir: string, storageKey: string): string {
  const safe = assertSafeKey(storageKey);
  const root = resolve(mediaDir);
  const target = resolve(root, safe);
  if (target === root || !target.startsWith(root + sep)) {
    throw new Error(`unsafe media storage key: ${storageKey}`);
  }
  return target;
}

/** 01 §R8 — daily backup names use Beijing calendar days. */
export function backupDateKey(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  return parts.replaceAll("-", "");
}

function encodeValue(value: unknown): unknown {
  if (value instanceof Uint8Array) {
    return { __blob: Buffer.from(value).toString("base64") };
  }
  if (typeof value === "bigint") return { __bigint: value.toString() };
  return value;
}

function decodeValue(value: unknown): unknown {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    if (typeof record["__blob"] === "string")
      return new Uint8Array(Buffer.from(record["__blob"], "base64"));
    if (typeof record["__bigint"] === "string") return BigInt(record["__bigint"]);
  }
  return value;
}

function quoteIdentifier(name: string): string {
  if (!/^[a-zA-Z0-9_]+$/.test(name)) throw new Error(`unsafe table name: ${name}`);
  return `"${name}"`;
}

export async function dumpDatabase(
  client: LibsqlClient,
  now: Date = new Date(),
): Promise<DatabaseDump> {
  // One read snapshot for all tables, so FK-linked rows cannot be torn
  // between two table reads while uploads are landing.
  const tx = await client.transaction("read");
  const tables: TableDump[] = [];
  const publicAskboxIds: string[] = [];
  try {
    for (const name of TABLE_NAMES) {
      // D73 keeps these tables in the manifest without exporting dormant data.
      if (DORMANT_TABLES.has(name)) {
        tables.push({ name, rows: [] });
        continue;
      }
      // search_documents declares rowid as its primary key. FTS5 hides it from *.
      const projection = name === "search_documents_fts" ? "rowid, *" : "*";
      const result = await tx.execute(`SELECT ${projection} FROM ${quoteIdentifier(name)}`);
      const rows = result.rows.map((row) => {
        const encoded: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(row)) encoded[key] = encodeValue(value);
        return encoded;
      });
      if (name === "askbox_items" && rows.length) {
        // Evaluate public eligibility in the same read snapshot as the content.
        const eligible = await tx.execute(
          `SELECT i.id FROM askbox_items i WHERE ${published(false)}`,
        );
        for (const row of eligible.rows) publicAskboxIds.push(String(row["id"]));
      }
      tables.push({ name, rows });
    }
    await tx.commit();
  } catch (error) {
    await tx.rollback().catch(() => undefined);
    throw error;
  }
  return {
    formatVersion: BACKUP_FORMAT_VERSION,
    capturedAt: now.toISOString(),
    tables,
    ...(publicAskboxIds.length ? { publicAskboxIds } : {}),
  };
}

export const SOVEREIGN_FORMAT = "powlshaw-sovereign-archive";
export const SOVEREIGN_FORMAT_VERSION = 1;

/** Sessions, internal governance/rate-limit/draft tables, and personal records never enter the cultural archive. */
export const SOVEREIGN_STRIPPED_TABLES: readonly TableName[] = Object.freeze([
  ...MOBILE_TABLE_NAMES,
  "sessions",
  "user_grants",
  "admin_audit_logs",
  "reading_bookmarks",
  "reading_enrollments",
  "work_drafts",
  "auth_rate_limits",
  "action_rate_limits",
  "invite_codes",
  "notifications",
]);

/** Identity, secret token, and ballot columns stripped from the sovereignty archive (`01 §4 R8` + D80/v0.2.5). */
export const SOVEREIGN_STRIPPED_COLUMNS: Readonly<Partial<Record<TableName, readonly string[]>>> =
  Object.freeze({
    users: Object.freeze([
      "username",
      "password_hash",
      "management_grants_json",
      "reset_token_hash",
      "reset_expires_at",
      "inbox_rss_token_hash",
      "askbox_author_id",
      "profile_hidden_author_ids_json",
      "profile_hidden_work_ids_json",
      "profile_merged_slugs_json",
    ]),
    events: Object.freeze(["management_members_json"]),
    works: Object.freeze(["draft_owner_user_id"]),
    authors: Object.freeze(["claimed_by_user_id", "inbox_rss_token_hash"]),
    work_authors: Object.freeze(["stage_alias_code", "is_revealed"]),
    review_postscripts: Object.freeze(["user_id", "author_id"]),
    reviews: Object.freeze(["reviewer_user_id", "last_editor_id", "edit_history_json"]),
    event_match_votes: Object.freeze(["voter_user_id"]),
    // Operator identity and retry bookkeeping belong only in disaster recovery.
    event_submissions: Object.freeze([
      "status_history_json",
      "intake_operator_user_id",
      "intake_idempotency_key",
      "intake_content_hash",
      "intake_batch_id",
    ]),
  });

export interface SovereignArchive {
  format: typeof SOVEREIGN_FORMAT;
  formatVersion: number;
  dateKey: string;
  capturedAt: string;
  tables: TableDump[];
}

/**
 * 01 §4 R8 — low-frequency cultural archive: drops sessions, private-drawer
 * media rows and the identity columns that must never leave the vault.
 */
export function sanitizeSovereignDump(dump: DatabaseDump, dateKey: string): SovereignArchive {
  const worksTable = dump.tables.find((t) => t.name === "works");
  const works = worksTable?.rows ?? [];
  const publicIds = new Set(
    works.filter((row) => row["visibility"] === "published").map((row) => row["id"]),
  );
  const chapterParents = new Set(
    works
      .filter((row) => publicIds.has(row["id"]) && row["structure_mode"] !== "single")
      .map((row) => row["id"]),
  );
  const workChaptersTable = dump.tables.find((t) => t.name === "work_chapters");
  const publicWorkChapterIds = new Set(
    (workChaptersTable?.rows ?? [])
      .filter((row) => chapterParents.has(row["work_id"]) && row["visibility"] === "published")
      .map((row) => row["id"]),
  );
  const readingBooksTable = dump.tables.find((t) => t.name === "reading_books");
  const eligibleBookIds = new Set(
    (readingBooksTable?.rows ?? [])
      .filter(
        (row) =>
          (row["status"] === "recruiting" ||
            row["status"] === "active" ||
            row["status"] === "concluded") &&
          row["deleted_from_status"] !== "taken_down" &&
          (row["taken_down_at"] === null || row["taken_down_at"] === undefined) &&
          (row["deleted_at"] === null || row["deleted_at"] === undefined),
      )
      .map((row) => row["id"]),
  );
  const readingChaptersTable = dump.tables.find((t) => t.name === "reading_chapters");
  const activeReadingChapterIds = new Set(
    (readingChaptersTable?.rows ?? [])
      .filter((row) => !readingBooksTable || eligibleBookIds.has(row["book_id"]))
      .map((row) => row["id"]),
  );
  const eventsTable = dump.tables.find((t) => t.name === "events");
  const liveEventIds = new Set(
    (eventsTable?.rows ?? [])
      .filter((row) => row["taken_down_at"] === null || row["taken_down_at"] === undefined)
      .map((row) => row["id"]),
  );
  const submissions = dump.tables.find((t) => t.name === "event_submissions");
  const publicSubmissions = (submissions?.rows ?? []).filter(
    (row) =>
      (!eventsTable || row["event_id"] === undefined || liveEventIds.has(row["event_id"])) &&
      (!worksTable || publicIds.has(row["work_id"])),
  );
  const publicSubmissionIds = new Set(publicSubmissions.map((row) => row["id"]));
  const reviewsTable = dump.tables.find((t) => t.name === "reviews");
  const liveReviewIds = new Set(
    (reviewsTable?.rows ?? [])
      .filter(
        (row) =>
          (row["deleted_at"] === null || row["deleted_at"] === undefined) &&
          (!eventsTable || row["event_id"] === undefined || liveEventIds.has(row["event_id"])) &&
          (row["submission_id"] == null || publicSubmissionIds.has(row["submission_id"])),
      )
      .map((row) => row["id"]),
  );
  const salonPostsTable = dump.tables.find((t) => t.name === "salon_posts");
  const publicChapterRefs = new Set(
    (workChaptersTable?.rows ?? [])
      .filter((row) => publicWorkChapterIds.has(row["id"]) && row["visibility"] === "published")
      .map((row) => JSON.stringify([row["work_id"], row["slug"]])),
  );
  function exportableSource(workId: unknown, raw: unknown) {
    const slug = salonChapterSlug(raw, workId);
    if (slug === false) return false;
    if (slug === null) return workId == null || publicIds.has(workId);
    return publicIds.has(workId) && publicChapterRefs.has(JSON.stringify([workId, slug]));
  }
  const publicSalonPostIds = new Set(
    (salonPostsTable?.rows ?? [])
      .filter(
        (row) =>
          (row["visibility"] === undefined || row["visibility"] === "public") &&
          exportableSource(row["source_work_id"], row["source_ref_json"]) &&
          (row["deleted_at"] === null || row["deleted_at"] === undefined),
      )
      .map((row) => row["id"]),
  );
  const claimedAuthorIds = new Set(
    dump.tables
      .find((t) => t.name === "authors")
      ?.rows.filter((row) => typeof row["claimed_by_user_id"] === "string")
      .map((row) => row["id"]),
  );
  const sharedBubbleIds = new Set(
    dump.tables
      .find((t) => t.name === "margin_bubbles")
      ?.rows.filter((row) => {
        if (row["visibility"] !== "co_reading_shared") return false;
        const targetType = row["target_type"];
        const targetId = row["target_id"];
        if (targetType === undefined) return true;
        if (targetType === "work") return !worksTable || publicIds.has(targetId);
        if (targetType === "work_chapter") {
          return !workChaptersTable || publicWorkChapterIds.has(targetId);
        }
        if (targetType === "book_chapter") {
          return (
            !(readingBooksTable || readingChaptersTable) || activeReadingChapterIds.has(targetId)
          );
        }
        return false;
      })
      .map((row) => row["id"]),
  );
  const strippedTables = new Set<string>(SOVEREIGN_STRIPPED_TABLES);
  const tables: TableDump[] = [];
  for (const table of dump.tables) {
    if (strippedTables.has(table.name)) continue;
    let rows = table.rows;
    // A revision has no historical visibility flag. Even a public work may have draft snapshots.
    if (
      table.name === "work_revisions" ||
      table.name === "pen_name_claims" ||
      table.name === "upload_jobs"
    )
      rows = [];
    if (table.name === "works")
      rows = rows
        .filter((row) => publicIds.has(row["id"]))
        .map((row) => {
          const copy = { ...row };
          let shared = false;
          try {
            shared =
              JSON.parse(String(row["typography_config_json"]))?.shareCustomCssSource === true;
          } catch {
            /* Missing or malformed means private. */
          }
          if (!shared) delete copy["raw_custom_css"];
          // Historical book roots could be copies of the focused private chapter.
          if (row["structure_mode"] === "multi_chapter") {
            delete copy["content_doc_json"];
            delete copy["content_html"];
            delete copy["toc_json"];
            delete copy["sidenotes_json"];
          }
          return copy;
        });
    if (table.name === "authors") rows = rows.filter((row) => claimedAuthorIds.has(row["id"]));
    if (table.name === "work_authors")
      rows = rows.filter(
        (row) => publicIds.has(row["work_id"]) && claimedAuthorIds.has(row["author_id"]),
      );
    if (table.name === "work_chapters")
      rows = rows.filter(
        (row) => chapterParents.has(row["work_id"]) && row["visibility"] === "published",
      );
    // Derived text can retain stale excerpts after a visibility change.
    if (table.name === "search_documents" || table.name === "search_documents_fts") rows = [];
    if (table.name === "work_relations" && worksTable)
      rows = rows.filter(
        (row) => publicIds.has(row["source_work_id"]) && publicIds.has(row["derived_work_id"]),
      );
    if (table.name === "askbox_mutes") rows = [];
    if (table.name === "askbox_items") {
      const allowed = new Set(dump.publicAskboxIds);
      // Project a public record explicitly. Future private columns never enter this archive.
      rows = rows
        .filter((row) => allowed.has(String(row["id"])) && row["status"] === "answered_public")
        .map((row) => ({
          id: row["id"],
          scope_type: row["scope_type"],
          target_event_id: row["target_event_id"],
          target_work_id: row["target_work_id"],
          question_text: row["question_text"],
          sender_display_name: row["is_anonymous"] === 0 ? row["sender_display_name"] : null,
          is_anonymous: row["is_anonymous"],
          answer_html: row["answer_html"],
          answer_byline: row["answer_byline"],
          created_at: row["created_at"],
          answered_at: row["answered_at"],
        }));
    }
    if (table.name === "work_marks") {
      rows = rows.filter(
        (row) =>
          row["is_public"] === 1 &&
          (row["target_type"] === "reading_book"
            ? !readingBooksTable || eligibleBookIds.has(row["target_id"])
            : !worksTable || publicIds.has(row["target_id"])),
      );
    }
    if (table.name === "salon_posts") {
      rows = rows.filter((row) => publicSalonPostIds.has(row["id"]));
    }
    if (table.name === "salon_replies" && salonPostsTable) {
      rows = rows.filter((row) => publicSalonPostIds.has(row["post_id"]));
    }
    if (table.name === "reading_books") {
      rows = rows.filter((row) => eligibleBookIds.has(row["id"]));
    }
    if (table.name === "reading_chapters" && readingBooksTable) {
      rows = rows.filter((row) => eligibleBookIds.has(row["book_id"]));
    }
    if (table.name === "reading_essays") {
      rows = rows.filter(
        (row) =>
          (row["visibility"] === undefined || row["visibility"] === "public") &&
          (!readingBooksTable || eligibleBookIds.has(row["book_id"])),
      );
    }
    if (table.name === "events") {
      rows = rows.filter(
        (row) => row["taken_down_at"] === null || row["taken_down_at"] === undefined,
      );
    }
    if (table.name === "event_submissions") rows = publicSubmissions;
    if ((table.name === "event_tracks" || table.name === "event_judges") && eventsTable) {
      rows = rows.filter(
        (row) => row["event_id"] === undefined || liveEventIds.has(row["event_id"]),
      );
    }
    if (table.name === "reviews") {
      rows = rows.filter((row) => liveReviewIds.has(row["id"]));
    }
    if ((table.name === "review_postscripts" || table.name === "review_seconds") && reviewsTable) {
      rows = rows.filter((row) => liveReviewIds.has(row["review_id"]));
    }
    if (table.name === "review_citations" && reviewsTable) {
      rows = rows.filter(
        (row) =>
          liveReviewIds.has(row["from_review_id"]) &&
          (row["to_review_id"] === null ||
            row["to_review_id"] === undefined ||
            liveReviewIds.has(row["to_review_id"])),
      );
    }
    if (table.name === "comments") {
      rows = rows
        .filter(
          (row) =>
            (row["deleted_at"] === null || row["deleted_at"] === undefined) &&
            (!worksTable || publicIds.has(row["work_id"])),
        )
        .map((row) =>
          row["is_work_author_anon"] === 1
            ? { ...row, user_id: null, author_id: null, display_name: "匿名作者" }
            : row,
        );
    }
    if (table.name === "margin_bubbles") {
      rows = rows.filter((row) => sharedBubbleIds.has(row["id"]));
    }
    if (table.name === "margin_bubble_replies" || table.name === "margin_bubble_reactions") {
      rows = rows.filter((row) => sharedBubbleIds.has(row["bubble_id"]));
    }
    if (table.name === "media_assets") {
      rows = rows.filter(
        (row) =>
          row["owner_type"] !== "private_drawer" &&
          (!worksTable || row["owner_type"] !== "work" || publicIds.has(row["owner_id"])) &&
          (row["owner_type"] !== "reading_book" ||
            (readingBooksTable !== undefined &&
              row["owner_id"] !== null &&
              row["owner_id"] !== undefined &&
              eligibleBookIds.has(row["owner_id"]))) &&
          row["scope"] !== "draft_only" &&
          row["status"] !== "deleted",
      );
    }
    // site_settings contains owner-scoped drafts, pen preferences and circle records.
    // Public archive output must never carry private or future settings keys.
    if (table.name === "site_settings") rows = [];
    const removed = SOVEREIGN_STRIPPED_COLUMNS[table.name];
    if (removed && removed.length > 0) {
      rows = rows.map((row) => {
        const copy = { ...row };
        for (const column of removed) delete copy[column];
        return copy;
      });
    }
    tables.push({ name: table.name, rows });
  }
  return {
    format: SOVEREIGN_FORMAT,
    formatVersion: SOVEREIGN_FORMAT_VERSION,
    dateKey,
    capturedAt: dump.capturedAt,
    tables,
  };
}

/** Writes sovereign-<dateKey>.json and returns its digest for the operator log. */
export async function writeSovereignArchive(
  archive: SovereignArchive,
  destDir: string,
): Promise<{ path: string; sha256: string; bytes: number }> {
  const dir = resolve(destDir);
  await mkdir(dir, { recursive: true });
  const bytes = Buffer.from(JSON.stringify(archive), "utf8");
  const path = join(dir, `sovereign-${archive.dateKey}.json`);
  await writeFile(path, bytes);
  return { path, sha256: sha256Hex(bytes), bytes: bytes.byteLength };
}

async function walkFiles(root: string): Promise<string[]> {
  const found: string[] = [];
  async function visit(dir: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile()) found.push(path);
    }
  }
  await visit(root);
  return found.sort();
}

export async function collectMedia(
  mediaDir: string,
  hmacKey: string,
  namespace?: string,
): Promise<{ entries: MediaEntry[]; files: Array<{ path: string; storageKey: string }> }> {
  const root = resolve(mediaDir);
  const files: Array<{ path: string; storageKey: string }> = [];
  const entries: MediaEntry[] = [];
  for (const path of await walkFiles(root)) {
    const storageKey = relative(root, path).split(sep).join("/");
    if (storageKey.length === 0) continue;
    assertSafeKey(storageKey);
    const bytes = new Uint8Array(await readFile(path));
    const sha256 = sha256Hex(bytes);
    files.push({ path, storageKey });
    entries.push({
      storageKey,
      sha256,
      bytes: bytes.byteLength,
      casKey: casObjectKey(sha256, hmacKey, namespace),
    });
  }
  return { entries, files };
}

/** Object source used by the daily job: production must read the R2 media bucket. */
export interface MediaSource {
  get(storageKey: string): Promise<Uint8Array | null>;
}

export interface WriteBundleInput {
  client: LibsqlClient;
  bundleDir: string;
  /** Local development fallback. Ignored when mediaSource is provided. */
  mediaDir?: string;
  /** Authoritative source for the DB snapshot's media_assets rows. */
  mediaSource?: MediaSource;
  dateKey?: string;
  now?: Date;
  casHmacKey?: string;
  /** Scopes CAS names to the backup recipient/key generation. */
  casKeyNamespace?: string;
}

interface ExpectedMedia {
  storageKey: string;
  sha256: string;
  bytes: number;
}

/**
 * 01 §R8 — the backup must read exactly the media rows the database snapshot
 * references. A missing object is a backup failure, never an empty media set.
 */
function expectedMediaFromDump(dump: DatabaseDump): ExpectedMedia[] {
  const rows = dump.tables.find((table) => table.name === "media_assets")?.rows ?? [];
  const expected = new Map<string, ExpectedMedia>();
  for (const row of rows) {
    const rawKey = row["storage_key"];
    if (typeof rawKey !== "string" || rawKey.length === 0) continue;
    if (String(row["status"] ?? "active") === "deleted") continue;
    const storageKey = assertSafeKey(rawKey);
    const sha256 = String(row["sha256"] ?? "");
    const bytes = Number(row["byte_size"] ?? 0);
    if (!/^[0-9a-f]{64}$/u.test(sha256) || !Number.isSafeInteger(bytes) || bytes <= 0) {
      throw new Error(`media_assets row for ${storageKey} has no verifiable checksum`);
    }
    const prior = expected.get(storageKey);
    if (prior && (prior.sha256 !== sha256 || prior.bytes !== bytes)) {
      throw new Error(`conflicting media_assets rows for ${storageKey}`);
    }
    if (!prior) expected.set(storageKey, { storageKey, sha256, bytes });
  }
  return [...expected.values()];
}

export interface WriteBundleResult {
  manifest: DisasterManifest;
  databasePath: string;
  manifestPath: string;
}

export function devCasHmacKey(): string {
  const hmacKey = process.env["BACKUP_CAS_HMAC_KEY"];
  if (hmacKey) return hmacKey;
  if (process.env["NODE_ENV"] === "production" || process.env["R2_ENDPOINT"]) {
    throw new Error("BACKUP_CAS_HMAC_KEY is required for cloud backups");
  }
  return "powlshaw-local-backup-cas-key";
}

export async function writeDisasterBundle(input: WriteBundleInput): Promise<WriteBundleResult> {
  const now = input.now ?? new Date();
  const dateKey = input.dateKey ?? backupDateKey(now);
  const bundleDir = resolve(input.bundleDir);
  const manifestPath = join(bundleDir, "manifest.json");
  await mkdir(bundleDir, { recursive: true });

  const dump = await dumpDatabase(input.client, now);
  const databaseBytes = Buffer.from(JSON.stringify(dump));
  const databasePath = join(bundleDir, "database.json");
  await writeFile(databasePath, databaseBytes);
  const databaseSha256 = sha256Hex(new Uint8Array(databaseBytes));

  const hmacKey = input.casHmacKey ?? devCasHmacKey();
  const mediaRoot = join(bundleDir, "media");
  let entries: MediaEntry[];
  if (input.mediaSource) {
    entries = [];
    const missing: string[] = [];
    for (const item of expectedMediaFromDump(dump)) {
      const bytes = await input.mediaSource.get(item.storageKey);
      if (!bytes) {
        missing.push(item.storageKey);
        continue;
      }
      if (bytes.byteLength !== item.bytes || sha256Hex(bytes) !== item.sha256) {
        throw new Error(`media checksum mismatch for ${item.storageKey}`);
      }
      const target = join(mediaRoot, item.storageKey);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, bytes);
      entries.push({
        storageKey: item.storageKey,
        sha256: item.sha256,
        bytes: item.bytes,
        casKey: casObjectKey(item.sha256, hmacKey, input.casKeyNamespace),
      });
    }
    if (missing.length > 0) {
      throw new Error(
        `media objects missing from backup source (${missing.length}): ${missing.slice(0, 5).join(", ")}`,
      );
    }
  } else {
    if (!input.mediaDir) {
      throw new Error("writeDisasterBundle requires mediaDir or mediaSource");
    }
    const collected = await collectMedia(input.mediaDir, hmacKey, input.casKeyNamespace);
    entries = collected.entries;
    for (const file of collected.files) {
      const target = join(mediaRoot, file.storageKey);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, new Uint8Array(await readFile(file.path)));
    }
  }

  const manifest: DisasterManifest = {
    format: BACKUP_FORMAT,
    formatVersion: BACKUP_FORMAT_VERSION,
    dateKey,
    createdAt: now.toISOString(),
    databaseSha256,
    databaseBytes: databaseBytes.byteLength,
    tables: dump.tables.map((table) => ({ name: table.name, rows: table.rows.length })),
    media: entries,
    artifact: null,
  };
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2));
  return { manifest, databasePath, manifestPath };
}

export async function finalizeManifest(
  manifestPath: string,
  artifact: BackupArtifact,
  publication?: DisasterManifest["publication"],
): Promise<DisasterManifest> {
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as DisasterManifest;
  manifest.artifact = artifact;
  if (publication) manifest.publication = publication;
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2));
  return manifest;
}

export function manifestPublicKey(signingKey: string): string {
  const key = createPrivateKey({
    key: Buffer.from(signingKey, "base64"),
    format: "der",
    type: "pkcs8",
  });
  if (key.asymmetricKeyType !== "ed25519") throw new Error("backup signing key must be Ed25519");
  return createPublicKey(key).export({ format: "der", type: "spki" }).toString("base64");
}

export interface ImmutableBackupStore {
  read(key: string): Promise<{ bytes: Uint8Array; metadata: Record<string, string> } | null>;
  /** False means the key already exists. Other storage errors must throw. */
  create(key: string, bytes: Uint8Array, metadata?: Record<string, string>): Promise<boolean>;
}

export function backupArtifactStorageKey(artifact: BackupArtifact, immutable: boolean): string {
  const safeName = assertSafeKey(artifact.name);
  if (basename(safeName) !== safeName) {
    throw new Error(`unsafe backup artifact name: ${artifact.name}`);
  }
  if (!immutable) return safeName;
  if (!/^[0-9a-f]{64}$/u.test(artifact.sha256)) {
    throw new Error(`unsafe backup artifact sha256: ${artifact.sha256}`);
  }
  return `artifacts/${artifact.sha256}/${safeName}`;
}

export async function publishImmutableBackup(input: {
  store: ImmutableBackupStore;
  manifestBytes: Uint8Array;
  artifactBytes: Uint8Array;
  signingKey: string;
}): Promise<boolean> {
  const { store, manifestBytes, artifactBytes, signingKey } = input;
  const { artifact, createdAt, dateKey, publication } = JSON.parse(
    Buffer.from(manifestBytes).toString("utf8"),
  ) as DisasterManifest;
  const snapshotDate = new Date(createdAt);
  if (Number.isNaN(snapshotDate.getTime()) || backupDateKey(snapshotDate) !== dateKey) {
    throw new Error("snapshot does not belong to the requested Beijing backup date");
  }
  if (
    publication !== "immutable-v1" ||
    !/^\d{8}$/u.test(dateKey) ||
    !artifact ||
    artifact.codec !== "zstd" ||
    artifact.encrypted !== true ||
    artifact.name !== backupArtifactName(dateKey) ||
    artifact.bytes !== artifactBytes.byteLength ||
    !startsWithMagic(artifactBytes, AGE_MAGIC) ||
    artifact.sha256 !== sha256Hex(artifactBytes)
  )
    throw new Error("manifest does not match the artifact to publish");
  const signatureKey = manifestSignatureKey(dateKey, sha256Hex(manifestBytes));
  const signature = Buffer.from(signManifestBytes(manifestBytes, signingKey), "utf8");
  async function ensure(key: string, bytes: Uint8Array): Promise<void> {
    await store.create(key, bytes);
    const existing = await store.read(key);
    if (!existing || !Buffer.from(bytes).equals(existing.bytes)) {
      throw new Error(`immutable backup dependency failed read-back: ${key}`);
    }
  }
  await ensure(backupArtifactStorageKey(artifact, true), artifactBytes);
  await ensure(signatureKey, signature);
  // Only the fixed manifest key commits the day. If the attempt failed before
  // here, a fresh runner can safely publish a new artifact and signature.
  return store.create(`manifest-${dateKey}.json`, manifestBytes);
}

export interface MaterializeCasInput {
  bundleDir: string;
  casDir: string;
  manifest: DisasterManifest;
  recipient: string;
  remote?: { store: ImmutableBackupStore; signingKey: string };
  encrypt?: typeof ageEncrypt;
}

/**
 * 01 §R8 — the recoverable media pool is the encrypted CAS objects, not the
 * plaintext copies used to build the artifact. Each unique casKey is sealed
 * once so restore never needs the plaintext bundle on disk.
 *
 * A local `.cas-index.json` binds every ciphertext file to the plaintext digest
 * it was sealed from. Reuse is only allowed when that binding still matches, so
 * a truncated or stale file is re-sealed instead of silently uploaded.
 */
export async function materializeCasPool(
  input: MaterializeCasInput,
): Promise<{ objects: number; bytes: number }> {
  const bundleDir = resolve(input.bundleDir);
  const casDir = resolve(input.casDir);
  if (!input.remote) await mkdir(casDir, { recursive: true });
  const indexPath = join(casDir, ".cas-index.json");
  const index = input.remote ? {} : await loadCasIndex(indexPath);
  const publicKey = input.remote ? manifestPublicKey(input.remote.signingKey) : null;
  const sources = new Map<string, { storageKey: string; sha256: string; bytes: number }>();
  for (const entry of input.manifest.media) {
    const fileName = casFileName(entry.casKey);
    const existing = sources.get(fileName);
    if (existing && existing.sha256 !== entry.sha256) {
      throw new Error(`CAS key collision for ${entry.casKey}`);
    }
    if (!existing) {
      sources.set(fileName, {
        storageKey: assertSafeKey(entry.storageKey),
        sha256: entry.sha256,
        bytes: entry.bytes,
      });
    }
  }
  const sealedByFile = new Map<string, { cipherSha256: string; cipherBytes: number }>();
  let bytesTotal = 0;
  for (const [fileName, source] of sources) {
    const seal = async () => {
      const plaintext = new Uint8Array(await readFile(join(bundleDir, "media", source.storageKey)));
      if (plaintext.byteLength !== source.bytes || sha256Hex(plaintext) !== source.sha256) {
        throw new Error(`media checksum mismatch while sealing ${source.storageKey}`);
      }
      const bytes = (input.encrypt ?? ageEncrypt)(plaintext, input.recipient);
      if (!startsWithMagic(bytes, AGE_MAGIC)) {
        throw new Error(`age encryption produced a malformed object for ${source.storageKey}`);
      }
      return bytes;
    };
    if (input.remote && publicKey) {
      const { store, signingKey } = input.remote;
      const key = CAS_KEY_PREFIX + fileName;
      const evidence = (cipherSha256: string, cipherBytes: number) =>
        Buffer.from(
          JSON.stringify([
            "powlshaw-cas-binding-v1",
            key,
            source.sha256,
            source.bytes,
            cipherSha256,
            cipherBytes,
          ]),
        );
      let persisted = await store.read(key);
      if (!persisted) {
        const bytes = await seal();
        const signature = signManifestBytes(
          evidence(sha256Hex(bytes), bytes.byteLength),
          signingKey,
        );
        // The signature and ciphertext are committed atomically. On a race, use
        // the winner's evidence, never the freshly generated losing ciphertext.
        await store.create(key, bytes, { "cas-signature": signature });
        persisted = await store.read(key);
      }
      const cipherSha256 = persisted && sha256Hex(persisted.bytes);
      const cipherBytes = persisted?.bytes.byteLength ?? 0;
      if (
        !persisted ||
        !cipherSha256 ||
        cipherBytes <= source.bytes ||
        !startsWithMagic(persisted.bytes, AGE_MAGIC) ||
        !verifyManifestBytes(
          evidence(cipherSha256, cipherBytes),
          persisted.metadata["cas-signature"] ?? "",
          publicKey,
        )
      ) {
        throw new Error(`invalid stored CAS ciphertext evidence for ${key}`);
      }
      sealedByFile.set(fileName, { cipherSha256, cipherBytes });
      bytesTotal += cipherBytes;
      continue;
    }
    const target = join(casDir, fileName);
    const indexed = index[fileName];
    let sealed: Uint8Array | null = null;
    if (indexed?.sha256 === source.sha256 && indexed.recipient === input.recipient) {
      try {
        const bytes = new Uint8Array(await readFile(target));
        if (
          bytes.byteLength === indexed.bytes &&
          sha256Hex(bytes) === indexed.cipherSha256 &&
          startsWithMagic(bytes, AGE_MAGIC)
        ) {
          sealed = bytes;
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    if (!sealed) {
      sealed = await seal();
      await writeFileAtomically(target, sealed);
    }
    const cipherSha256 = sha256Hex(sealed);
    index[fileName] = {
      sha256: source.sha256,
      bytes: sealed.byteLength,
      cipherSha256,
      recipient: input.recipient,
    };
    sealedByFile.set(fileName, { cipherSha256, cipherBytes: sealed.byteLength });
    bytesTotal += sealed.byteLength;
  }
  for (const entry of input.manifest.media) {
    const sealed = sealedByFile.get(casFileName(entry.casKey));
    if (!sealed) throw new Error(`CAS object not materialized for ${entry.casKey}`);
    entry.cipherSha256 = sealed.cipherSha256;
    entry.cipherBytes = sealed.cipherBytes;
  }
  if (!input.remote) {
    await writeFileAtomically(indexPath, new TextEncoder().encode(JSON.stringify(index)));
  }
  // The uploaded manifest carries the ciphertext evidence the offline gate and
  // the cold node can check without the plaintext bundle.
  await writeFileAtomically(
    join(bundleDir, "manifest.json"),
    new TextEncoder().encode(JSON.stringify(input.manifest, null, 2)),
  );
  return { objects: sources.size, bytes: bytesTotal };
}

interface CasIndexEntry {
  sha256: string;
  bytes: number;
  cipherSha256: string;
  recipient: string;
}

async function loadCasIndex(path: string): Promise<Record<string, CasIndexEntry>> {
  try {
    const parsed = JSON.parse(await readFile(path, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const index: Record<string, CasIndexEntry> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!value || typeof value !== "object") continue;
      const entry = value as Partial<CasIndexEntry>;
      if (
        typeof entry.sha256 === "string" &&
        /^[0-9a-f]{64}$/u.test(entry.sha256) &&
        typeof entry.bytes === "number" &&
        Number.isSafeInteger(entry.bytes) &&
        entry.bytes > 0 &&
        typeof entry.cipherSha256 === "string" &&
        /^[0-9a-f]{64}$/u.test(entry.cipherSha256) &&
        typeof entry.recipient === "string"
      ) {
        index[key] = {
          sha256: entry.sha256,
          bytes: entry.bytes,
          cipherSha256: entry.cipherSha256,
          recipient: entry.recipient,
        };
      }
    }
    return index;
  } catch {
    return {};
  }
}

/** Same-directory temp file + rename: a crash never leaves a half-written object. */
async function writeFileAtomically(path: string, bytes: Uint8Array): Promise<void> {
  const temp = `${path}.${randomUUID()}.tmp`;
  await writeFile(temp, bytes);
  await rename(temp, path);
}

export interface RestoreInput {
  bundleDir: string;
  databaseUrl: string;
  mediaDir: string;
  cleanMediaDir?: boolean;
  /** Directory of cas/<digest>.age objects; when set, restore never reads plaintext media. */
  casDir?: string;
  /** age identity used to decrypt casDir objects. */
  identity?: string;
}

function validManifestTables(tables: DisasterManifest["tables"]): boolean {
  if (!Array.isArray(tables) || tables.length !== TABLE_NAMES.length) return false;
  const remaining = new Set(TABLE_SET);
  return tables.every(
    (table) =>
      remaining.delete(table?.name) &&
      Number.isSafeInteger(table.rows) &&
      table.rows >= 0 &&
      (!DORMANT_TABLES.has(table.name) || table.rows === 0),
  );
}

// Check the entire inventory before even opening the target. migrate() itself
// writes schema and triggers, including when no data is subsequently restored.
function validateAndNormalizeRestoreTables(dump: DatabaseDump): string[] {
  if (!Array.isArray(dump?.tables)) return ["missing table list in dump"];
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const table of dump.tables) {
    if (!TABLE_SET.has(table?.name)) {
      errors.push(`unknown table in dump: ${table?.name}`);
      continue;
    }
    if (seen.has(table.name)) {
      errors.push(`duplicate table in dump: ${table.name}`);
      continue;
    }
    seen.add(table.name);
    if (!Array.isArray(table.rows)) {
      errors.push(`missing rows in dump: ${table.name}`);
      continue;
    }
    if (DORMANT_TABLES.has(table.name) && table.rows.length > 0) {
      errors.push(`unexpected rows for dormant table in dump: ${table.name}`);
      continue;
    }
    if (!preservesRowid(table.name)) continue;
    const ids = new Set<number>();
    for (const row of table.rows) {
      // Older v1 dumps used __rowid alone for FTS5 and both keys for its content table.
      const id = row?.["rowid"] ?? row?.["__rowid"];
      if (
        typeof id !== "number" ||
        !Number.isSafeInteger(id) ||
        id <= 0 ||
        ids.has(id) ||
        ("rowid" in row && row["rowid"] !== id) ||
        ("__rowid" in row && row["__rowid"] !== id)
      ) {
        errors.push(`invalid or duplicate rowid in dump: ${table.name}`);
        break;
      }
      ids.add(id);
      row["rowid"] = id;
    }
  }
  for (const name of TABLE_NAMES) {
    if (!seen.has(name)) errors.push(`missing table in dump: ${name}`);
  }
  return errors;
}

/**
 * Empty-database / empty-bucket drill used by `restore-verify.ts` and P1/P7 tests.
 * Targets local SQLite (`file:` or `:memory:`) so the full snapshot replays
 * atomically via `client.migrate()` without hitting remote Turso HTTP payload limits;
 * for production recovery, restore to a local SQLite file first and upload with
 * `turso db create --from-file`.
 */
export async function restoreDisasterBundle(input: RestoreInput): Promise<RestoreReport> {
  if (!input.databaseUrl.startsWith("file:") && input.databaseUrl !== ":memory:") {
    return {
      ok: false,
      tables: {},
      expectedTables: TABLE_NAMES.length,
      fkViolations: 0,
      mediaVerified: 0,
      mediaFailed: [],
      ftsAvailable: false,
      errors: [
        "restoreDisasterBundle targets a local file: or :memory: database; restore locally first and upload to Turso via `turso db create --from-file`",
      ],
    };
  }
  const bundleDir = resolve(input.bundleDir);
  const mediaDir = resolve(input.mediaDir);
  const casDir = input.casDir ? resolve(input.casDir) : null;
  const errors: string[] = [];
  const manifest = JSON.parse(
    await readFile(join(bundleDir, "manifest.json"), "utf8"),
  ) as DisasterManifest;
  if (manifest.format !== BACKUP_FORMAT || manifest.formatVersion !== BACKUP_FORMAT_VERSION) {
    return {
      ok: false,
      tables: {},
      expectedTables: TABLE_NAMES.length,
      fkViolations: 0,
      mediaVerified: 0,
      mediaFailed: [],
      ftsAvailable: false,
      errors: ["unsupported manifest format"],
    };
  }
  const databaseBytes = new Uint8Array(await readFile(join(bundleDir, "database.json")));
  if (
    manifest.databaseBytes !== databaseBytes.byteLength ||
    sha256Hex(databaseBytes) !== manifest.databaseSha256
  ) {
    return {
      ok: false,
      tables: {},
      expectedTables: TABLE_NAMES.length,
      fkViolations: 0,
      mediaVerified: 0,
      mediaFailed: [],
      ftsAvailable: false,
      errors: ["database dump checksum mismatch"],
    };
  }
  const dump = JSON.parse(Buffer.from(databaseBytes).toString("utf8")) as DatabaseDump;
  if (!validManifestTables(manifest.tables))
    errors.push("invalid or incomplete manifest table list");
  errors.push(...validateAndNormalizeRestoreTables(dump));
  if (errors.length) {
    return {
      ok: false,
      tables: {},
      expectedTables: TABLE_NAMES.length,
      fkViolations: 0,
      mediaVerified: 0,
      mediaFailed: [],
      ftsAvailable: false,
      errors,
    };
  }

  const handle = await createDatabase({ url: input.databaseUrl });
  const client = handle.client;
  const counts: Record<string, number> = {};
  let fkViolations = 0;
  let ftsAvailable = false;
  try {
    await migrate(client);
    for (const tableName of TABLE_NAMES) {
      const existing = await client.execute(`SELECT 1 FROM ${quoteIdentifier(tableName)} LIMIT 1`);
      if (existing.rows.length > 0) {
        return {
          ok: false,
          tables: {},
          expectedTables: TABLE_NAMES.length,
          fkViolations: 0,
          mediaVerified: 0,
          mediaFailed: [],
          ftsAvailable: false,
          errors: [`refusing to restore into non-empty target database (${tableName})`],
        };
      }
    }
    // Capture canonical trigger SQL directly from the migrated schema so restore
    // never duplicates DDL or drifts from future migrations.
    const triggerRows = await client.execute(
      `SELECT name, sql FROM sqlite_master
        WHERE type = 'trigger'
          AND (name IN ('initial_curator_grants', 'initial_user_profile') OR name GLOB 'mobile_*')
          AND sql IS NOT NULL
        ORDER BY name`,
    );
    const savedTriggers = triggerRows.rows.map((row) => ({
      name: String(row["name"]),
      sql: String(row["sql"]),
    }));
    const restoreStatements: Array<
      string | { sql: string; args: Array<string | number | bigint | Uint8Array | null> }
    > = savedTriggers.map((trigger) => `DROP TRIGGER IF EXISTS ${quoteIdentifier(trigger.name)}`);

    for (const table of dump.tables) {
      if (table.rows.length === 0) {
        counts[table.name] = 0;
        continue;
      }
      restoreStatements.push(`DELETE FROM ${quoteIdentifier(table.name)}`);
      const columnSet = new Set<string>();
      for (const row of table.rows) {
        for (const column of Object.keys(row)) {
          if (column !== "__rowid") columnSet.add(column);
        }
      }
      const columns = [...columnSet];
      const columnSql = columns.map(quoteIdentifier).join(", ");
      const placeholders = columns.map(() => "?").join(", ");
      const sql = `INSERT INTO ${quoteIdentifier(table.name)}(${columnSql}) VALUES (${placeholders})`;
      for (const row of table.rows) {
        const args = columns.map((column) =>
          row[column] === undefined
            ? null
            : (decodeValue(row[column]) as string | number | bigint | Uint8Array | null),
        );
        restoreStatements.push({ sql, args });
      }
      counts[table.name] = table.rows.length;
    }
    // Rebase each stream once, while derived writes (including head advancement)
    // are still disabled. Keep historical rows intact for disaster recovery.
    restoreStatements.push(
      "UPDATE mobile_streams SET bulk=0, epoch=epoch+1, head_seq=head_seq+1, floor_seq=head_seq+1",
      `INSERT INTO mobile_changes(stream_id,seq,entity_kind,entity_ref,root_ref,op,created_at)
       SELECT id,head_seq,kind,scope_ref,NULL,'reset',strftime('%Y-%m-%dT%H:%M:%fZ','now')
       FROM mobile_streams`,
    );
    counts["mobile_changes"] = (counts["mobile_changes"] ?? 0) + (counts["mobile_streams"] ?? 0);
    for (const trigger of savedTriggers) {
      restoreStatements.push(trigger.sql);
    }
    // `client.migrate()` disables foreign_keys outside the transaction, replays
    // every statement inside a single atomic transaction across file/HTTP/WS,
    // rolls back cleanly on any error, and restores foreign_keys on completion.
    await client.migrate(restoreStatements);
    await client.execute("PRAGMA foreign_keys = ON");
    const fk = await client.execute("PRAGMA foreign_key_check");
    fkViolations = fk.rows.length;
    if (fkViolations > 0) errors.push(`foreign_key_check returned ${fkViolations} rows`);

    for (const name of TABLE_NAMES) {
      const result = await client.execute(`SELECT count(*) AS c FROM ${quoteIdentifier(name)}`);
      const actual = Number(result.rows[0]?.["c"] ?? 0);
      if (actual !== counts[name])
        errors.push(`count mismatch for ${name}: ${actual} != ${counts[name]}`);
    }
    try {
      await client.execute(
        "SELECT count(*) FROM search_documents_fts WHERE search_documents_fts MATCH 'verification'",
      );
      ftsAvailable = true;
    } catch {
      ftsAvailable = false;
      errors.push("fts5 query failed");
    }
    // 01 R8 — every live media reference must resolve to a bundled object
    // with the recorded SHA-256, not merely to a file that happens to exist.
    const referenced = await client.execute(
      "SELECT storage_key, sha256 FROM media_assets WHERE status = 'active'",
    );
    const bundled = new Map(manifest.media.map((entry) => [entry.storageKey, entry.sha256]));
    for (const row of referenced.rows) {
      const key = String(row["storage_key"]);
      const expected = bundled.get(key);
      if (!expected) {
        errors.push(`referenced media missing from bundle: ${key}`);
      } else if (expected !== String(row["sha256"])) {
        errors.push(`referenced media checksum differs: ${key}`);
      }
    }
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  } finally {
    await client.execute("PRAGMA foreign_keys = ON").catch(() => undefined);
    client.close();
  }

  if (errors.length > 0) {
    return {
      ok: false,
      tables: counts,
      expectedTables: TABLE_NAMES.length,
      fkViolations,
      mediaVerified: 0,
      mediaFailed: [],
      ftsAvailable,
      errors,
    };
  }

  // Only mutate the target media directory after the target database was confirmed empty and restored without errors.
  if (input.cleanMediaDir) await rm(mediaDir, { recursive: true, force: true });
  await mkdir(mediaDir, { recursive: true });

  let mediaVerified = 0;
  const mediaFailed: string[] = [];
  for (const entry of manifest.media) {
    try {
      const storageKey = assertSafeKey(entry.storageKey);
      let bytes: Uint8Array;
      if (casDir) {
        if (!input.identity) throw new Error("CAS restore requires an age identity");
        const sealed = new Uint8Array(await readFile(join(casDir, casFileName(entry.casKey))));
        bytes = new Uint8Array(ageDecrypt(sealed, input.identity));
      } else {
        bytes = new Uint8Array(await readFile(join(bundleDir, "media", storageKey)));
      }
      if (bytes.byteLength !== entry.bytes) throw new Error("byte size mismatch");
      if (sha256Hex(bytes) !== entry.sha256) throw new Error("sha256 mismatch");
      const target = resolveRestoreMediaTarget(mediaDir, storageKey);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, bytes);
      mediaVerified += 1;
    } catch (error) {
      mediaFailed.push(
        `${entry.storageKey}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  if (mediaFailed.length > 0) errors.push(`${mediaFailed.length} media files failed verification`);

  return {
    ok: errors.length === 0,
    tables: counts,
    expectedTables: TABLE_NAMES.length,
    fkViolations,
    mediaVerified,
    mediaFailed,
    ftsAvailable,
    errors,
  };
}

export interface BackupGateResult {
  ok: boolean;
  reason: string;
  artifactKey: string;
  manifestKey: string;
  artifactSha256: string | null;
  /** Digest of the exact manifest bytes read by this gate; evidence only (no signature yet). */
  manifestSha256?: string;
  manifest: DisasterManifest | null;
}

/**
 * The gate's independent ground truth: live media objects that predate the
 * manifest snapshot. Row counts are not compared because legitimate writes
 * between the backup and the cleanup would otherwise invalidate a sound
 * backup; every pre-existing object must still appear in the sealed manifest.
 */
export interface BackupExpectation {
  media: ReadonlyArray<{ storageKey: string; createdAt: string }>;
}

/** SQLite CURRENT_TIMESTAMP ("YYYY-MM-DD HH:MM:SS", UTC) or ISO-8601. */
function snapshotEpoch(value: string): number {
  const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2}(?:\.\d+)?)$/u.exec(value.trim());
  const parsed = Date.parse(match ? `${match[1]}T${match[2]}Z` : value);
  return Number.isNaN(parsed) ? Number.POSITIVE_INFINITY : parsed;
}

/** 01 §R8 — cleanup never trusts request claims; it re-reads the backups bucket itself. */
export async function verifyDailyBackup(input: {
  provider: StorageProvider;
  dateKey: string;
  /** Live DB snapshot counts + live media key set; without it only self-consistency is checked. */
  expectation?: BackupExpectation;
  manifestPublicKey?: string;
}): Promise<BackupGateResult> {
  const artifactKey = backupArtifactName(input.dateKey);
  const manifestKey = `manifest-${input.dateKey}.json`;
  const manifestHead = await input.provider.headObject("backups", manifestKey);
  if (!manifestHead || manifestHead.byteSize <= 0) {
    return {
      ok: false,
      reason: "manifest_missing",
      artifactKey,
      manifestKey,
      artifactSha256: null,
      manifest: null,
    };
  }
  const manifestBytes = await input.provider.getObject("backups", manifestKey);
  if (!manifestBytes) {
    return {
      ok: false,
      reason: "manifest_unreadable",
      artifactKey,
      manifestKey,
      artifactSha256: null,
      manifest: null,
    };
  }
  if (manifestHead.byteSize !== manifestBytes.byteLength) {
    return {
      ok: false,
      reason: "manifest_size_mismatch",
      artifactKey,
      manifestKey,
      artifactSha256: null,
      manifest: null,
    };
  }
  const manifestSha256 = sha256Hex(manifestBytes);
  let manifest: DisasterManifest;
  try {
    manifest = JSON.parse(Buffer.from(manifestBytes).toString("utf8")) as DisasterManifest;
  } catch {
    return {
      ok: false,
      reason: "manifest_invalid_json",
      artifactKey,
      manifestKey,
      artifactSha256: null,
      manifest: null,
    };
  }
  if (manifest.format !== BACKUP_FORMAT || manifest.formatVersion !== BACKUP_FORMAT_VERSION) {
    return {
      ok: false,
      reason: "manifest_unsupported",
      artifactKey,
      manifestKey,
      artifactSha256: null,
      manifest,
    };
  }
  // A manifest that does not name a concrete artifact proves nothing about
  // the backup, so the gate refuses instead of synthesising a key.
  if (
    !manifest.artifact ||
    !Number.isSafeInteger(manifest.artifact.bytes) ||
    manifest.artifact.bytes <= 0 ||
    !/^[0-9a-f]{64}$/u.test(String(manifest.artifact.sha256))
  ) {
    return {
      ok: false,
      reason: "artifact_not_recorded",
      artifactKey,
      manifestKey,
      artifactSha256: null,
      manifest,
    };
  }
  if (manifest.dateKey !== input.dateKey) {
    return {
      ok: false,
      reason: "manifest_date_mismatch",
      artifactKey,
      manifestKey,
      artifactSha256: null,
      manifest,
    };
  }
  // The daily job has exactly one artifact name; a manifest pointing anywhere
  // else is not evidence of today's backup.
  if (manifest.artifact.name !== artifactKey) {
    return {
      ok: false,
      reason: "artifact_name_mismatch",
      artifactKey,
      manifestKey,
      artifactSha256: null,
      manifest,
    };
  }
  if (manifest.artifact.codec !== "zstd" || manifest.artifact.encrypted !== true) {
    return {
      ok: false,
      reason: "artifact_format",
      artifactKey,
      manifestKey,
      artifactSha256: null,
      manifest,
    };
  }
  // Production requires a detached Ed25519 signature over the exact manifest
  // bytes; the manifest is the only thing that authorises deletion, so its
  // provenance cannot rest on the same bucket it describes.
  const immutable = manifest.publication === "immutable-v1";
  if (immutable || input.provider.mode === "r2" || process.env["NODE_ENV"] === "production") {
    const signatureBytes = await input.provider.getObject(
      "backups",
      manifestSignatureKey(input.dateKey, immutable ? manifestSha256 : undefined),
    );
    const publicKey = input.manifestPublicKey ?? process.env["BACKUP_MANIFEST_PUBLIC_KEY"];
    if (!signatureBytes) {
      return {
        ok: false,
        reason: "manifest_signature_missing",
        artifactKey,
        manifestKey,
        artifactSha256: null,
        manifest,
      };
    }
    if (!publicKey) {
      return {
        ok: false,
        reason: "manifest_signature_unconfigured",
        artifactKey,
        manifestKey,
        artifactSha256: null,
        manifest,
      };
    }
    if (
      !verifyManifestBytes(manifestBytes, Buffer.from(signatureBytes).toString("utf8"), publicKey)
    ) {
      return {
        ok: false,
        reason: "manifest_signature_invalid",
        artifactKey,
        manifestKey,
        artifactSha256: null,
        manifest,
      };
    }
  }
  const createdAt = new Date(manifest.createdAt);
  if (Number.isNaN(createdAt.getTime()) || backupDateKey(createdAt) !== manifest.dateKey) {
    return {
      ok: false,
      reason: "manifest_created_at",
      artifactKey,
      manifestKey,
      artifactSha256: null,
      manifest,
    };
  }
  if (!validManifestTables(manifest.tables)) {
    return {
      ok: false,
      reason: "manifest_tables",
      artifactKey,
      manifestKey,
      artifactSha256: null,
      manifest,
    };
  }
  const expectation = input.expectation;
  if (!Array.isArray(manifest.media)) {
    return {
      ok: false,
      reason: "manifest_media_invalid",
      artifactKey,
      manifestKey,
      artifactSha256: null,
      manifest,
    };
  }
  // Every media row in the snapshot must name a distinct CAS ciphertext whose
  // bytes, size and SHA-256 are independently re-derived from the bucket.
  const seenCas = new Map<string, { sha256: string; cipherSha256: string; cipherBytes: number }>();
  const seenMediaKeys = new Set<string>();
  for (const entry of manifest.media) {
    if (
      !entry ||
      typeof entry.storageKey !== "string" ||
      !/^[0-9a-f]{64}$/u.test(String(entry.sha256)) ||
      !Number.isSafeInteger(entry.bytes) ||
      entry.bytes <= 0 ||
      !/^[0-9a-f]{64}$/u.test(String(entry.cipherSha256)) ||
      !Number.isSafeInteger(entry.cipherBytes) ||
      (entry.cipherBytes as number) <= entry.bytes
    ) {
      return {
        ok: false,
        reason: "manifest_media_invalid",
        artifactKey,
        manifestKey,
        artifactSha256: null,
        manifest,
      };
    }
    let safeKey: string;
    try {
      safeKey = assertSafeKey(entry.storageKey);
      casFileName(entry.casKey);
    } catch {
      return {
        ok: false,
        reason: "manifest_media_invalid",
        artifactKey,
        manifestKey,
        artifactSha256: null,
        manifest,
      };
    }
    if (seenMediaKeys.has(safeKey)) {
      return {
        ok: false,
        reason: "manifest_media_duplicate",
        artifactKey,
        manifestKey,
        artifactSha256: null,
        manifest,
      };
    }
    seenMediaKeys.add(safeKey);
    const prior = seenCas.get(entry.casKey);
    if (prior) {
      if (
        prior.sha256 !== entry.sha256 ||
        prior.cipherSha256 !== entry.cipherSha256 ||
        prior.cipherBytes !== entry.cipherBytes
      ) {
        return {
          ok: false,
          reason: "manifest_media_collision",
          artifactKey,
          manifestKey,
          artifactSha256: null,
          manifest,
        };
      }
      continue;
    }
    const casHead = await input.provider.headObject("backups", entry.casKey);
    if (!casHead || casHead.byteSize <= 0) {
      return {
        ok: false,
        reason: "cas_missing",
        artifactKey,
        manifestKey,
        artifactSha256: null,
        manifest,
      };
    }
    // The ciphertext is never smaller than its payload and its recorded size
    // must match the stored object exactly before any bytes are trusted.
    if (casHead.byteSize <= entry.bytes || casHead.byteSize !== entry.cipherBytes) {
      return {
        ok: false,
        reason: "cas_size_mismatch",
        artifactKey,
        manifestKey,
        artifactSha256: null,
        manifest,
      };
    }
    const casPrefix = await readPrefix(
      input.provider,
      "backups",
      entry.casKey,
      AGE_MAGIC.byteLength,
    );
    if (!casPrefix || !startsWithMagic(casPrefix, AGE_MAGIC)) {
      return {
        ok: false,
        reason: "cas_format",
        artifactKey,
        manifestKey,
        artifactSha256: null,
        manifest,
      };
    }
    const casDigest = input.provider.hashObject
      ? await input.provider.hashObject("backups", entry.casKey)
      : await input.provider
          .getObject("backups", entry.casKey)
          .then((bytes) =>
            bytes ? { byteSize: bytes.byteLength, sha256: sha256Hex(bytes) } : null,
          );
    if (!casDigest) {
      return {
        ok: false,
        reason: "cas_unreadable",
        artifactKey,
        manifestKey,
        artifactSha256: null,
        manifest,
      };
    }
    if (casDigest.byteSize !== entry.cipherBytes) {
      return {
        ok: false,
        reason: "cas_size_mismatch",
        artifactKey,
        manifestKey,
        artifactSha256: null,
        manifest,
      };
    }
    if (casDigest.sha256 !== entry.cipherSha256) {
      return {
        ok: false,
        reason: "cas_checksum_mismatch",
        artifactKey,
        manifestKey,
        artifactSha256: null,
        manifest,
      };
    }
    seenCas.set(entry.casKey, {
      sha256: entry.sha256,
      cipherSha256: entry.cipherSha256,
      cipherBytes: entry.cipherBytes,
    });
  }

  if (expectation) {
    // Objects written after the manifest snapshot are legitimately absent.
    for (const item of expectation.media) {
      let key: string;
      try {
        key = assertSafeKey(item.storageKey);
      } catch {
        return {
          ok: false,
          reason: "manifest_snapshot_mismatch",
          artifactKey,
          manifestKey,
          artifactSha256: null,
          manifest,
        };
      }
      if (snapshotEpoch(item.createdAt) > snapshotEpoch(manifest.createdAt)) continue;
      if (!seenMediaKeys.has(key)) {
        return {
          ok: false,
          reason: "manifest_snapshot_mismatch",
          artifactKey,
          manifestKey,
          artifactSha256: null,
          manifest,
        };
      }
    }
  }

  const key = backupArtifactStorageKey(manifest.artifact, immutable);
  const head = await input.provider.headObject("backups", key);
  if (!head || head.byteSize <= 0) {
    return {
      ok: false,
      reason: "artifact_missing",
      artifactKey: key,
      manifestKey,
      artifactSha256: null,
      manifest,
    };
  }
  if (head.byteSize !== manifest.artifact.bytes) {
    return {
      ok: false,
      reason: "artifact_size_mismatch",
      artifactKey: key,
      manifestKey,
      artifactSha256: null,
      manifest,
    };
  }
  if (immutable || input.provider.mode === "r2") {
    const prefix = await readPrefix(input.provider, "backups", key, AGE_MAGIC.byteLength);
    if (!prefix || head.byteSize <= AGE_MAGIC.byteLength || !startsWithMagic(prefix, AGE_MAGIC)) {
      return {
        ok: false,
        reason: "artifact_invalid_encryption",
        artifactKey: key,
        manifestKey,
        artifactSha256: null,
        manifest,
      };
    }
  }
  const expectedSha = manifest.artifact.sha256;
  const digest = input.provider.hashObject
    ? await input.provider.hashObject("backups", key)
    : await input.provider
        .getObject("backups", key)
        .then((bytes) => (bytes ? { byteSize: bytes.byteLength, sha256: sha256Hex(bytes) } : null));
  if (!digest) {
    return {
      ok: false,
      reason: "artifact_unreadable",
      artifactKey: key,
      manifestKey,
      artifactSha256: null,
      manifest,
    };
  }
  if (digest.byteSize !== head.byteSize) {
    return {
      ok: false,
      reason: "artifact_size_mismatch",
      artifactKey: key,
      manifestKey,
      artifactSha256: digest.sha256,
      manifest,
    };
  }
  if (digest.sha256 !== expectedSha) {
    return {
      ok: false,
      reason: "artifact_checksum_mismatch",
      artifactKey: key,
      manifestKey,
      artifactSha256: digest.sha256,
      manifest,
    };
  }
  return {
    ok: true,
    reason: "verified",
    artifactKey: key,
    manifestKey,
    artifactSha256: digest.sha256,
    manifestSha256,
    manifest,
  };
}
