import { z, type EventRow } from "@powlshaw/contracts";
import { hashSessionToken } from "../auth/session";
import { getDatabase, type LibsqlClient } from "../db";
import {
  loadEventRowBySlug,
  loadEditionEventIds,
  currentNamedRound,
  isEditionCompanionEvent,
  isFriendshipEvent,
} from "../events/queries";
import { PERSONAL_COLLECTION_TAG } from "../salon/collections";
import { parseSalonReferenceIds } from "../salon/references";
import { isPublicWorkSlug } from "../works/ids";

export function mobileJson(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { "Cache-Control": "private, no-store" } });
}
export function failure(status: number, error: string) {
  return mobileJson({ error }, status);
}

// The device lookup and subsequent reads share one snapshot. Existing query
// helpers accept Client but only use execute; never open a nested transaction.
export async function deviceRequest(
  request: Request,
  mode: "read" | "write",
  handle: (tx: LibsqlClient, userId: string, input: unknown) => Promise<Response>,
) {
  const token = /^Bearer ([^\s,]+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!token || request.headers.has("cookie")) return failure(401, "device_required");
  const input: unknown = await request.json().catch(() => null);
  const { client } = await getDatabase();
  const transaction = await client.transaction(mode);
  try {
    const { rows } = await transaction.execute({
      sql: `SELECT u.id FROM sessions s JOIN users u ON u.id=s.user_id
 WHERE s.token_hash=? AND s.session_kind='device' AND s.expires_at>?
 AND u.status='active' AND u.is_active=1`,
      args: [hashSessionToken(token, "device"), new Date().toISOString()],
    });
    const id = rows[0]?.["id"];
    const response =
      typeof id === "string"
        ? await handle(transaction as unknown as LibsqlClient, id, input)
        : failure(401, "device_required");
    await transaction.commit();
    return response;
  } catch (error) {
    await transaction.rollback().catch(() => undefined);
    throw error;
  } finally {
    transaction.close();
  }
}

const slug = z.string().min(1).max(160);
const sourceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("event"), slug }),
  z.object({ kind: z.literal("collection"), postId: slug }),
]);
type Source = z.infer<typeof sourceSchema>;
const cursorSchema = z.object({
  round: z.number().int().nonnegative(),
  after: z.string().max(160),
  chapter: z.object({ workSlug: slug, order: z.number().int(), slug, id: slug }).optional(),
});
type Cursor = z.infer<typeof cursorSchema>;
const itemSchema = z.object({
  workSlug: slug.refine(isPublicWorkSlug),
  roundEventSlug: slug.nullish(),
  trackSlug: slug.nullish(),
  chapterSlug: slug.nullish(),
  version: z.number().int().positive(),
  workVersion: z.number().int().positive().optional(),
  workVisibility: z.enum(["published", "members_only"]).optional(),
  visibility: z.enum(["published", "members_only"]).optional(),
  offset: z.number().int().min(0).max(2147483646).default(0),
});
type Item = z.infer<typeof itemSchema>;
const reconcileSchema = z.object({
  source: sourceSchema,
  items: z.array(itemSchema).min(1).max(8),
});
const packSchema = z.discriminatedUnion("phase", [
  z.object({ phase: z.literal("manifest"), source: sourceSchema, cursor: cursorSchema.nullish() }),
  reconcileSchema.extend({ phase: z.literal("content") }),
]);

async function loadSource(tx: LibsqlClient, source: Source) {
  if (source.kind === "event") {
    const event = await loadEventRowBySlug(tx, source.slug);
    return event ? { kind: "event" as const, event, title: event.title } : null;
  }
  const { rows } = await tx.execute({
    sql: `SELECT title, referenced_work_ids_json FROM salon_posts WHERE id=? AND prefix_tag=? AND channel='threads'
 AND deleted_at IS NULL AND is_collapsed=0 AND visibility IN ('public','members_only')`,
    args: [source.postId, PERSONAL_COLLECTION_TAG],
  });
  const post = rows[0];
  return post
    ? {
        kind: "collection" as const,
        title: post["title"],
        ids: parseSalonReferenceIds(String(post["referenced_work_ids_json"]), true),
      }
    : null;
}
type Volume = NonNullable<Awaited<ReturnType<typeof loadSource>>>;
type DbRow = Awaited<ReturnType<LibsqlClient["execute"]>>["rows"][number];

