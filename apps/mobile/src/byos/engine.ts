import { type StoragePartition, type PartitionContext } from "../storage/repository";
import type { Input, Rows } from "../storage/schema";
import {
  CloudConflict,
  CHUNK,
  resolutions,
  tables,
  type CloudTransport,
  type Operation,
  type PersonalRow,
  type PersonalTable,
  type Resolution,
  type Key,
  type Bytes,
} from "./types";
import {
  component,
  decode,
  encode,
  entity,
  findRow,
  headPath,
  journalBytes,
  journalPath,
  keyOf,
  objectPath,
  parseJournal,
  personal,
  positive,
  segments,
  sha256,
  validateOperation,
  validateRow,
} from "./journal";
import { exportBackup, importBackup } from "../backup/local-backup";

type Head = { seq: number; digest: string };
type Device = Rows["byos_devices"];
type Conflict = Rows["sync_conflicts"];
type Mark = Rows["marks"];
const uuid = () => crypto.randomUUID();
// SQLite and incoming JSON may enumerate fields in different orders.
const versionDigest = (row: PersonalRow) =>
  sha256(encode(JSON.stringify(row, Object.keys(row).sort())));
const revision = (r: PersonalRow | undefined) =>
  r
    ? "revision" in r
      ? r.revision
      : "content_revision" in r
        ? r.content_revision
        : "updated_at" in r
          ? r.updated_at
          : 0
    : 0;
