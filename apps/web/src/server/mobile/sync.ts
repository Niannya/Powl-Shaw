import { randomUUID } from "node:crypto";
import type { LibsqlClient } from "../db";
import { withWriteTransaction } from "../auth/identity";
import { readingInteractionSql } from "../reading/permissions";
import { syncReadingProgress } from "../reading/enroll";
import { z, syncReadingProgressInputSchema } from "@powlshaw/contracts";

const operationId = z.string().trim().min(1).max(128);
const spansInput = z.object({
  bookSlug: z.string().min(1).max(256),
  operationId,
  spans: z
    .array(
      z.object({ startSec: z.number().int().nonnegative(), endSec: z.number().int().positive() }),
    )
    .min(1)
    .max(24),
});
// A foreground time flush has no position. Accept both the device spans and
// the reading-room wire format without requiring a fabricated resume point.
const intervalInput = z.object({
  bookSlug: spansInput.shape.bookSlug,
  operationId,
  timeOnly: z.literal(true),
  readingIntervals: z
    .array(
      z.object({
        startEpochSec: z.number().int().nonnegative(),
        endEpochSec: z.number().int().positive(),
      }),
    )
    .min(1)
    .max(24),
});
export const timeInput = z.union([spansInput, intervalInput]);
export const progressInput = syncReadingProgressInputSchema.extend({ operationId });
export const streamInput = z
  .object({
    bookSlug: z.string().min(1).max(256).optional(),
    epoch: z.number().int().positive().optional(),
    cursor: z.number().int().nonnegative().default(0),
  })
  .strict();

export function syncTime(client: LibsqlClient, userId: string, input: z.infer<typeof timeInput>) {
  return syncReadingProgress(client, userId, {
    bookSlug: input.bookSlug,
    operationId: input.operationId,
    timeOnly: true,
    lastChapterIndex: 1,
    lastScrollParagraph: 0,
    completedChapterIndices: [],
    readingIntervals:
      "readingIntervals" in input
        ? input.readingIntervals
        : input.spans.map(({ startSec, endSec }) => ({
            startEpochSec: startSec,
            endEpochSec: endSec,
          })),
  });
}

// Only invoked after the daily backup gate. Each DELETE commits independently
// so a large backlog never holds the stream compaction transaction open.
export async function pruneExpiredMobileReceipts(
  client: LibsqlClient,
  now: Date,
  budget: { maxBatches: number; maxMs: number },
) {
  const cutoff = new Date(now.getTime() - 30 * 86400000).toISOString();
  const deadline = Date.now() + Math.min(10_000, budget.maxMs);
  const limit = Math.min(32, Math.trunc(budget.maxBatches));
  let deleted = 0;
  let batches = 0;
  while (batches < limit && Date.now() < deadline) {
    const receipts = await client.execute({
      sql: `DELETE FROM mobile_mutation_receipts WHERE (user_id,operation_id) IN (
        SELECT user_id,operation_id FROM mobile_mutation_receipts INDEXED BY idx_mobile_receipts_created
        WHERE created_at < ? ORDER BY created_at LIMIT 500
      )`,
      args: [cutoff],
    });
    batches++;
    deleted += receipts.rowsAffected;
    if (receipts.rowsAffected < 500) break;
  }
  // An index probe, never COUNT(*) across an unbounded backlog.
  const oldest = (
    await client.execute({
      sql: `SELECT created_at FROM mobile_mutation_receipts INDEXED BY idx_mobile_receipts_created
          WHERE created_at < ? ORDER BY created_at LIMIT 1`,
      args: [cutoff],
    })
  ).rows[0]?.["created_at"];
  const timestamp = Date.parse(String(oldest));
  return {
    deleted,
    batches,
    hasBacklog: oldest != null,
    oldestAgeSeconds: Number.isFinite(timestamp)
      ? Math.floor((now.getTime() - timestamp) / 1000)
      : null,
  };
}

export async function pruneMobileChanges(client: LibsqlClient, now: Date) {
  return withWriteTransaction(client, async (tx) => {
    // Keyset pagination bounds the work even if all streams are idle. Seek
    // by the composite primary key, including rows below an earlier reset.
    const streams = await tx.execute(`SELECT id, head_seq FROM mobile_streams
      WHERE id > COALESCE((SELECT json_extract(value_json,'$') FROM site_settings
        WHERE key='cleanup.mobile_stream_cursor'), '')
      ORDER BY id LIMIT 64`);
    const candidates = streams.rows
      .filter((row) => Number(row["head_seq"]) > 2000)
      .map((row) => [String(row["id"]), Number(row["head_seq"]) - 2000]);
    let removed = 0;
    let cursor = streams.rows.length === 64 ? String(streams.rows.at(-1)!["id"]) : "";
    if (candidates.length) {
      // Merge up to 64 ordered primary-key ranges. The global limit can cut
      // only a prefix of a stream, even after a reset or a gap in its history.
      const range = "SELECT stream_id, seq FROM mobile_changes WHERE stream_id=? AND seq<=?";
      const expired = await tx.execute({
        sql: `${candidates.map(() => range).join(" UNION ALL ")}
              ORDER BY stream_id ASC, seq ASC LIMIT 500`,
        args: candidates.flat(),
      });
      const floors = new Map<string, number>();
      for (const row of expired.rows) {
        const id = String(row["stream_id"]);
        floors.set(id, Math.max(floors.get(id) ?? 0, Number(row["seq"])));
      }
      if (expired.rows.length === 500) {
        const last = String(expired.rows.at(-1)!["stream_id"]);
        if (last !== streams.rows.at(-1)?.["id"]) cursor = last;
      }
      if (floors.size) {
        const keys = expired.rows.map((row) => [row["stream_id"], row["seq"]]);
        const changes = await tx.execute({
          sql: `DELETE FROM mobile_changes WHERE (stream_id,seq) IN
            (SELECT json_extract(value,'$[0]'), json_extract(value,'$[1]') FROM json_each(?))`,
          args: [JSON.stringify(keys)],
        });
        removed = changes.rowsAffected;
        await tx.execute({
          sql: `UPDATE mobile_streams SET floor_seq=MAX(floor_seq, json_extract(j.value,'$[1]'))
            FROM json_each(?) j WHERE mobile_streams.id=json_extract(j.value,'$[0]')`,
          args: [JSON.stringify([...floors])],
        });
      }
    }
    await tx.execute({
      sql: `INSERT INTO site_settings(key,value_json,updated_at) VALUES('cleanup.mobile_stream_cursor',?,?)
        ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at`,
      args: [JSON.stringify(cursor), now.toISOString()],
    });
    return removed;
  });
}

