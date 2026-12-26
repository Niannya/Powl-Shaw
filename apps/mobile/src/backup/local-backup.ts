import { ZipReader, ZipWriter, Uint8ArrayReader, Uint8ArrayWriter } from "@zip.js/zip.js";
import type { ReaderPrefs, StoredBook, StoredMark } from "../storage/golden-store";
import type { StoragePartition } from "../storage/repository";
import type { Rows } from "../storage/schema";
import { tables, type PersonalTable, type PersonalRow } from "../byos/types";
import { personal, validateRow, entity, findRow, encode, decode } from "../byos/journal";

export type BackupFormat = "json" | "md" | "zip";
type Data = { [K in PersonalTable]: Rows[K][] };
interface SnapshotBackup {
  personalBooks?: readonly StoredBook[];
  marks: readonly StoredMark[];
  memos?: Readonly<Record<string, string>>;
  prefs?: Partial<ReaderPrefs> & { hideAnnotations?: Readonly<Record<string, boolean>> };
}
const backupEntryLimit = 64 * 1024 * 1024;
const marker = "\n\n~~~powlshaw-json\n";

export function backupFormat(fileName: string): BackupFormat {
  const lower = fileName.toLowerCase();
  return lower.endsWith(".zip") ? "zip" : lower.endsWith(".md") ? "md" : "json";
}

export function backupFileLimit(format: BackupFormat) {
  // Markdown and ZIP also contain the human-readable notes.
  return format === "json" ? backupEntryLimit : backupEntryLimit * 3;
}

export function assertBackupSize(byteLength: number, format?: BackupFormat) {
  const maxBytes = format ? backupFileLimit(format) : backupEntryLimit;
  if (byteLength > maxBytes) {
    throw Error(
      `${format ? "备份文件" : "备份中的单项内容"}不能超过 ${maxBytes / 1024 / 1024} MiB`,
    );
  }
}

function encodeBackupText(text: string, format?: BackupFormat) {
  // UTF-16 length is only a lower bound. Check the actual bytes before writing.
  assertBackupSize(text.length, format);
  const bytes = encode(text);
  assertBackupSize(bytes.byteLength, format);
  return bytes;
}

function validate(data: Data) {
  if (!data || Object.keys(data).length !== tables.length) throw Error("Invalid backup");
  const seen = new Set<string>();
  for (const table of tables) {
    if (!Array.isArray(data[table])) throw Error("Missing table " + table);
    for (const row of data[table]) {
      validateRow(table, row);
      const ref = entity(table, row);
      if (seen.has(ref)) throw Error("Duplicate key");
      seen.add(ref);
      if (
        "book_id" in row &&
        row.book_id !== null &&
        !seen.has(entity("local_books", { id: row.book_id }))
      )
        throw Error("Unknown book");
      if ("shelf_id" in row && !seen.has(entity("shelves", { id: row.shelf_id })))
        throw Error("Unknown shelf");
    }
  }
}
function ledger(data: Data) {
  const groups = new Map<string | null, string[]>();
  const titles = new Map(data.local_books.map((b) => [b.id, b.title]));
  for (const m of data.marks) {
    const notes = groups.get(m.book_id) ?? [];
    const body = [m.quote, m.note].filter(Boolean).join("\n");
    notes.push(
      "### " +
        (m.kind === "book_note" ? "本书备忘" : "笔记") +
        "\n\n    " +
        body.replace(/\r?\n/g, "\n    "),
    );
    groups.set(m.book_id, notes);
  }
  const lines = ["# 全部笔记"];
  for (const [id, notes] of groups)
    lines.push(
      "## " +
        (id ? (titles.get(id) ?? "未分类") : "未分类")
          .replace(/[\r\n]/g, " ")
          .replaceAll("<", "&lt;"),
      ...notes,
    );
  return lines.join("\n\n");
}
export async function exportBackup(store: StoragePartition, format: BackupFormat) {
  const data = await personal(store).run((ctx) =>
    ctx.db.transaction(async () => {
      const entries = [];
      for (const table of tables)
        entries.push([table, await ctx.db.query("SELECT * FROM " + table)]);
      return Object.fromEntries(entries) as Data;
    }),
  );
  validate(data);
  return packBackup(format, JSON.stringify({ version: 1, data }), () => ledger(data));
}