async function roundIds(tx: LibsqlClient, event: EventRow) {
  return (await currentNamedRound(tx, event)) ? [event.id] : loadEditionEventIds(tx, event);
}

// Keyset over the active submission index in round order. A collection's
// curated array already provides random access, including entries beyond #30.
async function manifest(tx: LibsqlClient, volume: Volume, cursor: Cursor) {
  const event = volume.kind === "event" ? volume.event : null;
  const rounds = event ? await roundIds(tx, event) : null;
  const fields = "w.id,w.slug,w.title,w.structure_mode,w.visibility,w.version";
  const works: Record<string, unknown>[] = [];
  let nextCursor: Cursor | null = null;
  const page = () => mobileJson({ title: volume.title, works, nextCursor });
  const relations: { row: DbRow; round: number }[] = [];
  if (rounds) {
    for (let n = cursor.round; n < rounds.length; n++) {
      const { rows } = await tx.execute({
        sql: `SELECT ${fields}, e.slug AS round_slug,t.slug AS track_slug
 FROM event_submissions s INDEXED BY uniq_active_submission
 JOIN events e ON e.id=s.event_id AND e.taken_down_at IS NULL
 JOIN event_tracks t ON t.id=s.track_id AND t.event_id=e.id
 JOIN works w ON w.id=s.work_id
 WHERE s.event_id=? AND s.work_id>? AND s.advancement_status<>'withdrawn'
 AND w.visibility IN ('published','members_only')
 ORDER BY s.work_id LIMIT ?`,
        args: [rounds[n]!, n === cursor.round ? cursor.after : "", 16 - relations.length],
      });
      for (const row of rows) relations.push({ row, round: n });
      if (relations.length === 16) break;
    }
  } else if (volume.kind === "collection") {
    const ids = volume.ids.slice(cursor.round, cursor.round + 16);
    const { rows } = await tx.execute({
      sql: `SELECT ${fields},j.key AS position FROM json_each(?) j CROSS JOIN works w ON w.id=j.value
 WHERE w.visibility IN ('published','members_only') ORDER BY j.key`,
      args: [JSON.stringify(ids)],
    });
    for (const row of rows) relations.push({ row, round: cursor.round + Number(row["position"]) });
    if (cursor.round + 16 < volume.ids.length) nextCursor = { round: cursor.round + 16, after: "" };
  }

  let remaining = 32;
  let previous = cursor;
  for (const { row, round } of relations) {
    const id = String(row["id"]);
    const start = previous.round === round ? previous : { round, after: "" };
    const chapter = start.chapter?.workSlug === row["slug"] ? start.chapter : undefined;
    const { rows } = await tx.execute({
      sql: `SELECT id,slug,title,sort_order,version,visibility FROM work_chapters
 WHERE work_id=? AND visibility IN ('published','members_only')
 ${chapter ? "AND (sort_order,slug,id)>(?,?,?)" : ""}
 ORDER BY sort_order,slug,id LIMIT ?`,
      args: [id, ...(chapter ? [chapter.order, chapter.slug, chapter.id] : []), remaining],
    });
    works.push({
      roundEventSlug: row["round_slug"] ?? null,
      trackSlug: row["track_slug"] ?? null,
      workSlug: row["slug"],
      title: row["title"],
      structureMode: row["structure_mode"],
      version: row["version"],
      visibility: row["visibility"],
      chapters: rows.map((c) => ({
        chapterSlug: c["slug"],
        title: c["title"],
        version: c["version"],
        visibility: c["visibility"],
      })),
    });
    remaining -= rows.length;
    if (!remaining) {
      const last = rows.at(-1)!;
      nextCursor = {
        ...start,
        chapter: {
          workSlug: String(row["slug"]),
          order: Number(last["sort_order"]),
          slug: String(last["slug"]),
          id: String(last["id"]),
        },
      };
      return page();
    }
    previous = rounds ? { round, after: id } : { round: round + 1, after: "" };
  }
  if (rounds && relations.length === 16) nextCursor = previous;
  return page();
}