function portable(row: PersonalRow): PersonalRow {
  return "local_file_released" in row ? { ...row, local_file_released: 0 as const } : row;
}
export class ByosEngine {
  private readonly ctx: PartitionContext;
  constructor(
    private readonly store: StoragePartition,
    private readonly cloud: CloudTransport,
    readonly vault: string,
    readonly device: string,
  ) {
    this.ctx = personal(store);
    component(vault);
    component(device);
  }
  private transaction<T>(fn: (c: PartitionContext) => Promise<T>) {
    return this.ctx.run((c) => c.db.transaction(() => fn(c)));
  }
  private async deleted(c: PartitionContext, ref: string) {
    const [t] = await c.db.query<{ generation: number }>(
      "SELECT generation FROM byos_tombstones WHERE vault_id=? AND entity_ref=? ORDER BY generation DESC LIMIT 1",
      this.vault,
      ref,
    );
    return t?.generation ?? 0;
  }
  private async blocked(c: PartitionContext, table: PersonalTable, row: PersonalRow) {
    if (await this.deleted(c, entity(table, row))) return true;
    const memoBook =
      table === "marks" && "id" in row && typeof row.id === "string" && row.id.startsWith("memo:")
        ? row.id.slice(5)
        : null;
    const book =
      ("book_id" in row ? row.book_id : null) ??
      ("target_kind" in row && row.target_kind === "book" ? row.target_id : null) ??
      memoBook;
    if (book && (await this.deleted(c, entity("local_books", { id: book })))) return true;
    return "shelf_id" in row && !!(await this.deleted(c, entity("shelves", { id: row.shelf_id })));
  }
  private async pruneBlockedOutbox(c: PartitionContext) {
    const pending = await c.db.query<Rows["sync_outbox"]>(
      "SELECT * FROM sync_outbox WHERE channel='byos' AND root_ref=? AND state='pending'",
      this.vault,
    );
    for (const p of pending) {
      let op: Operation | null = null;
      try {
        op = JSON.parse(p.payload_json) as Operation;
      } catch {
        op = null;
      }
      if (op && op.op === "put" && (await this.blocked(c, op.table, op.row))) {
        await c.db.exec(
          "DELETE FROM sync_outbox WHERE channel='byos' AND root_ref=? AND operation_id=?",
          this.vault,
          p.operation_id,
        );
      }
    }
  }
  // Books have a content revision, but renaming them does not change the bytes.
  // For metadata without a row revision use a persistent per-entity logical clock.
  private async metadataClock(
    c: PartitionContext,
    table: PersonalTable,
    row: PersonalRow,
    id: string,
    base?: number,
  ) {
    const stream_ref = "metadata:" + this.vault + ":" + entity(table, row);
    const [cursor] = await c.db.query<Rows["sync_cursors"]>(
      "SELECT * FROM sync_cursors WHERE channel='byos' AND scope_key='device' AND stream_ref=?",
      stream_ref,
    );
    const previous = base ?? cursor?.seq ?? 0;
    const seq = positive(previous + 1);
    if (
      cursor &&
      (cursor.seq > seq || (cursor.seq === seq && JSON.parse(cursor.checkpoint_json!) >= id))
    )
      return null;
    await c.put("sync_cursors", {
      channel: "byos",
      stream_ref,
      epoch: 1,
      seq,
      checkpoint_json: JSON.stringify(id),
    });
    return previous;
  }
  private async enqueue(c: PartitionContext, o: Operation) {
    validateOperation(o, this.vault);
    segments([o]);
    await c.put(
      "sync_outbox",
      {
        channel: "byos",
        operation_id: o.operation_id,
        root_ref: this.vault,
        entity_ref: entity(o.table, o.row),
        op: o.op,
        payload_json: JSON.stringify(o),
        expected_revision: o.base_revision,
        state: "pending",
      },
      true,
    );
    await this.remember(c, o);
  }
  private async remember(c: PartitionContext, o: Operation) {
    const digest = await sha256(encode(JSON.stringify(o)));
    const [prior] = await c.db.query<{ digest: string }>(
      "SELECT digest FROM applied_operations WHERE channel='byos' AND scope_key='device' AND operation_id=?",
      o.operation_id,
    );
    if (prior && prior.digest !== digest) throw Error("Reused operation ID");
    if (!prior)
      await c.put(
        "applied_operations",
        { channel: "byos", operation_id: o.operation_id, digest, applied_at: Date.now() },
        true,
      );
    return !!prior;
  }
  /** Save and queue atomically. Existing rows can also be passed here for initial sync. */
  save<T extends PersonalTable>(table: T, input: Input<T>) {
    return this.transaction((c) => this.put(c, table, input));
  }
  private async put<T extends PersonalTable>(
    c: PartitionContext,
    table: T,
    input: Input<T>,
    other?: Mark,
  ) {
    const partial = { scope_key: "device", ...input } as unknown as PersonalRow;
    const old = await findRow(c, table, partial);
    if (old && "local_file_released" in old && old.local_file_released)
      input = { ...input, local_file_released: 1 };
    if (old && "revision" in old)
      input = {
        ...input,
        revision: Math.max(old.revision + 1, "revision" in input ? Number(input.revision ?? 0) : 0),
      };
    await c.put(table, input);
    const row = await findRow(c, table, partial);
    if (!row || (await this.blocked(c, table, row))) throw Error("Deleted entity");
    validateRow(table, row);
    const ancestry =
      table === "marks" && old
        ? { parents: await Promise.all((other ? [old, other] : [old]).map(versionDigest)) }
        : {};
    if (table === "marks" && old)
      await this.reconcileBranches(c, entity("marks", row), ancestry.parents, row);
    const operation_id = uuid();
    const base_revision =
      "revision" in row || table === "reading_progress"
        ? Math.max(revision(old), revision(other))
        : await this.metadataClock(c, table, row, operation_id);
    if (base_revision === null) throw Error("Stale metadata");
    await this.enqueue(c, {
      vault_id: this.vault,
      operation_id,
      scope_key: "device",
      table,
      op: "put",
      row: portable(row),
      generation: 1,
      base_revision,
      ...ancestry,
    });
  }
  async deleteBook(id: string, mode: "仅删除本地文件" | "彻底删除") {
    if (mode === "彻底删除") return this.remove("local_books", { id });
    if (mode !== "仅删除本地文件") throw Error("Unknown deletion mode");
    await this.transaction(async (c) => {
      await c.db.exec("UPDATE local_books SET local_file_released=1 WHERE id=?", id);
    });
  }
  remove(table: PersonalTable, key: Key) {
    return this.transaction(async (c) => {
      const row = keyOf(table, key);
      const generation = 1 + Math.max(1, await this.deleted(c, entity(table, row)));
      const op: Operation = {
        vault_id: this.vault,
        operation_id: uuid(),
        scope_key: "device",
        table,
        op: "delete",
        row,
        generation,
        base_revision: revision(await findRow(c, table, row)),
      };
      await this.erase(c, op);
      await this.enqueue(c, op);
    });
  }
  private async erase(c: PartitionContext, o: Operation) {
    const ref = entity(o.table, o.row);
    if (o.generation < (await this.deleted(c, ref))) return;
    await c.put("byos_tombstones", {
      vault_id: this.vault,
      entity_ref: ref,
      generation: o.generation,
      operation_id: o.operation_id,
      deleted_at: Date.now(),
      deletion_flags: 1,
    });
    const key = keyOf(o.table, o.row);
    await c.db.exec(
      "DELETE FROM " +
        o.table +
        " WHERE " +
        Object.keys(key)
          .map((k) => k + "=?")
          .join(" AND "),
      ...Object.values(key),
    );
    if (o.table === "local_books")
      await c.db.exec("DELETE FROM preferences WHERE target_kind='book' AND target_id=?", key.id!);
    await this.closeConflicts(c, ref);
    await this.pruneBlockedOutbox(c);
  }
  private closeConflicts(c: PartitionContext, ref: string) {
    return c.db.exec(
      "UPDATE sync_conflicts SET state='resolved' WHERE entity_ref=? AND state='open' AND id GLOB ?",
      ref,
      "byos:" + this.vault + ":*",
    );
  }
  private async reconcileBranches(
    c: PartitionContext,
    ref: string,
    parents: readonly string[] | undefined,
    baseline?: PersonalRow,
  ) {
    const open = await c.db.query<Conflict>(
      "SELECT * FROM sync_conflicts WHERE entity_ref=? AND state='open' AND id GLOB ?",
      ref,
      "byos:" + this.vault + ":*",
    );
    for (const conflict of open) {
      if (parents?.includes(await versionDigest(JSON.parse(conflict.remote_version_json)))) {
        await c.db.exec(
          "UPDATE sync_conflicts SET state=? WHERE id=?",
          baseline ? "resolved" : "superseded",
          conflict.id,
        );
      } else if (baseline) {
        await c.db.exec(
          "UPDATE sync_conflicts SET local_version_json=? WHERE id=?",
          JSON.stringify(baseline),
          conflict.id,
        );
      }
    }
  }
  private async merge(c: PartitionContext, o: Operation) {
    validateOperation(o, this.vault);
    if (await this.remember(c, o)) return;
    if (o.op === "delete") return this.erase(c, o);
    if (await this.blocked(c, o.table, o.row)) return;
    const old = await findRow(c, o.table, o.row);
    const row = portable(o.row);
    if (old && "local_file_released" in old && "local_file_released" in row)
      row.local_file_released = old.local_file_released;
    if (old && "kind" in old && "kind" in row) {
      const ref = entity("marks", row);
      const current = await versionDigest(old);
      if (current === (await versionDigest(row))) return;
      if (o.parents ? !o.parents.includes(current) : old.revision > o.base_revision) {
        // Replace an open remote branch only when its successor names that exact version.
        await this.reconcileBranches(c, ref, o.parents);
        await c.put(
          "sync_conflicts",
          {
            id: "byos:" + this.vault + ":" + o.operation_id,
            entity_ref: ref,
            base_revision: o.base_revision,
            local_version_json: JSON.stringify(old),
            remote_version_json: JSON.stringify(row),
            state: "open",
            created_at: Date.now(),
          },
          true,
        );
        return;
      }
    }
    if (!("revision" in row) && o.table !== "reading_progress") {
      if ((await this.metadataClock(c, o.table, row, o.operation_id, o.base_revision)) === null)
        return;
    } else if (
      old &&
      (revision(old) > revision(row) ||
        (revision(old) === revision(row) && JSON.stringify(old) >= JSON.stringify(row)))
    )
      return;
    await c.put(o.table, row);
    if (old && o.table === "marks") {
      const baseline = await findRow(c, "marks", row);
      if (!baseline) throw Error("Missing merged mark");
      await this.reconcileBranches(c, entity("marks", row), o.parents, baseline);
    }
  }
  apply(ops: Operation[]) {
    return this.transaction(async (c) => {
      for (const o of ops) await this.merge(c, o);
    });
  }
  resolve(id: string, choice: Resolution = "keep_both") {
    return this.transaction(async (c) => {
      if (!id.startsWith("byos:" + this.vault + ":") || !Object.hasOwn(resolutions, choice))
        throw Error("Invalid resolution");
      const [conflict] = await c.db.query<Conflict>("SELECT * FROM sync_conflicts WHERE id=?", id);
      if (conflict?.state === choice) return;
      if (!conflict || conflict.state !== "open") throw Error("Conflict already closed");
      const local: Mark = JSON.parse(conflict.local_version_json),
        remote: Mark = JSON.parse(conflict.remote_version_json);
      const current = await findRow(c, "marks", local);
      if (JSON.stringify(current) !== conflict.local_version_json)
        throw Error("Local version changed");
      const next = Math.max(local.revision, remote.revision) + 1;
      await this.put(
        c,
        "marks",
        { ...(choice === "keep_cloud" ? remote : local), revision: next },
        remote,
      );
      if (choice === "keep_both")
        await this.put(c, "marks", {
          ...remote,
          id: "copy:" + (await sha256(encode(id))),
          revision: 1,
        });
      await c.db.exec("UPDATE sync_conflicts SET state=? WHERE id=?", choice, id);
    });
  }
  private async writer() {
    const [state] = await this.store.list("byos_devices", {
      vault_id: this.vault,
      device_id: this.device,
    });
    return (
      state ?? {
        vault_id: this.vault,
        device_id: this.device,
        writer_epoch: 1,
        next_seq: 1,
        acknowledged_heads_json: "{}",
        last_seen_at: Date.now(),
      }
    );
  }
  private async advance(state: Device, head?: Head, published: Operation[] = []) {
    return this.transaction(async (c) => {
      const [latest] = await c.db.query<Device>(
        "SELECT * FROM byos_devices WHERE vault_id=? AND device_id=?",
        this.vault,
        this.device,
      );
      if (
        latest &&
        (latest.writer_epoch !== state.writer_epoch || latest.next_seq !== state.next_seq)
      )
        throw new CloudConflict();
      await c.put("byos_devices", {
        ...state,
        writer_epoch: head ? state.writer_epoch : positive(state.writer_epoch + 1),
        next_seq: head ? head.seq + 1 : 1,
        acknowledged_heads_json: JSON.stringify(head ?? {}),
        last_seen_at: Date.now(),
      });
      for (const o of published)
        await c.db.exec(
          "DELETE FROM sync_outbox WHERE channel='byos' AND root_ref=? AND operation_id=?",
          this.vault,
          o.operation_id,
        );
    });
  }
  async rotateWriter() {
    await this.advance(await this.writer());
  }
  private async immutable(path: string, bytes: Bytes) {
    try {
      await this.cloud.write(path, bytes);
    } catch (e) {
      if (!(e instanceof CloudConflict)) throw e;
      const existing = await this.cloud.read(path);
      if (!existing || (await sha256(existing.bytes)) !== (await sha256(bytes))) throw e;
    }
  }
  async push() {
    const pending = await this.store.list("sync_outbox", {
      channel: "byos",
      root_ref: this.vault,
      state: "pending",
    });
    const legacyDeviceRef = entity("preferences", {
      scope_key: "device",
      target_kind: "global",
      target_id: "byos",
      key: "device_id",
    });
    const ops: Operation[] = [];
    const staleIds: string[] = [];
    await this.transaction(async (c) => {
      for (const p of pending) {
        if (p.entity_ref === legacyDeviceRef) {
          staleIds.push(p.operation_id);
          continue;
        }
        const op = JSON.parse(p.payload_json) as Operation;
        if (op.op === "put" && (await this.blocked(c, op.table, op.row))) {
          staleIds.push(p.operation_id);
          continue;
        }
        ops.push(op);
      }
      for (const opId of staleIds) {
        await c.db.exec(
          "DELETE FROM sync_outbox WHERE channel='byos' AND root_ref=? AND operation_id=?",
          this.vault,
          opId,
        );
      }
    });
    if (!ops.length) return;
    for (const o of ops) validateOperation(o, this.vault);
    const batches = segments(ops);
    for (let attempt = 0; attempt < 32; attempt++) {
      const state = await this.writer();
      const epoch = state.writer_epoch;
      const path = headPath(this.device, epoch);
      const old = await this.cloud.read(path);
      const head: Head | null = old ? JSON.parse(decode(old.bytes)) : null;
      if (
        (head?.seq ?? 0) !== state.next_seq - 1 ||
        head?.digest !== JSON.parse(state.acknowledged_heads_json).digest
      ) {
        await this.advance(state);
        continue;
      }
      let seq = state.next_seq - 1,
        digest = head?.digest ?? null;
      for (const batch of batches) {
        const bytes = journalBytes(batch, digest);
        digest = await sha256(bytes);
        await this.immutable(journalPath(this.device, epoch, ++seq, digest), bytes);
      }
      if (!digest) throw Error("Empty journal");
      try {
        await this.cloud.write(path, encode(JSON.stringify({ seq, digest })), old?.etag);
      } catch (e) {
        if (!(e instanceof CloudConflict)) throw e;
        await this.advance(state);
        continue;
      }
      await this.advance(state, { seq, digest }, ops);
      return;
    }
    throw new CloudConflict("Writer takeover failed");
  }