export async function packBackup(format: BackupFormat, json: string, renderNotes: () => string) {
  const record = encodeBackupText(json, "json");
  if (format === "json") return record;
  const md = renderNotes();
  // A fenced recovery record preserves exact locators, line breaks and metadata.
  if (format === "md") return encodeBackupText(md + marker + json + "\n~~~\n", format);
  const notes = encodeBackupText(md);
  const zip = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false, level: 0 });
  await zip.add("library.json", new Uint8ArrayReader(record));
  await zip.add("notes.md", new Uint8ArrayReader(notes));
  const bytes = await zip.close();
  assertBackupSize(bytes.byteLength, format);
  return bytes;
}
export async function extractBackup(format: BackupFormat, bytes: Uint8Array) {
  assertBackupSize(bytes.byteLength, format);
  if (format === "json") return decode(bytes);
  if (format === "md") {
    const md = decode(bytes).replaceAll("\r\n", "\n");
    const pos = md.lastIndexOf(marker);
    if (pos < 0 || !md.endsWith("\n~~~\n")) throw Error("Missing recovery record");
    const json = md.slice(pos + marker.length, -5);
    encodeBackupText(json, "json");
    return json;
  }
  if (format !== "zip") throw Error("Unknown format");
  const zip = new ZipReader(new Uint8ArrayReader(bytes), {
    useWebWorkers: false,
    checkSignature: true,
    checkOverlappingEntry: true,
  });
  try {
    const names = new Set(["library.json", "notes.md"]);
    let json = "";
    for await (const entry of zip.getEntriesGenerator()) {
      // Both exporters store entries verbatim. Only a 1:1 ratio is supported.
      if (
        !names.delete(entry.filename) ||
        entry.directory ||
        entry.encrypted ||
        !Number.isSafeInteger(entry.uncompressedSize) ||
        entry.uncompressedSize < 0 ||
        entry.uncompressedSize > bytes.length ||
        entry.compressionMethod !== 0 ||
        entry.compressedSize !== entry.uncompressedSize
      )
        throw Error("Unsafe ZIP entry");
      assertBackupSize(entry.uncompressedSize);
      // Stream both entries so signature and overlap checks cover notes.md too.
      const size = entry.uncompressedSize;
      const buffer = entry.filename === "library.json" ? new Uint8Array(size) : undefined;
      let written = 0;
      await entry.getData(
        new WritableStream<Uint8Array>({
          write(chunk) {
            if (chunk.byteLength > size - written) throw Error("ZIP entry too large");
            buffer?.set(chunk, written);
            written += chunk.byteLength;
          },
        }),
      );
      if (written !== size) throw Error("Incomplete ZIP entry");
      if (buffer) json = decode(buffer);
    }
    if (names.size) throw Error("Incomplete backup");
    return json;
  } finally {
    await zip.close();
  }
}
export interface RestoreConflict {
  entity_ref: string;
  local: PersonalRow | null;
  incoming: PersonalRow;
}

// Both v1 writers use the same JSON, Markdown and ZIP containers. Dispatch after extraction
// so a malformed table archive can never fall through to the less restrictive snapshot reader.
export async function readPersonalBackup(format: BackupFormat, bytes: Uint8Array) {
  const doc = JSON.parse(await extractBackup(format, bytes));
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) throw Error("备份格式无效");
  if ("data" in doc) {
    if (doc.version !== 1 || Object.keys(doc).length !== 2) throw Error("Unknown backup version");
    const data: Data = doc.data;
    validate(data);
    return {
      kind: "tables" as const,
      data,
      restore: (store: StoragePartition) => importBackupRows(store, data),
    };
  }
  const snapshot: SnapshotBackup = doc;
  if (
    (doc.version !== undefined && doc.version !== 1) ||
    !Array.isArray(snapshot.marks) ||
    snapshot.marks.some(
      (m) =>
        typeof m?.id !== "string" ||
        typeof m.bookId !== "string" ||
        typeof m.note !== "string" ||
        typeof m.quote !== "string",
    ) ||
    (snapshot.personalBooks !== undefined &&
      (!Array.isArray(snapshot.personalBooks) ||
        snapshot.personalBooks.some((book) => typeof book?.id !== "string"))) ||
    [snapshot.memos, snapshot.prefs].some(
      (value) =>
        value !== undefined && (!value || typeof value !== "object" || Array.isArray(value)),
    )
  )
    throw Error("备份格式无效");
  return { kind: "snapshot" as const, snapshot };
}

