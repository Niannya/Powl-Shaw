import { columns, keys } from "../storage/schema";
import { context, type StoragePartition, type PartitionContext } from "../storage/repository";
import { tables, type PersonalTable, type PersonalRow, type Operation, type Key } from "./types";

export const encode = (s: string) => new TextEncoder().encode(s);
export const decode = (b: Uint8Array) => new TextDecoder("utf-8", { fatal: true }).decode(b);
export async function sha256(bytes: Uint8Array) {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    bytes.buffer instanceof ArrayBuffer
      ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length)
      : bytes.slice(),
  );
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
}
export function personal(db: StoragePartition) {
  const ctx = context(db);
  if (ctx.scope !== "device" || ctx.location.partition !== "personal")
    throw Error("Personal partition required");
  return ctx;
}
export function component(value: string) {
  if (typeof value !== "string" || !/^[a-zA-Z0-9_-]{1,160}$/.test(value))
    throw Error("Unsafe path");
  return value;
}
export function positive(n: number) {
  if (!Number.isSafeInteger(n) || n < 1) throw Error("Invalid counter");
  return n;
}
export function keyOf(table: PersonalTable, row: PersonalRow | Key): Key {
  if (!tables.includes(table)) throw Error("Unknown personal table");
  const data = row as Record<string, unknown>;
  return Object.fromEntries(
    keys[table].map((k) => {
      const v = data[k];
      if (
        typeof v !== "string" ||
        (!v && k !== "target_id") ||
        /^(acct:|accounts[\\/])|[\\/\0]|^\.{1,2}$|%(2e|2f|5c)/i.test(v) ||
        (k === "scope_key" && v !== "device")
      )
        throw Error("Invalid personal key");
      return [k, v];
    }),
  );
}
export function entity(table: PersonalTable, row: PersonalRow | Key) {
  return JSON.stringify([table, keyOf(table, row)]);
}
export async function findRow(ctx: PartitionContext, table: PersonalTable, row: PersonalRow | Key) {
  const key = keyOf(table, row);
  const filter = Object.keys(key)
    .map((k) => k + "=?")
    .join(" AND ");
  return (
    await ctx.db.query<PersonalRow>(
      "SELECT * FROM " + table + " WHERE " + filter,
      ...Object.values(key),
    )
  )[0];
}
export function validateRow(table: PersonalTable, row: PersonalRow) {
  keyOf(table, row);
  const data = row as Record<string, unknown>;
  const fields = Object.entries(columns[table]);
  if (Object.keys(data).length !== fields.length) throw Error("Unexpected columns");
  for (const [name, col] of fields) {
    const value = data[name];
    if (value === null && !col.sql.includes("NOT NULL")) continue;
    if (col.sql.startsWith("INTEGER")) {
      if (
        !Number.isSafeInteger(value) ||
        (col.sql.includes("IN (0,1)") && value !== 0 && value !== 1)
      )
        throw Error("Invalid integer " + name);
      if (["revision", "content_revision", "reading_round", "round"].includes(name))
        positive(Number(value));
    } else {
      if (typeof value !== "string") throw Error("Invalid text " + name);
      if (col.sql.includes(" IN (") && !col.sql.match(/'[^']*'/g)?.includes("'" + value + "'"))
        throw Error("Invalid choice");
      if (name.endsWith("_json")) {
        const parsed = JSON.parse(value);
        if (
          ["tags_json", "completed_json", "active_spans_json"].includes(name) &&
          !Array.isArray(parsed)
        )
          throw Error("Invalid array");
        if (
          (data.key === "hideSharedBubbles" || data.key === "hide_shared_bubbles") &&
          typeof parsed !== "boolean"
        )
          throw Error("Invalid preference");
        if (data.key === "byos_source") {
          objectPath(parsed.hash);
          if (positive(parsed.size) > 512 * 1024 * 1024 || data.target_kind !== "book")
            throw Error("Invalid book source");
        }
      }
      if (
        (name === "scope_key" && value !== "device") ||
        (name === "source_kind" && !["local", "personal_cloud"].includes(value)) ||
        name.startsWith("canonical_") ||
        (/^(book_id|shelf_id|remote_ref|stable_identity)$/.test(name) &&
          /^acct:|^accounts[\\/]|(?:^|[\\/])\.\.(?:[\\/]|$)/i.test(value))
      )
        throw Error("Personal data only");
    }
  }
}
export function validateOperation(o: Operation, vault: string) {
  component(o.operation_id);
  if (
    o.scope_key !== "device" ||
    o.vault_id !== vault ||
    !Number.isSafeInteger(o.base_revision) ||
    o.base_revision < 0 ||
    Object.keys(o).some(
      (k) =>
        ![
          "operation_id",
          "vault_id",
          "scope_key",
          "table",
          "op",
          "row",
          "generation",
          "base_revision",
          "parents",
        ].includes(k),
    )
  )
    throw Error("Invalid BYOS operation");
  if (o.parents !== undefined) {
    if (!Array.isArray(o.parents) || o.parents.length > 2 || o.table !== "marks")
      throw Error("Invalid parents");
    for (const digest of o.parents) objectPath(digest);
  }
  positive(o.generation);
  const key = keyOf(o.table, o.row);
  if (o.op === "put") validateRow(o.table, o.row);
  else if (o.op !== "delete" || Object.keys(o.row).length !== Object.keys(key).length)
    throw Error("Invalid delete");
}
export const maxSegment = 256 * 1024;
// A fixed-width previous digest links committed segments, excluding orphaned uploads.
export function segments(ops: Operation[]) {
  const batches: Operation[][] = [];
  let batch: Operation[] = [],
    size = 0;
  for (const op of ops) {
    const length = encode(JSON.stringify(op)).length + 1;
    if (length + 100 > maxSegment) throw Error("Operation too large");
    if (batch.length >= 100 || size + length + 100 > maxSegment) {
      batches.push(batch);
      batch = [];
      size = 0;
    }
    batch.push(op);
    size += length;
  }
  if (batch.length) batches.push(batch);
  return batches;
}
export function journalBytes(batch: Operation[], previous: string | null) {
  return encode(batch.map((o, i) => JSON.stringify(i ? o : { ...o, previous })).join("\n") + "\n");
}
export function parseJournal(bytes: Uint8Array) {
  if (bytes.length > maxSegment) throw Error("Oversized segment");
  const lines = decode(bytes).trimEnd().split("\n");
  if (lines.length > 100) throw Error("Too many operations");
  const { previous, ...first } = JSON.parse(lines[0]!);
  return {
    previous: previous as string | null,
    ops: [first, ...lines.slice(1).map((line) => JSON.parse(line))] as Operation[],
  };
}
export const headPath = (device: string, epoch: number) =>
  "vault/writers/" + component(device) + "/" + positive(epoch) + "/head.json";
export function objectPath(hash: string) {
  if (!/^[a-f0-9]{64}$/.test(hash)) throw Error("Invalid digest");
  return "vault/objects/" + hash;
}
export function journalPath(device: string, epoch: number, seq: number, digest: string) {
  objectPath(digest);
  return (
    "vault/journals/" +
    component(device) +
    "/" +
    positive(epoch) +
    "-" +
    positive(seq) +
    "-" +
    digest +
    ".ndjson"
  );
}
