import { randomUUID } from "node:crypto";
import type { LibsqlClient } from "../db";
import { readingInteractionSql } from "../reading/permissions";
import { syncReadingProgress } from "../reading/enroll";
import { z, syncReadingProgressInputSchema } from "@powlshaw/contracts";

const operationId = z.string().trim().min(1).max(128);
export const timeInput = z.object({
  bookSlug: z.string().min(1).max(256),
  operationId,
  spans: z
    .array(
      z.object({ startSec: z.number().int().nonnegative(), endSec: z.number().int().positive() }),
    )
    .min(1)
    .max(24),
});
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
    readingIntervals: input.spans.map(({ startSec, endSec }) => ({
      startEpochSec: startSec,
      endEpochSec: endSec,
    })),
  });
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
 c.seq,c.entity_kind,c.entity_ref,c.root_ref,c.op FROM scope
 LEFT JOIN mobile_streams s ON s.kind=? AND s.scope_ref=scope.ref
 LEFT JOIN mobile_changes c ON c.stream_id=s.id AND c.seq>? AND c.seq<=MIN(s.head_seq,?+100)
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
          entityRef: row["entity_ref"],
          rootRef: row["root_ref"],
          op: row["op"],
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