export async function importBackup(
  store: StoragePartition,
  format: BackupFormat,
  bytes: Uint8Array,
) {
  const backup = await readPersonalBackup(format, bytes);
  if (backup.kind !== "tables") throw Error("Expected a table backup");
  return backup.restore(store);
}

// A new installation already has reader defaults. An explicit restore may replace those
// settings, but must leave unrelated preferences and deleted or mismatched books alone.
function readerSetting(
  row: Rows["preferences"],
  bookIds: ReadonlySet<string>,
  blocked: ReadonlySet<string>,
  local: PersonalRow | null | undefined,
): Rows["preferences"] | undefined {
  if (row.target_kind === "book") {
    return bookIds.has(row.target_id) &&
      (row.key === "hide_shared_bubbles" || row.key === "hideAnnotations") &&
      (row.value_json === "true" || row.value_json === "false")
      ? row
      : undefined;
  }
  if (row.target_kind !== "global" || row.target_id !== "reader" || row.key !== "golden_prefs")
    return;
  const prefs = JSON.parse(row.value_json);
  if (!prefs || typeof prefs !== "object" || Array.isArray(prefs)) throw Error("阅读设置格式无效");
  for (const key of ["hideAnnotations", "hideSharedBubblesByBook"]) {
    if (!prefs[key]) continue;
    prefs[key] = Object.fromEntries(
      Object.entries(prefs[key]).filter(
        ([id, value]) =>
          typeof value === "boolean" &&
          bookIds.has(id) &&
          !blocked.has(entity("local_books", { id })),
      ),
    );
  }
  if (
    local &&
    "target_kind" in local &&
    local.target_kind === "global" &&
    local.target_id === "reader" &&
    local.key === "golden_prefs"
  ) {
    let localPrefs: Record<string, unknown> | undefined;
    try {
      const parsed = JSON.parse(local.value_json);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
        localPrefs = parsed as Record<string, unknown>;
    } catch {
      // Replace malformed local settings with the validated incoming settings.
    }
    if (localPrefs) {
      for (const key of ["hideAnnotations", "hideSharedBubblesByBook"]) {
        const localMap = localPrefs[key];
        const incomingMap = prefs[key];
        if (localMap && typeof localMap === "object" && !Array.isArray(localMap))
          prefs[key] = { ...(localMap as Record<string, boolean>), ...incomingMap };
      }
    }
  }
  return { ...row, value_json: JSON.stringify(prefs) };
}

async function importBackupRows(store: StoragePartition, data: Data) {
  const ctx = personal(store);
  return ctx.run((c) =>
    c.db.transaction(async () => {
      let inserted = 0;
      const conflicts: RestoreConflict[] = [];
      const bookIds = new Set(data.local_books.map((book) => book.id));
      const blocked = new Set(
        (await c.db.query<{ entity_ref: string }>("SELECT entity_ref FROM byos_tombstones")).map(
          (t) => t.entity_ref,
        ),
      );
      for (const table of tables)
        for (const row of data[table]) {
          const ref = entity(table, row);
          const local = await findRow(c, table, row);
          // Never attach restored notes or preferences to a different book reusing this ID.
          if (
            local &&
            "stable_identity" in local &&
            "stable_identity" in row &&
            local.stable_identity !== row.stable_identity
          )
            blocked.add(ref);
          const bookId =
            "book_id" in row
              ? row.book_id
              : "target_kind" in row && row.target_kind === "book"
                ? row.target_id
                : null;
          const deleted =
            blocked.has(ref) ||
            (bookId && blocked.has(entity("local_books", { id: bookId }))) ||
            ("shelf_id" in row && blocked.has(entity("shelves", { id: row.shelf_id })));
          const setting =
            !deleted && "target_kind" in row
              ? readerSetting(row, bookIds, blocked, local)
              : undefined;
          if (deleted || (local && !setting)) {
            if (deleted || JSON.stringify(local) !== JSON.stringify(row))
              conflicts.push({ entity_ref: ref, local: local ?? null, incoming: row });
            continue;
          }
          await c.put(table, setting ?? row, !setting);
          if (!local) inserted++;
        }
      await c.db.exec(
        "UPDATE byos_devices SET writer_epoch=writer_epoch+1,next_seq=1,acknowledged_heads_json='{}'",
      );
      return { inserted, conflicts };
    }),
  );
}