// Keep the one-pass contract for callers that only have room for one batch.
export async function pruneMobileHistory(client: LibsqlClient, now: Date) {
  const receipts = await pruneExpiredMobileReceipts(client, now, { maxBatches: 1, maxMs: 5000 });
  return {
    mobile_mutation_receipts: receipts.deleted,
    mobile_changes: await pruneMobileChanges(client, now),
  };
}

const scopeSql = `SELECT b.id AS ref,b.content_revision FROM reading_books b
 JOIN users viewer ON viewer.id=?
 JOIN reading_enrollments enr ON enr.book_id=b.id AND enr.user_id=viewer.id
 WHERE b.slug=? AND ${readingInteractionSql()}`;

// Return invalidation references only. Clients refresh content through the
// corresponding access-controlled reads. No client-supplied user/stream id.
export async function readingChanges(
  client: LibsqlClient,
  userId: string,
  input: z.infer<typeof streamInput>,
) {
  const kind = input.bookSlug ? "book" : "user";
  const scope = input.bookSlug ? scopeSql : "SELECT ? AS ref,NULL AS content_revision";
  const args = input.bookSlug ? [userId, input.bookSlug] : [userId];
  const read = () =>
    client.execute({
      sql: `WITH scope AS (${scope})
 SELECT scope.content_revision,s.id,s.epoch,s.head_seq,s.floor_seq,
 ch.chapter_index,c.seq,c.entity_kind,c.entity_ref,c.root_ref,c.op FROM scope
 LEFT JOIN mobile_streams s ON s.kind=? AND s.scope_ref=scope.ref
 LEFT JOIN mobile_changes c ON c.stream_id=s.id AND c.seq>? AND c.seq<=MIN(s.head_seq,?+100)
 LEFT JOIN reading_chapters ch ON s.kind='book' AND c.entity_kind='chapter' AND ch.id=c.entity_ref AND ch.book_id=scope.ref
 ORDER BY c.seq LIMIT 100`,
      args: [...args, kind, input.cursor, input.cursor],
    });
  let result = await read();
  if (result.rows[0] && result.rows[0]["id"] === null) {
    // The initial subscription races safely with other devices.
    await client.execute({
      sql: `INSERT OR IGNORE INTO mobile_streams(id,kind,scope_ref)
 SELECT ?,?,ref FROM (${scope})`,
      args: [randomUUID(), kind, ...args],
    });
    result = await read();
  }
  const head = result.rows[0];
  if (!head?.["id"]) return null;
  const epoch = Number(head["epoch"]),
    headSeq = Number(head["head_seq"]);
  // A missing sequence means history was truncated. Never stall on the same cursor.
  const pageSize = Math.min(100, Math.max(0, headSeq - input.cursor));
  const reset =
    (pageSize > 0 &&
      (result.rows.length !== pageSize || Number(result.rows[0]?.["seq"]) !== input.cursor + 1)) ||
    input.epoch !== epoch ||
    input.cursor < Number(head["floor_seq"]) ||
    input.cursor > headSeq ||
    result.rows.some((row) => row["op"] === "reset");
  const changes = reset
    ? []
    : result.rows
        .filter((row) => row["seq"] !== null)
        .map((row) => ({
          seq: Number(row["seq"]),
          entityKind: row["entity_kind"],
          // Existing clients compare this reference to manifest.ref.
          entityRef:
            row["chapter_index"] == null ? row["entity_ref"] : String(row["chapter_index"]),
          rootRef: row["root_ref"],
          op: row["op"],
          ...(row["entity_kind"] === "chapter"
            ? {
                chapterId: String(row["entity_ref"]),
                chapterIndex: row["chapter_index"] == null ? null : Number(row["chapter_index"]),
                contentRevision: Number(row["content_revision"]),
              }
            : {}),
        }));
  const cursor = reset ? headSeq : (changes.at(-1)?.seq ?? input.cursor);
  return {
    epoch,
    headSeq,
    cursor,
    reset,
    contentRevision: head["content_revision"],
    changes,
    hasMore: cursor < headSeq,
  };
}