// D91 closes a series only when every live round is archived. Bound the
// parent-index range *before* filtering status/takedowns. At most 50 probes
// (100 index + table rows), leaving 200 for auth, source and eight items.
async function closedSeries(tx: LibsqlClient, event: EventRow) {
  const root = event.parent_event_id ?? event.id;
  const { rows } = await tx.execute({
    sql: `SELECT status,category,taken_down_at FROM events WHERE id=?
 UNION ALL SELECT status,category,taken_down_at FROM events INDEXED BY idx_events_parent
 WHERE parent_event_id=? LIMIT 50`,
    args: [root, root],
  });
  if (rows.length === 50) return null;
  return rows.every(
    (row) =>
      row["taken_down_at"] !== null ||
      row["category"] !== "special_event" ||
      row["status"] === "archived",
  );
}

// Each json_each row drives five unique point lookups. Do not enumerate a
// whole edition (or the chapters of a large work) on the content path.
async function reconcile(
  tx: LibsqlClient,
  volume: Volume | null,
  items: Item[],
  validate: boolean,
) {
  const event = volume?.kind === "event" ? volume.event : null;
  const crossRound = event && items.some((item) => item.roundEventSlug !== event.slug);
  const allowedRounds = crossRound && validate ? new Set(await roundIds(tx, event)) : null;
  const seriesClosed =
    crossRound && !validate && event.category === "special_event"
      ? await closedSeries(tx, event)
      : false;
  if (seriesClosed === null) return null;
  const { rows } = await tx.execute({
    sql: `SELECT j.key,w.id AS work_id,w.visibility AS work_visibility,w.version AS work_version,
 c.version AS chapter_version,c.visibility AS chapter_visibility,s.work_id AS submitted,
 e.id AS event_id,e.parent_event_id,e.category,e.edition_number,e.status,e.slug
 FROM json_each(?) j
 LEFT JOIN works w INDEXED BY works_slug_unique ON w.slug=json_extract(j.value,'$.workSlug')
 LEFT JOIN work_chapters c INDEXED BY uniq_work_chapter_slug ON c.work_id=w.id AND c.slug=json_extract(j.value,'$.chapterSlug')
 LEFT JOIN events e INDEXED BY events_slug_unique ON e.slug=json_extract(j.value,'$.roundEventSlug') AND e.taken_down_at IS NULL
 LEFT JOIN event_tracks t INDEXED BY uniq_event_track_slug ON t.event_id=e.id AND t.slug=json_extract(j.value,'$.trackSlug')
 LEFT JOIN event_submissions s INDEXED BY uniq_submission_track ON s.event_id=e.id AND s.work_id=w.id AND s.track_id=t.id AND s.advancement_status<>'withdrawn'
 ORDER BY j.key`,
    args: [JSON.stringify(items)],
  });
  const curated = volume?.kind === "collection" ? new Set(volume.ids) : null;
  return rows.map((row, index) => {
    const item = items[index]!;
    const rootRef = "work:" + item.workSlug;
    const workVisibility = row["work_visibility"];
    if (workVisibility !== "published" && workVisibility !== "members_only")
      return { index, action: "purge_work_ref", rootRef };
    const visibility = item.chapterSlug ? row["chapter_visibility"] : workVisibility;
    if (visibility !== "published" && visibility !== "members_only")
      return { index, action: "purge_work_ref", rootRef: rootRef + "#ch:" + item.chapterSlug };
    if (!volume) return { index, action: "remove_source" };
    let member = curated?.has(String(row["work_id"]));
    if (volume.kind === "event") {
      const source = volume.event;
      const round = {
        slug: String(row["slug"]),
        category: String(row["category"]),
        status: String(row["status"]),
        edition_number: row["edition_number"] === null ? null : Number(row["edition_number"]),
      };
      const sameEdition =
        isEditionCompanionEvent(source) &&
        isEditionCompanionEvent(round) &&
        source.edition_number === round.edition_number;
      const sameSeries =
        seriesClosed &&
        round.category === "special_event" &&
        source.status === "archived" &&
        round.status === "archived" &&
        (source.parent_event_id ?? source.id) === (row["parent_event_id"] ?? row["event_id"]);
      member =
        !!row["submitted"] &&
        (allowedRounds
          ? allowedRounds.has(String(row["event_id"]))
          : row["event_id"] === source.id ||
            (!isFriendshipEvent(source) && (sameSeries || sameEdition)));
    }
    if (!member) return { index, action: "remove_relation" };
    const version = Number(item.chapterSlug ? row["chapter_version"] : row["work_version"]);
    const changed =
      version !== item.version ||
      (item.visibility !== undefined && visibility !== item.visibility) ||
      (item.workVersion !== undefined && item.workVersion !== Number(row["work_version"])) ||
      (item.workVisibility !== undefined && item.workVisibility !== workVisibility);
    return {
      index,
      action: changed ? "update" : "keep",
      version,
      visibility,
      workVisibility,
      workVersion: Number(row["work_version"]),
    };
  });
}