  async pull() {
    const changes: Operation[] = [];
    const cursors: Input<"sync_cursors">[] = [];
    for (const path of await this.cloud.list("vault/writers/")) {
      const match = /^vault\/writers\/([\w-]+)\/([1-9]\d*)\/head\.json$/.exec(path);
      if (!match) continue;
      const device = match[1]!,
        epoch = positive(Number(match[2]));
      const stream_ref = this.vault + "/" + device + "/" + epoch;
      const [cursor] = await this.store.list("sync_cursors", { channel: "byos", stream_ref });
      const file = await this.cloud.read(path);
      if (!file) throw Error("Missing head");
      const head: Head = JSON.parse(decode(file.bytes));
      const last = cursor?.seq ?? 0;
      if (positive(head.seq) < last) throw Error("Head rollback");
      let digest: string | null = head.digest;
      const batches: Operation[][] = [];
      for (let seq = head.seq; seq > last; seq--) {
        if (!digest) throw Error("Missing digest");
        const segment = await this.cloud.read(journalPath(device, epoch, seq, digest));
        if (!segment || (await sha256(segment.bytes)) !== digest)
          throw Error("Journal integrity failure");
        const journal = parseJournal(segment.bytes);
        batches.push(journal.ops);
        digest = journal.previous;
      }
      if (digest !== (cursor?.checkpoint_json ? JSON.parse(cursor.checkpoint_json) : null))
        throw Error("Journal fork");
      for (const batch of batches.reverse()) changes.push(...batch);
      cursors.push({
        channel: "byos",
        stream_ref,
        epoch,
        seq: head.seq,
        checkpoint_json: JSON.stringify(head.digest),
      });
    }
    // Fetch the entire committed chain before moving any cursor. Parent rows precede children.
    changes.sort(
      (a, b) =>
        tables.indexOf(a.table) - tables.indexOf(b.table) ||
        (a.table === "marks" && a.op === "put" && b.op === "put"
          ? revision(a.row) - revision(b.row)
          : 0),
    );
    await this.transaction(async (c) => {
      for (const o of changes) await this.merge(c, o);
      for (const cursor of cursors) await c.put("sync_cursors", cursor);
    });
  }
  async snapshot(id: string) {
    await this.immutable(
      "vault/snapshots/" + component(id) + ".json",
      await exportBackup(this.store, "json"),
    );
  }
  async restore(id: string) {
    const file = await this.cloud.read("vault/snapshots/" + component(id) + ".json");
    if (!file) throw Error("Missing snapshot");
    await this.pull();
    return importBackup(this.store, "json", file.bytes);
  }
  private async book(id: string) {
    const [book] = await this.store.list("local_books", { id });
    if (!book) throw Error("Unknown personal book");
    validateRow("local_books", book);
    return book;
  }
  async uploadBook(id: string, data: Bytes) {
    const book = await this.book(id);
    if (data.length > 512 * 1024 * 1024) throw Error("Book too large");
    const hash = await sha256(data);
    const path = objectPath(hash),
      size = positive(data.length);
    try {
      const session = await this.cloud.begin(path, size);
      let offset = 0,
        failures = 0;
      while (offset < size) {
        const end = Math.min(size, offset + CHUNK);
        let next: number;
        try {
          next = await session.send(offset, data.subarray(offset, end));
        } catch (e) {
          if (e instanceof CloudConflict || failures >= 32) throw e;
          next = await session.status();
        }
        if (!Number.isSafeInteger(next) || next < offset || next > end)
          throw Error("Invalid upload offset");
        if (next === offset && ++failures > 32) throw Error("Upload stalled");
        offset = next;
      }
    } catch (e) {
      if (!(e instanceof CloudConflict)) throw e;
      await this.readObject(path, hash, size);
    }
    // Publish the reference only once the complete object exists.
    await this.transaction(async (c) => {
      const current = await findRow(c, "local_books", { id });
      if (
        !current ||
        !("stable_identity" in current) ||
        current.stable_identity !== book.stable_identity ||
        current.content_revision !== book.content_revision
      )
        throw Error("Book changed during transfer");
      await this.put(c, "preferences", {
        target_kind: "book",
        target_id: id,
        key: "byos_source",
        value_json: JSON.stringify({ hash, size, vaultId: this.vault }),
      });
    });
    return hash;
  }
  private async readObject(path: string, hash: string, size: number) {
    if (positive(size) > 512 * 1024 * 1024) throw Error("Book too large");
    const bytes = new Uint8Array(size);
    for (let offset = 0; offset < size;) {
      const end = Math.min(offset + CHUNK, size);
      let part;
      for (let retry = 0; !part; retry++) {
        try {
          part = await this.cloud.read(path, offset, end);
        } catch (e) {
          if (retry >= 20) throw e;
          continue;
        }
        if (!part || part.bytes.length !== end - offset) throw Error("Invalid download range");
      }
      bytes.set(part.bytes, offset);
      offset = end;
    }
    if ((await sha256(bytes)) !== hash) throw Error("Object integrity failure");
    return bytes;
  }
  async downloadBook(id: string, hash?: string, size?: number) {
    if ((await this.book(id)).local_file_released) return null;
    if (hash === undefined || size === undefined) {
      const [source] = await this.store.list("preferences", {
        target_kind: "book",
        target_id: id,
        key: "byos_source",
      });
      if (!source) return null;
      validateRow("preferences", source);
      const metadata: { hash: string; size: number } = JSON.parse(source.value_json);
      hash = metadata.hash;
      size = metadata.size;
    }
    const data = await this.readObject(objectPath(hash), hash, size);
    return (await this.book(id)).local_file_released ? null : data;
  }
}
