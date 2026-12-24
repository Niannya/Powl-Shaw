import {
  ZipReader,
  ZipWriter,
  Uint8ArrayReader,
  Uint8ArrayWriter,
  TextReader,
  TextWriter,
} from "@zip.js/zip.js";
import type { StoragePartition } from "../storage/repository";
import type { Rows } from "../storage/schema";
import { tables, type PersonalTable, type PersonalRow } from "../byos/types";
import { personal, validateRow, entity, findRow, encode, decode } from "../byos/journal";

export type BackupFormat = "json" | "md" | "zip";
type Data = { [K in PersonalTable]: Rows[K][] };
const limit = 64 * 1024 * 1024;
const marker = "\n\n~~~powlshaw-json\n";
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
  const json = JSON.stringify({ version: 1, data });
  if (encode(json).length > limit) throw Error("Backup too large");
  if (format === "json") return encode(json);
  // A fenced recovery record preserves exact locators, line breaks and metadata.
  const md = ledger(data);
  if (format === "md") return encode(md + marker + json + "\n~~~\n");
  const zip = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false, level: 0 });
  await zip.add("library.json", new TextReader(json));
  await zip.add("notes.md", new TextReader(md));
  return zip.close();
}
async function extract(format: BackupFormat, bytes: Uint8Array) {
  if (bytes.length > limit * 3) throw Error("Backup too large");
  if (format === "json") return decode(bytes);
  if (format === "md") {
    const md = decode(bytes).replaceAll("\r\n", "\n");
    const pos = md.lastIndexOf(marker);
    if (pos < 0 || !md.endsWith("\n~~~\n")) throw Error("Missing recovery record");
    return md.slice(pos + marker.length, -5);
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
      if (
        !names.delete(entry.filename) ||
        entry.directory ||
        entry.encrypted ||
        entry.uncompressedSize > limit ||
        entry.compressionMethod !== 0 ||
        entry.compressedSize !== entry.uncompressedSize
      )
        throw Error("Unsafe ZIP entry");
      if (entry.filename === "library.json") json = await entry.getData(new TextWriter());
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
export async function importBackup(
  store: StoragePartition,
  format: BackupFormat,
  bytes: Uint8Array,
) {
  const ctx = personal(store);
  const doc = JSON.parse(await extract(format, bytes));
  if (doc?.version !== 1 || Object.keys(doc).length !== 2) throw Error("Unknown backup version");
  const data: Data = doc.data;
  validate(data);
  return ctx.run((c) =>
    c.db.transaction(async () => {
      let inserted = 0;
      const conflicts: RestoreConflict[] = [];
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
          if (deleted || local) {
            if (deleted || JSON.stringify(local) !== JSON.stringify(row))
              conflicts.push({ entity_ref: ref, local: local ?? null, incoming: row });
            continue;
          }
          await c.put(table, row, true);
          inserted++;
        }
      await c.db.exec(
        "UPDATE byos_devices SET writer_epoch=writer_epoch+1,next_seq=1,acknowledged_heads_json='{}'",
      );
      return { inserted, conflicts };
    }),
  );
}