const MAX_BYTES = 2 * 1024 * 1024;
async function content(tx: LibsqlClient, items: Item[]) {
  // SQLite substr and length count Unicode scalar values. Even a control
  // character needs at most six bytes in JSON. Reserve space for metadata.
  const size = Math.floor((MAX_BYTES - 32768) / (6 * items.length));
  const { rows } = await tx.execute({
    sql: `SELECT j.key,substr(CASE WHEN c.id IS NULL THEN w.content_html ELSE c.content_html END,
 json_extract(j.value,'$.offset')+1,?) AS html,
 length(CASE WHEN c.id IS NULL THEN w.content_html ELSE c.content_html END) AS total
 FROM json_each(?) j CROSS JOIN works w INDEXED BY works_slug_unique ON w.slug=json_extract(j.value,'$.workSlug')
 LEFT JOIN work_chapters c INDEXED BY uniq_work_chapter_slug ON c.work_id=w.id AND c.slug=json_extract(j.value,'$.chapterSlug')
 ORDER BY j.key`,
    args: [size, JSON.stringify(items)],
  });
  if (
    rows.length !== items.length ||
    rows.some((row, i) => items[i]!.offset > Number(row["total"]))
  )
    return failure(400, "invalid_offset");
  const result = rows.map((row, index) => {
    const item = items[index]!;
    const end = item.offset + size;
    return {
      index,
      workSlug: item.workSlug,
      chapterSlug: item.chapterSlug ?? null,
      version: item.version,
      contentHtml: row["html"],
      nextOffset: end < Number(row["total"]) ? end : null,
    };
  });
  const body = JSON.stringify({ items: result });
  if (Buffer.byteLength(body) > MAX_BYTES) return failure(413, "content_too_large");
  return new Response(body, {
    headers: { "Content-Type": "application/json", "Cache-Control": "private, no-store" },
  });
}

export function anthologyRequest(request: Request, operation: "pack" | "validate") {
  return deviceRequest(request, "read", async (tx, _, input) => {
    const parsed =
      operation === "pack" ? packSchema.safeParse(input) : reconcileSchema.safeParse(input);
    if (!parsed.success) return failure(400, "invalid_input");
    const data = parsed.data;
    const volume = await loadSource(tx, data.source);
    if ("phase" in data && data.phase === "manifest") {
      return volume
        ? manifest(tx, volume, data.cursor ?? { round: 0, after: "" })
        : failure(404, "source_unavailable");
    }
    const instructions = await reconcile(tx, volume, data.items, operation === "validate");
    if (!instructions) return failure(409, "request_by_round");
    if (operation === "validate") return mobileJson({ sourceAvailable: !!volume, instructions });
    if (instructions.some((i) => i.action !== "keep")) return mobileJson({ instructions }, 409);
    return content(tx, data.items);
  });
}
