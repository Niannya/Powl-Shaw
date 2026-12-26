import { createHash, randomUUID } from "node:crypto";
import { unstable_rethrow } from "next/navigation";
import { connection } from "next/server";
import sanitizeHtml from "sanitize-html";
import {
  MOBILE_V3_ENDPOINTS,
  compositeCursorSchema,
  cacheTag,
  hasVisibleText,
  type MobileV3EndpointId,
  type MobileV3Request,
  type MobileErrorCodeV3,
  type CursorPageRequest,
  type CircleShareV3,
} from "@powlshaw/contracts";
import { sanitizeWorkHtml } from "../../lib/server/workskin-sandbox";
import { notificationAccess } from "../askbox/policy";
import { withWriteTransaction } from "../auth/identity";
import { enforceActionRateLimit } from "../auth/rate-limit";
import { getSessionActor } from "../auth/session";
import { schedulePendingTagDrain } from "../cache/drain";
import { mergePendingTagsInTransaction } from "../cache/pending-tags";
import { getDatabase, type LibsqlClient } from "../db";
import { loadInboxSummary, markInboxRead } from "../notifications/inbox";
import { loadPublicAccountBadges } from "../auth/public-badges";
import { normalizeAnthologySlugs } from "../queries/anthology";
import { loadAllPublicBulletins } from "../queries/home";
import { loadSalonThreadDetailView } from "../queries/salon";
import { WITHDRAWN_BUBBLE_PLACEHOLDER } from "../reading/bubbles";
import {
  READING_GATE_SQL,
  readingInteractionSql,
  readingNotificationSql,
} from "../reading/permissions";
import { PERSONAL_COLLECTION_TAG } from "../salon/collections";
import { createSalonReply } from "../salon/write";
import { plainText } from "../works/adjacent";
import { isPublicWorkSlug } from "../works/ids";
import { loadWorkReadingView } from "../works/reading";
import { mobileJson } from "./anthology";
import { validateCircle } from "./circle";
import { postSalonNote } from "./salon-notes";
import { withDevice } from "./session";

type DB = LibsqlClient;
type Row = Awaited<ReturnType<DB["execute"]>>["rows"][number];
type Args = (string | number | null)[];
type Device = { db: DB; user: string; token: string };
type Viewer = { db: DB; user: string | null; token: string | null };

class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: MobileErrorCodeV3,
    readonly currentRevision?: number,
    readonly retryAfterSec?: number,
  ) {
    super(code);
  }
}
function fail(
  status: number,
  code: MobileErrorCodeV3,
  revision?: number,
  retryAfterSec?: number,
): never {
  throw new ApiError(status, code, revision, retryAfterSec);
}
function missing(): never {
  return fail(404, "not_found");
}
function failure(error: ApiError) {
  return mobileJson(
    {
      version: "v3",
      ok: false,
      error: {
        code: error.code,
        message: error.code,
        retryable: error.status === 429 || error.status >= 500,
        ...(error.retryAfterSec === undefined ? {} : { retryAfterSec: error.retryAfterSec }),
        ...(error.currentRevision === undefined
          ? {}
          : { details: { currentRevision: error.currentRevision } }),
      },
    },
    error.status,
  );
}

function queryInput(request: Request) {
  const params = new URL(request.url).searchParams;
  const raw: Record<string, unknown> = Object.fromEntries(params);
  if (params.has("limit")) raw.limit = Number(params.get("limit"));
  if (params.has("cursor")) {
    let cursor: unknown;
    try {
      cursor = JSON.parse(params.get("cursor")!);
    } catch {
      fail(400, "invalid_cursor");
    }
    const parsed = compositeCursorSchema.nullable().safeParse(cursor);
    if (!parsed.success) fail(400, "invalid_cursor");
    raw.cursor = parsed.data;
  }
  return raw;
}

const MAX_JSON_BODY_BYTES = 5 * 1024 * 1024 + 16 * 1024;

async function readBoundedJson(request: Request): Promise<unknown> {
  if (Number(request.headers.get("content-length")) > MAX_JSON_BODY_BYTES) {
    void request.body?.cancel().catch(() => undefined);
    fail(413, "payload_too_large");
  }
  const reader = request.body?.getReader();
  if (!reader) fail(400, "invalid_input");
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      // Count bytes before decoding, even when Content-Length is absent or inaccurate.
      size += value.byteLength;
      if (size > MAX_JSON_BODY_BYTES) {
        void reader.cancel().catch(() => undefined);
        fail(413, "payload_too_large");
      }
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ApiError) throw error;
    fail(400, "invalid_input");
  } finally {
    reader.releaseLock();
  }
}

// The registry owns authentication policy, input parsing and the final strict DTO boundary.
function endpoint<I extends MobileV3EndpointId>(
  id: I,
  run: (ctx: Viewer, input: MobileV3Request<I>, request: Request) => Promise<unknown>,
) {
  const spec = MOBILE_V3_ENDPOINTS.find((entry) => entry.id === id)!;
  return async (request: Request) => {
    // NextRequest has a request scope. Direct callers also pass plain Web Requests.
    if ("nextUrl" in request) await connection();
    async function dispatch(ctx: Viewer) {
      const raw = spec.method === "GET" ? queryInput(request) : await readBoundedJson(request);
      const parsed = spec.input.safeParse(raw);
      if (!parsed.success) fail(400, "invalid_input");
      const data = await run(ctx, parsed.data as MobileV3Request<I>, request);
      return mobileJson(spec.output.parse({ version: "v3", ok: true, data }));
    }
    try {
      if (spec.auth === "optional" && !request.headers.has("authorization")) {
        return await dispatch({ db: (await getDatabase()).client, user: null, token: null });
      }
      const response = await withDevice(request, (db, user, token) =>
        dispatch({ db, user, token }),
      );
      return response.status === 401 ? failure(new ApiError(401, "unauthorized")) : response;
    } catch (error) {
      unstable_rethrow(error);
      const apiError = error instanceof ApiError ? error : new ApiError(500, "internal_error");
      if (apiError.status === 500) {
        // Only log registry constants. Exception text can contain request or account data.
        console.error(id, apiError.code);
      }
      return failure(apiError);
    }
  };
}
function device<I extends MobileV3EndpointId>(
  id: I,
  run: (ctx: Device, input: MobileV3Request<I>, request: Request) => Promise<unknown>,
) {
  return endpoint(id, (ctx, input, request) => {
    if (!ctx.user || !ctx.token) fail(401, "unauthorized");
    return run({ db: ctx.db, user: ctx.user, token: ctx.token }, input, request);
  });
}

type Mutation =
  | "POST circle/shares"
  | "POST circle/excerpts"
  | "POST circle/excerpts/reply"
  | "POST circle/excerpts/react"
  | "POST powlshaw/salon/reply"
  | "POST inbox/read";

function mutation<I extends Mutation>(
  id: I,
  run: (ctx: Device, input: MobileV3Request<I>) => Promise<unknown>,
) {
  return device(id, async (ctx, input) => {
    const digest = createHash("sha256")
      .update(JSON.stringify([id, input]))
      .digest("hex");
    const key = [ctx.user, (input as MobileV3Request<Mutation>).operationId];
    const committed = await withWriteTransaction(ctx.db, async (tx) => {
      const db = tx as unknown as DB;
      const existing = (
        await db.execute({
          sql: "SELECT digest,response_json FROM mobile_mutation_receipts WHERE user_id=? AND operation_id=?",
          args: key,
        })
      ).rows[0];
      if (existing) {
        if (existing.digest !== digest) fail(409, "operation_conflict");
        const saved = JSON.parse(String(existing.response_json));
        // Never replay withdrawn metadata or a stale list from the receipt store.
        if (id === "POST circle/shares") return readShare(db, ctx.user, saved.kind, saved.id);
        return saved;
      }
      const limited = await enforceActionRateLimit(db, {
        scopeKey: `mobile_circle_write:${ctx.user}`,
        actionType: "mobile_circle_write",
        limit: 60,
        windowMs: 60_000,
      });
      if (!limited.allowed) fail(429, "rate_limited", undefined, limited.retryAfterSeconds);
      const result = await run({ ...ctx, db }, input);
      MOBILE_V3_ENDPOINTS.find((e) => e.id === id)!.output.parse({
        version: "v3",
        ok: true,
        data: result,
      });
      let saved = result;
      if (id === "POST circle/shares") {
        const card = result as CircleShareV3;
        saved = { kind: card.kind, id: card.kind === "list" ? card.listId : card.shareId };
      }
      await db.execute({
        sql: "INSERT INTO mobile_mutation_receipts(user_id,operation_id,digest,response_json,created_at) VALUES(?,?,?,?,?)",
        args: [...key, digest, JSON.stringify(saved), new Date().toISOString()],
      });
      return result;
    });
    if (
      id === "POST powlshaw/salon/reply" ||
      (id === "POST circle/excerpts/react" &&
        (input as MobileV3Request<"POST circle/excerpts/react">).entityKind === "salon")
    )
      schedulePendingTagDrain();
    return committed;
  });
}

async function page(
  db: DB,
  input: CursorPageRequest,
  source: string,
  args: Args,
  uniqueSequence = false,
) {
  const limit = input.limit ?? 30;
  const cursor = input.cursor;
  let where = "";
  if (cursor) {
    if (uniqueSequence) {
      // Circle's seq is unique. Its cursor ID may have been redacted after revocation.
      if (typeof cursor.sortKey !== "number") fail(400, "invalid_cursor");
      where = "WHERE sort_key<?";
      args.push(cursor.sortKey);
    } else {
      if (typeof cursor.sortKey !== "string") fail(400, "invalid_cursor");
      where = "WHERE (sort_key,ref)<(?,?)";
      args.push(cursor.sortKey, cursor.id);
    }
  }
  const { rows } = await db.execute({
    sql: `SELECT * FROM (${source}) ${where} ORDER BY sort_key DESC,ref DESC LIMIT ?`,
    args: [...args, limit + 1],
  });
  return pageResult(rows, limit);
}

function pageResult(rows: Row[], limit: number) {
  const last = rows[limit - 1];
  return {
    rows: rows.slice(0, limit),
    nextCursor: last && rows.length > limit ? { sortKey: last.sort_key, id: last.ref } : null,
  };
}

function checkRevision(actual: number, expected: number) {
  if (actual !== expected) fail(409, "revision_conflict", actual);
}

const fields =
  "s.policy_mask,s.title,s.author,s.publisher,s.isbn,s.progress,s.reading_seconds,s.finished_at";
function metadata(row: Row) {
  const policyMask = Number(row.policy_mask);
  return {
    policyMask,
    title: policyMask & 1 ? row.title : null,
    author: policyMask & 2 ? row.author : null,
    publisher: policyMask & 4 ? row.publisher : null,
    isbn: policyMask & 8 ? row.isbn : null,
    progress: policyMask & 16 ? row.progress : null,
    readingSeconds: policyMask & 32 ? row.reading_seconds : null,
    finishedAt: policyMask & 64 ? row.finished_at : null,
  };
}
const liveItems = `circle_book_list_items i JOIN local_reading_shares s
  ON s.id=i.share_id AND s.user_id=i.user_id AND s.policy_mask>0`;
const nonempty = `EXISTS(SELECT 1 FROM ${liveItems} WHERE i.list_id=l.id AND i.user_id=l.user_id)`;
const publicList = "l.visibility IN ('public','members_only') AND l.deleted_at IS NULL";

function listCardQuery(ids: string[], owner?: string) {
  return {
    sql: `SELECT l.id,l.title AS list_title,l.description,l.visibility,l.revision,i.share_id,i.recommendation,${fields}
      FROM ${liveItems} JOIN circle_book_lists l ON i.list_id=l.id AND i.user_id=l.user_id
      WHERE l.id IN (SELECT value FROM json_each(?)) AND l.deleted_at IS NULL
       AND ${owner ? "l.user_id=?" : publicList} ORDER BY l.id,i.sort_order`,
    args: owner ? [JSON.stringify(ids), owner] : [JSON.stringify(ids)],
  };
}

async function listCards(db: DB, ids: string[], owner?: string) {
  return buildListCards(ids.length ? (await db.execute(listCardQuery(ids, owner))).rows : []);
}

function buildListCards(rows: Row[]) {
  const cards = new Map<
    string,
    {
      kind: "list";
      listId: string;
      title: string;
      description: string;
      visibility: string;
      revision: number;
      items: { shareId: string; recommendation: string; book: ReturnType<typeof metadata> }[];
    }
  >();
  for (const row of rows) {
    const listId = String(row.id);
    let card = cards.get(listId);
    if (!card) {
      card = {
        kind: "list",
        listId,
        title: String(row.list_title),
        description: String(row.description),
        visibility: String(row.visibility),
        revision: Number(row.revision),
        items: [],
      };
      cards.set(listId, card);
    }
    card.items.push({
      shareId: String(row.share_id),
      recommendation: String(row.recommendation),
      book: metadata(row),
    });
  }
  return cards;
}
function bookCard(row: Row) {
  return { kind: "book", shareId: row.id, revision: row.revision, ...metadata(row) };
}
async function readShare(db: DB, user: string, kind: string, id: string) {
  if (kind === "list") return (await listCards(db, [id], user)).get(id) ?? missing();
  const row = (
    await db.execute({
      sql: `SELECT s.id,s.revision,${fields} FROM local_reading_shares s WHERE s.id=? AND s.user_id=?`,
      args: [id, user],
    })
  ).rows[0];
  return bookCard(row ?? missing());
}

export const sharesV3 = device("GET circle/shares", async ({ db, user }, input) => {
  const { rows, nextCursor } = await page(
    db,
    input,
    `
    SELECT s.id ref,s.updated_at sort_key,'book' kind,s.id,s.revision,${fields}
    FROM local_reading_shares s WHERE s.user_id=? AND ?<>'list' AND s.policy_mask>0
    UNION ALL SELECT l.id,l.updated_at,'list',l.id,l.revision,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL
    FROM circle_book_lists l WHERE l.user_id=? AND ?<>'book' AND l.deleted_at IS NULL AND ${nonempty}`,
    [user, input.kind ?? "", user, input.kind ?? ""],
  );
  const lists = await listCards(
    db,
    rows.filter((r) => r.kind === "list").map((r) => String(r.id)),
    user,
  );
  return {
    items: rows
      .map((r) => (r.kind === "book" ? bookCard(r) : lists.get(String(r.id))))
      .filter(Boolean),
    nextCursor,
  };
});

export const saveShareV3 = mutation("POST circle/shares", async ({ db, user }, input) => {
  const now = new Date().toISOString();
  if (input.kind === "book") {
    const prev = (
      await db.execute({
        sql: `SELECT s.id,s.revision,${fields} FROM local_reading_shares s WHERE user_id=? AND book_identity=?`,
        args: [user, input.bookIdentity],
      })
    ).rows[0];
    // Retry after step one committed. Never resurrect a withdrawal or overwrite a changed policy.
    if (
      prev &&
      input.reuseMatching &&
      !input.expectedRevision &&
      input.policyMask > 0 &&
      Object.entries(metadata(prev)).every(
        ([key, value]) => value === (input[key as keyof typeof input] ?? null),
      )
    )
      return bookCard(prev);
    checkRevision(Number(prev?.revision ?? 0), input.expectedRevision);
    const id = String(prev?.id ?? randomUUID());
    const values = [
      input.policyMask,
      input.title ?? null,
      input.author ?? null,
      input.publisher ?? null,
      input.isbn ?? null,
      input.progress ?? null,
      input.readingSeconds ?? null,
      input.finishedAt ?? null,
      now,
    ];
    if (prev) {
      await db.execute({
        sql: `UPDATE local_reading_shares SET policy_mask=?,title=?,author=?,publisher=?,isbn=?,progress=?,reading_seconds=?,finished_at=?,updated_at=?,revision=revision+1
        WHERE id=? AND user_id=? AND revision=?`,
        args: [...values, id, user, input.expectedRevision],
      });
      // Legacy feeds check excerpt visibility only. Re-sharing a book must not republish old excerpts.
      if (!input.policyMask)
        await db.execute({
          sql: `UPDATE local_reading_excerpts SET visibility='private_self',updated_at=?
        WHERE share_id=? AND user_id=? AND visibility<>'private_self'`,
          args: [now, id, user],
        });
    } else {
      await db.execute({
        sql: `INSERT INTO local_reading_shares(id,user_id,book_identity,policy_mask,title,author,publisher,isbn,progress,reading_seconds,finished_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
        args: [id, user, input.bookIdentity, ...values],
      });
    }
    return readShare(db, user, input.kind, id);
  }
  const id = input.listId ?? randomUUID();
  const prev = input.listId
    ? (
        await db.execute({
          sql: "SELECT revision,visibility FROM circle_book_lists WHERE id=? AND user_id=? AND deleted_at IS NULL",
          args: [id, user],
        })
      ).rows[0]
    : null;
  if (input.listId && !prev) missing();
  checkRevision(Number(prev?.revision ?? 0), input.expectedRevision);
  const items = JSON.stringify(input.items);
  const { rows } = await db.execute({
    sql: `SELECT COUNT(*) n FROM json_each(?) j JOIN local_reading_shares s
    ON s.id=json_extract(j.value,'$.shareId') AND s.user_id=? AND s.policy_mask>0`,
    args: [items, user],
  });
  if (rows[0]?.n !== input.items.length) fail(403, "forbidden");
  const values = [input.title, input.description, input.visibility, now];
  if (prev) {
    await db.execute({
      sql: `UPDATE circle_book_lists SET title=?,description=?,visibility=?,updated_at=?,revision=revision+1
      WHERE id=? AND user_id=? AND revision=?`,
      args: [...values, id, user, input.expectedRevision],
    });
    await db.execute({
      sql: "DELETE FROM circle_book_list_items WHERE list_id=? AND user_id=?",
      args: [id, user],
    });
  } else {
    await db.execute({
      sql: "INSERT INTO circle_book_lists(title,description,visibility,updated_at,id,user_id,created_at) VALUES(?,?,?,?,?,?,?)",
      args: [...values, id, user, now],
    });
  }
  await db.execute({
    sql: `INSERT INTO circle_book_list_items(list_id,share_id,user_id,sort_order,recommendation,added_at)
    SELECT ?,json_extract(value,'$.shareId'),?,CAST(key AS INTEGER),json_extract(value,'$.recommendation'),? FROM json_each(?)`,
    args: [id, user, now, items],
  });
  if (input.visibility !== "private_self" && (!prev || prev.visibility === "private_self")) {
    await db.execute({
      sql: `INSERT INTO mobile_circle_feed(kind,entity_ref,created_at)
        SELECT 'list',?,? WHERE NOT EXISTS (SELECT 1 FROM mobile_circle_feed WHERE kind='list' AND entity_ref=?)`,
      args: [id, now, id],
    });
  }
  return readShare(db, user, input.kind, id);
});

const excerptJoin = `local_reading_excerpts x JOIN local_reading_shares s
  ON s.id=x.share_id AND s.user_id=x.user_id AND s.policy_mask>0`;
const visibleExcerpt = "x.visibility IN ('public','members_only')";
const excerptFields = `x.id,x.share_id,x.quote_text,x.note_text,x.visibility,x.created_at,x.updated_at,
 COALESCE(NULLIF(trim(u.profile_nickname),''),'成员') AS nickname,${fields}`;

// 0015 has no excerpt revision column. Use a monotone millisecond token after creation.
function revision(row: Row) {
  return row.created_at === row.updated_at || !row.updated_at
    ? 1
    : Date.parse(String(row.updated_at));
}
function excerptCard(row: Row) {
  return {
    shareId: row.share_id,
    excerptRef: row.id,
    quoteText: row.quote_text,
    noteText: row.note_text,
    visibility: row.visibility,
    revision: revision(row),
    createdAt: row.created_at,
    author: row.nickname,
    book: metadata(row),
  };
}
export const excerptsV3 = device("GET circle/excerpts", async ({ db, user }, input) => {
  const { rows, nextCursor } = await page(
    db,
    input,
    `SELECT x.created_at sort_key,x.id ref,${excerptFields}
    FROM ${excerptJoin} JOIN users u ON u.id=x.user_id WHERE (${visibleExcerpt} OR x.user_id=?)
    AND (? IS NULL OR x.share_id=?)`,
    [user, input.shareId ?? null, input.shareId ?? null],
  );
  return { items: rows.map(excerptCard), nextCursor };
});
export const saveExcerptV3 = mutation("POST circle/excerpts", async ({ db, user }, input) => {
  if (!hasVisibleText(input.quoteText) && !hasVisibleText(input.noteText))
    fail(400, "invalid_input");
  const id = input.excerptRef ?? randomUUID();
  const share = (
    await db.execute({
      sql: "SELECT id FROM local_reading_shares WHERE id=? AND user_id=? AND policy_mask>0",
      args: [input.shareId, user],
    })
  ).rows[0];
  if (!share) fail(403, "forbidden");
  const values = [input.quoteText, input.noteText, input.visibility];
  if (!input.excerptRef) {
    const now = new Date().toISOString();
    await db.execute({
      sql: `INSERT INTO local_reading_excerpts(id,user_id,share_id,quote_text,note_text,visibility,created_at,updated_at)
     VALUES(?,?,?,?,?,?,?,?)`,
      args: [id, user, input.shareId, ...values, now, now],
    });
    return { id, revision: 1 };
  }
  const row =
    (
      await db.execute({
        sql: "SELECT created_at,updated_at,visibility FROM local_reading_excerpts WHERE id=? AND user_id=? AND share_id=?",
        args: [id, user, input.shareId],
      })
    ).rows[0] ?? missing();
  checkRevision(revision(row), input.expectedRevision);
  const stamp = Math.max(Date.now(), Date.parse(String(row.updated_at)) + 1);
  const now = new Date(stamp).toISOString();
  await db.execute({
    sql: `UPDATE local_reading_excerpts SET quote_text=?,note_text=?,visibility=?,updated_at=?
    WHERE id=? AND user_id=? AND updated_at=?`,
    args: [...values, now, id, user, String(row.updated_at)],
  });
  if (row.visibility === "private_self" && input.visibility !== "private_self") {
    await db.execute({
      sql: `INSERT INTO mobile_circle_feed(kind,entity_ref,root_ref,created_at)
      SELECT 'excerpt',?,?,? WHERE NOT EXISTS (SELECT 1 FROM mobile_circle_feed WHERE kind='excerpt' AND entity_ref=?)`,
      args: [id, input.shareId, now, id],
    });
  }
  return { id, revision: stamp };
});

async function requireExcerpt(db: DB, id: string) {
  const result = await db.execute({
    sql: `SELECT x.id FROM ${excerptJoin} WHERE x.id=? AND ${visibleExcerpt}`,
    args: [id],
  });
  if (!result.rows.length) missing();
}
// As with mobile essay drafts, store one row per record in the v0016
// key/value store. Hex keeps list keys disjoint and prefix scans indexed.
// Recheck list visibility and live shares on every write and feed projection.
function listPrefix(id: string, kind: "like" | "reply") {
  return `mobile.circle.list.${Buffer.from(id).toString("hex")}.${kind}.`;
}
async function requireList(db: DB, id: string) {
  const { rows } = await db.execute({
    sql: `SELECT 1 FROM circle_book_lists l
    WHERE l.id=? AND ${publicList} AND ${nonempty}`,
    args: [id],
  });
  if (!rows.length) missing();
}
export const replyExcerptV3 = mutation(
  "POST circle/excerpts/reply",
  async ({ db, user }, input) => {
    if (!hasVisibleText(input.body)) fail(400, "invalid_input");
    const id = randomUUID();
    if (input.entityKind === "list") {
      await requireList(db, input.excerptRef);
      const now = new Date().toISOString();
      await db.execute({
        sql: "INSERT INTO site_settings(key,value_json,updated_by_id,updated_at) VALUES(?,?,?,?)",
        args: [
          listPrefix(input.excerptRef, "reply") + now + "." + id,
          JSON.stringify({ id, body: input.body }),
          user,
          now,
        ],
      });
      return { id, revision: 1 };
    }
    await requireExcerpt(db, input.excerptRef);
    await db.execute({
      sql: "INSERT INTO local_excerpt_replies(id,excerpt_id,user_id,body,created_at) VALUES(?,?,?,?,?)",
      args: [id, input.excerptRef, user, input.body, new Date().toISOString()],
    });
    return { id, revision: 1 };
  },
);
function salonLikePrefix(ref: string) {
  return "mobile.salon.like." + Buffer.from(ref).toString("hex") + ".";
}
export const reactExcerptV3 = mutation(
  "POST circle/excerpts/react",
  async ({ db, user }, { excerptRef, desiredState, entityKind }) => {
    if (entityKind === "list" || entityKind === "salon") {
      if (entityKind === "salon") {
        const target = (await db.execute(salonByRef(user, excerptRef))).rows[0];
        if (!target) missing();
        const channel =
          target.channel === "notes" || target.channel === "threads" ? target.channel : "folios";
        await mergePendingTagsInTransaction(
          db,
          [cacheTag.salon(), cacheTag.salon(channel)],
          new Date(),
        );
      } else await requireList(db, excerptRef);
      const prefix =
        entityKind === "salon" ? salonLikePrefix(excerptRef) : listPrefix(excerptRef, "like");
      const key = prefix + createHash("sha256").update(user).digest("hex");
      if (desiredState)
        await db.execute({
          sql: "INSERT OR IGNORE INTO site_settings(key,value_json,updated_by_id,updated_at) VALUES(?,'true',?,?)",
          args: [key, user, new Date().toISOString()],
        });
      else
        await db.execute({
          sql: "DELETE FROM site_settings WHERE key=? AND updated_by_id=?",
          args: [key, user],
        });
      const { rows } = await db.execute({
        sql: "SELECT count(*) n FROM site_settings WHERE key>=? AND key<? AND updated_by_id IS NOT NULL",
        args: [prefix, prefix + "~"],
      });
      return { active: desiredState, count: Number(rows[0]?.n) };
    }
    await requireExcerpt(db, excerptRef);
    if (desiredState)
      await db.execute({
        sql: `INSERT INTO local_excerpt_reactions(excerpt_id,user_id,reaction,created_at)
    VALUES(?,?,'like',?) ON CONFLICT(excerpt_id,user_id) DO NOTHING`,
        args: [excerptRef, user, new Date().toISOString()],
      });
    else
      await db.execute({
        sql: "DELETE FROM local_excerpt_reactions WHERE excerpt_id=? AND user_id=?",
        args: [excerptRef, user],
      });
    const { rows } = await db.execute({
      sql: "SELECT COUNT(*) n FROM local_excerpt_reactions WHERE excerpt_id=?",
      args: [excerptRef],
    });
    return { active: desiredState, count: Number(rows[0]?.n) };
  },
);

export const validateV3 = device("POST circle/validate", async ({ db, user }, { refs }) => {
  const bubbles = refs
    .filter((r) => r.kind === "bubble")
    .map((r) => ({ kind: "bubble" as const, entityRef: r.entityRef }));
  const { valid } = await validateCircle(db, user, bubbles);
  const visibleBubbles = new Set(valid.map((b) => b?.entityRef));
  const { rows } = await db.execute({
    sql: `SELECT j.key FROM json_each(?) j WHERE
    (json_extract(j.value,'$.kind')='list' AND EXISTS(SELECT 1 FROM circle_book_lists l
      WHERE l.id=json_extract(j.value,'$.entityRef') AND ${publicList} AND ${nonempty}))
    OR (json_extract(j.value,'$.kind')='excerpt' AND EXISTS(SELECT 1 FROM ${excerptJoin}
      WHERE x.id=json_extract(j.value,'$.entityRef') AND ${visibleExcerpt}))`,
    args: [JSON.stringify(refs)],
  });
  const keys = new Set(rows.map((r) => Number(r.key)));
  return {
    valid: refs.filter((r, index) =>
      r.kind === "bubble" ? visibleBubbles.has(r.entityRef) : keys.has(index),
    ),
  };
});

async function feedInteractions(db: DB, visible: Row[], user: string) {
  const byEntry = new Map<
    string,
    { likeCount: number; viewerLiked: boolean; replyCount: number; replies: unknown[] }
  >();
  if (!visible.length) return byEntry;
  const ids = (kind: string) =>
    JSON.stringify(visible.filter((r) => r.kind === kind).map((r) => String(r.ref)));
  const listKeys = JSON.stringify(
    visible
      .filter((r) => r.kind === "list")
      .map((r) => ({
        id: r.ref,
        likes: listPrefix(String(r.ref), "like"),
        replies: listPrefix(String(r.ref), "reply"),
      })),
  );
  // Filter ids through the gated feed first. Bound the reply preview per entry.
  const { rows } = await db.execute({
    sql: `WITH lists AS (SELECT json_extract(value,'$.id') ref,json_extract(value,'$.likes') likes,
      json_extract(value,'$.replies') replies FROM json_each(?)),
    reactions AS (
      SELECT 'bubble' kind,bubble_id ref,user_id actor FROM margin_bubble_reactions
        WHERE kind='agree' AND bubble_id IN (SELECT value FROM json_each(?))
      UNION ALL SELECT 'excerpt',excerpt_id,user_id FROM local_excerpt_reactions
        WHERE excerpt_id IN (SELECT value FROM json_each(?))
      UNION ALL SELECT 'list',l.ref,s.updated_by_id FROM lists l JOIN site_settings s
        ON s.key>=l.likes AND s.key<l.likes||'~' WHERE s.updated_by_id IS NOT NULL
    ), replies AS (
      SELECT 'bubble' kind,bubble_id ref,id,display_name author,content_text body,created_at stamp,user_id actor FROM margin_bubble_replies
        WHERE bubble_id IN (SELECT value FROM json_each(?))
      UNION ALL SELECT 'excerpt',r.excerpt_id,r.id,u.profile_nickname,r.body,r.created_at,r.user_id
        FROM local_excerpt_replies r JOIN users u ON u.id=r.user_id
        WHERE r.deleted_at IS NULL AND r.excerpt_id IN (SELECT value FROM json_each(?))
      UNION ALL SELECT 'list',l.ref,json_extract(s.value_json,'$.id'),u.profile_nickname,
        json_extract(s.value_json,'$.body'),s.updated_at,u.id FROM lists l JOIN site_settings s
        ON s.key>=l.replies AND s.key<l.replies||'~' JOIN users u ON u.id=s.updated_by_id
    ), ranked AS (
      SELECT *,row_number() OVER(PARTITION BY kind,ref ORDER BY stamp DESC,id DESC) pos,
        count(*) OVER(PARTITION BY kind,ref) total FROM replies
    )
    SELECT kind,ref,count(*) likes,max(actor=?) liked,NULL id,NULL author,NULL body,NULL stamp,0 total,NULL actor FROM reactions GROUP BY kind,ref
    UNION ALL SELECT kind,ref,0,0,id,author,body,stamp,total,actor FROM ranked WHERE pos<=20 ORDER BY stamp,id`,
    args: [listKeys, ids("bubble"), ids("excerpt"), ids("bubble"), ids("excerpt"), user],
  });
  const badges = await loadPublicAccountBadges(
    db,
    rows.map((row) => (row.actor ? String(row.actor) : null)),
  );
  for (const row of [...visible, ...rows]) {
    const key = `${row.kind}:${row.ref}`;
    const entry = byEntry.get(key) ?? {
      likeCount: 0,
      viewerLiked: false,
      replyCount: 0,
      replies: [] as unknown[],
    };
    if (row.likes) {
      entry.likeCount = Number(row.likes);
      entry.viewerLiked = !!row.liked;
    }
    if (row.total) {
      entry.replyCount = Number(row.total);
      entry.replies.push({
        id: row.id,
        authorName: String(row.author ?? "").trim() || "成员",
        authorAvatarUrl: badges.get(String(row.actor))?.avatarUrl ?? null,
        body: row.body,
        createdAt: row.stamp,
      });
    }
    byEntry.set(key, entry);
  }
  return byEntry;
}

const feedKeys =
  "f.seq sort_key,f.entity_ref ref,f.kind,COALESCE(m.user_id,x.user_id,l.user_id) actor";
const visibleFeed = `FROM mobile_circle_feed f
    LEFT JOIN margin_bubbles m ON f.kind='bubble' AND m.id=f.entity_ref
    LEFT JOIN reading_chapters ch ON m.target_id=ch.id
    LEFT JOIN reading_books b ON b.id=ch.book_id
    JOIN users viewer ON viewer.id=? AND viewer.status='active' AND viewer.is_active=1
    LEFT JOIN reading_enrollments enr ON enr.book_id=b.id AND enr.user_id=viewer.id
    LEFT JOIN circle_book_lists l ON f.kind='list' AND l.id=f.entity_ref
    LEFT JOIN local_reading_excerpts x ON f.kind='excerpt' AND x.id=f.entity_ref
    LEFT JOIN local_reading_shares s ON s.id=x.share_id AND s.user_id=x.user_id
    LEFT JOIN users u ON u.id=COALESCE(l.user_id,x.user_id)
    WHERE (
      (f.kind='bubble' AND m.target_type='book_chapter' AND m.visibility='co_reading_shared' AND m.note_text<>?
       AND (f.root_ref IS NULL OR m.target_id=f.root_ref) AND ${readingInteractionSql()})
      OR (f.kind='excerpt' AND ${visibleExcerpt} AND s.policy_mask>0 AND (f.root_ref IS NULL OR x.share_id=f.root_ref))
      OR (f.kind='list' AND ${publicList} AND ${nonempty}))`;

export const feedV3 = device("GET circle/feed", async ({ db, user }, input) => {
  const gateArgs = [user, WITHDRAWN_BUBBLE_PLACEHOLDER];
  const { rows, nextCursor } = await page(
    db,
    input,
    `SELECT ${feedKeys} ${visibleFeed} AND (? IS NULL OR f.kind=?)`,
    [...gateArgs, input.kind ?? null, input.kind ?? null],
    true,
  );
  if (!rows.length) return { items: [], nextCursor };
  const interactions = await feedInteractions(db, rows, user);
  const badges = await loadPublicAccountBadges(
    db,
    rows.map((row) => String(row.actor)),
  );
  // Reapply the same gates to this page after enrichment. Read list children and
  // the final projection in one snapshot so a withdrawn share cannot leak either.
  const listIds = rows.filter((row) => row.kind === "list").map((row) => String(row.ref));
  const liveQuery = {
    sql: `SELECT ${feedKeys},f.created_at activity_at,m.display_name,m.quote_exact,
      m.note_text bubble_note,b.slug,ch.chapter_index,${excerptFields}
      ${visibleFeed} AND f.seq IN (SELECT value FROM json_each(?)) ORDER BY f.seq DESC`,
    args: [...gateArgs, JSON.stringify(rows.map((row) => row.sort_key))],
  };
  const [live, children] = listIds.length
    ? await db.batch([liveQuery, listCardQuery(listIds)], "read")
    : [await db.execute(liveQuery)];
  if (!live) fail(500, "internal_error");
  const lists = buildListCards(children?.rows ?? []);
  const items = live.rows
    .filter((row) => interactions.has(`${row.kind}:${row.ref}`))
    .map((row) => {
      const activity = {
        ...interactions.get(`${row.kind}:${row.ref}`),
        kind: row.kind,
        entityRef: row.ref,
        createdAt: row.activity_at,
        author: row.display_name || row.nickname,
        authorAvatarUrl: badges.get(String(row.actor))?.avatarUrl ?? null,
        bookCoverUrl: null,
      };
      if (row.kind === "bubble")
        return {
          ...activity,
          bookSlug: row.slug,
          chapterIndex: row.chapter_index,
          quote: row.quote_exact ?? "",
          note: row.bubble_note ?? "",
        };
      if (row.kind === "excerpt") return { ...activity, excerpt: excerptCard(row) };
      const list = lists.get(String(row.ref));
      return list ? { ...activity, list } : null;
    })
    .filter(Boolean);
  // seq is unique. Keep advancing even when the boundary item vanished, without
  // returning its revoked entity ref in the cursor.
  if (nextCursor && !live.rows.some((row) => row.sort_key === nextCursor.sortKey))
    return { items, nextCursor: { sortKey: nextCursor.sortKey, id: String(nextCursor.sortKey) } };
  return { items, nextCursor };
});

export const bulletinsV3 = endpoint(
  "GET powlshaw/bulletins",
  async ({ db }, { cursor, limit = 30 }) => {
    const archive = await loadAllPublicBulletins(db);
    const key = (item: (typeof archive)[number]) => Number(item.isPinned) + ":" + item.publishedAt;
    const start = cursor
      ? archive.findIndex((item) => item.anchorId === cursor.id && key(item) === cursor.sortKey) + 1
      : 0;
    if (cursor && !start) fail(400, "invalid_cursor");
    const slice = archive.slice(start, start + limit);
    const last = slice.at(-1);
    return {
      items: slice.map((item) => {
        const headline = plainText(item.bodyHtml);
        return {
          bulletinRef: item.anchorId,
          title: item.isChangelog ? "更新日志" : headline.slice(0, 160) || "站务公告",
          bodyMarkdown: [headline, plainText(item.detailHtml ?? "")].filter(Boolean).join("\n\n"),
          pinned: item.isPinned,
          publishedAt: item.publishedAt,
        };
      }),
      nextCursor:
        last && start + limit < archive.length ? { sortKey: key(last), id: last.anchorId } : null,
    };
  },
);

// Restrict byline projection to claimed pens and sort rows before assembling the array.
async function penNames(db: DB, slugs: string[]) {
  const names = new Map<string, string[]>();
  if (!slugs.length) return names;
  const { rows } = await db.execute({
    sql: `SELECT w.slug,a.display_name FROM works w JOIN work_authors wa ON wa.work_id=w.id
    JOIN authors a ON a.id=wa.author_id AND a.claimed_by_user_id IS NOT NULL
    WHERE w.slug IN (SELECT value FROM json_each(?)) ORDER BY w.slug,wa.sort_order,wa.id`,
    args: [JSON.stringify(normalizeAnthologySlugs(slugs))],
  });
  for (const row of rows) {
    const slug = String(row.slug);
    const list = names.get(slug) ?? [];
    if (list.length < 12 && String(row.display_name).trim()) list.push(String(row.display_name));
    if (list.length) names.set(slug, list);
  }
  return names;
}
// Number public submissions before applying search or cursor filters.
const catalogSlots = `WITH eligible AS (
 SELECT w.id work_id,root.id edition_id,root.slug edition_slug,root.title edition_title,t.name track_label,
 e.slug event_slug,e.sort_order round_order,e.created_at round_time,t.sort_order track_order,t.slug track_slug,
 sub.sort_order submission_order,sub.initial_submitted_at submitted_at,
 row_number() OVER(PARTITION BY root.id,w.id ORDER BY e.sort_order,e.created_at,t.sort_order,sub.sort_order,sub.id) choice
 FROM event_submissions sub JOIN works w ON w.id=sub.work_id AND w.visibility='published'
 JOIN event_tracks t ON t.id=sub.track_id AND t.event_id=sub.event_id
 JOIN events e ON e.id=sub.event_id AND e.taken_down_at IS NULL
 JOIN events root ON root.id=coalesce(e.parent_event_id,e.id) AND root.taken_down_at IS NULL
 WHERE sub.advancement_status<>'withdrawn'
), numbered AS (
 SELECT *,row_number() OVER(PARTITION BY edition_id ORDER BY round_order,round_time,track_order,track_slug,submission_order,submitted_at,work_id) AS ordinal
 FROM eligible WHERE choice=1
)`;
async function editions(db: DB) {
  const { rows } =
    await db.execute(`SELECT root.id,root.slug,root.title,root.category,root.edition_number,
    root.manifesto_markdown, count(DISTINCT w.id) work_count
    FROM events root LEFT JOIN events e ON (e.id=root.id OR e.parent_event_id=root.id) AND e.taken_down_at IS NULL
    LEFT JOIN event_submissions sub ON sub.event_id=e.id AND sub.advancement_status<>'withdrawn'
    LEFT JOIN works w ON w.id=sub.work_id AND w.visibility='published'
    WHERE root.parent_event_id IS NULL AND root.taken_down_at IS NULL
    GROUP BY root.id ORDER BY root.sort_order,root.created_at DESC,root.id`);
  return rows.map((r) => ({
    id: r.id,
    slug: r.slug,
    title: r.title,
    editionNumber: String(r.edition_number ?? ""),
    kind: r.category === "powlshaw_main" ? "contest" : "event",
    theme:
      plainText(String(r.manifesto_markdown))
        .trim()
        .split(/\r?\n/)[0]
        ?.replace(/^#+\s*/, "")
        .slice(0, 160) ?? "",
    workCount: Number(r.work_count),
  }));
}
function workCard(row: Row, names: Map<string, string[]>) {
  const penNames = names.get(String(row.slug)) ?? ["佚名"];
  return {
    slug: row.slug,
    title: row.title,
    penNames,
    penName: penNames.join("、"),
    wordCount: Number(row.word_count ?? 0),
    editionSlug: String(row.edition_slug ?? ""),
    trackLabel: String(row.track_label ?? ""),
    ordinal: row.ordinal == null ? "" : String(row.ordinal).padStart(2, "0"),
    visibility: row.visibility,
    revision: row.version,
  };
}
export const catalogV3 = endpoint("GET powlshaw/library/catalog", async ({ db }, input) => {
  const args: Args = [];
  let filter = "";
  const slotFilter = input.eventSlug ? "WHERE edition_slug=?" : "";
  if (input.eventSlug) args.push(input.eventSlug);
  if (input.eventSlug) filter += " AND slot.edition_id IS NOT NULL";
  if (input.query) {
    filter += ` AND (instr(lower(w.title),lower(?))>0 OR EXISTS(SELECT 1 FROM work_authors wa
      JOIN authors a ON a.id=wa.author_id AND a.claimed_by_user_id IS NOT NULL
      WHERE wa.work_id=w.id AND instr(lower(a.display_name),lower(?))>0))`;
    args.push(input.query, input.query);
  }
  const { rows, nextCursor } = await page(
    db,
    input,
    `${catalogSlots}, candidates AS (
        SELECT *,row_number() OVER(PARTITION BY work_id ORDER BY submitted_at DESC,edition_id) preferred
        FROM numbered ${slotFilter}
    ) SELECT COALESCE(w.initial_published_at,w.created_at) sort_key,w.slug ref,
    w.slug,w.title,w.word_count,w.version,w.visibility,slot.edition_slug,slot.ordinal,slot.track_label
    FROM works w LEFT JOIN candidates slot ON slot.work_id=w.id AND slot.preferred=1 WHERE w.visibility='published' ${filter}`,
    args,
  );
  const visible = rows.filter((row) => isPublicWorkSlug(String(row.slug)));
  const names = await penNames(
    db,
    visible.map((row) => String(row.slug)),
  );
  return {
    items: visible.map((row) => workCard(row, names)),
    nextCursor,
    ...(!input.cursor ? { editions: await editions(db) } : {}),
  };
});

export const workV3 = endpoint("GET powlshaw/library/work", async ({ db }, input) => {
  // Always use the public audience, including for authors and administrators. Do not
  // silently substitute the default chapter for a requested hidden chapter.
  const view = await loadWorkReadingView(db, {
    slug: input.slug,
    viewer: null,
    ...(input.chapterSlug ? { chapterSlug: input.chapterSlug } : {}),
  });
  if (!view || (input.chapterSlug && view.currentChapter?.slug !== input.chapterSlug)) missing();
  const chapterSlug = view.currentChapter?.slug ?? null;
  const row =
    (
      await db.execute({
        sql: `${catalogSlots} SELECT w.slug,w.title,w.visibility,w.word_count,slot.edition_slug,slot.edition_title,slot.ordinal,slot.track_label,slot.event_slug,slot.track_slug,COALESCE(c.version,w.version) version
    FROM works w LEFT JOIN work_chapters c ON c.work_id=w.id AND c.slug=? AND c.visibility='published'
    LEFT JOIN numbered slot ON slot.work_id=w.id
    WHERE w.slug=? AND w.visibility='published' AND (w.structure_mode<>'multi_chapter' OR c.id IS NOT NULL)
    ORDER BY slot.submitted_at DESC,slot.edition_id LIMIT 1`,
        args: [chapterSlug, input.slug],
      })
    ).rows[0] ?? missing();
  // The workskin sanitizer strips all reserved ps-* classes. Preserve only the
  // editor's explicit spoiler span across that pass, never arbitrary attributes.
  const marker = "ws-heimu-" + randomUUID();
  const marked = view.reading.contentHtml.replace(/<span\b[^>]*>/gi, (tag) =>
    /\sdata-heimu=["']true["']|\sclass=["'](?:[^"']*\s)?ps-block-heimu(?:\s[^"']*)?["']/i.test(tag)
      ? `<span class="${marker}">`
      : /\sdata-footnote=["']true["']/i.test(tag)
        ? `<span class="${marker}-footnote">`
        : /\sdata-sidenote=["']true["']/i.test(tag)
          ? `<span class="${marker}-sidenote">`
          : tag,
  );
  const sanitizedHtml = sanitizeWorkHtml(marked, input.slug)
    .html.replaceAll(`class="${marker}"`, 'class="ps-block-heimu" data-heimu="true"')
    .replaceAll(`class="${marker}-footnote"`, 'class="ps-data-footnote" data-footnote="true"')
    .replaceAll(`class="${marker}-sidenote"`, 'class="ps-data-sidenote" data-sidenote="true"');
  const names = await penNames(db, [input.slug]);
  const toc = view.toc.map((item, index) => ({
    slug: item.chapterSlug ?? `chapter-${index + 1}`,
    title: item.title,
    ordinal: index + 1,
    ...(item.wordCount === null ? {} : { wordCount: item.wordCount }),
    isCurrent: item.chapterSlug === chapterSlug,
  }));
  const currentToc = toc.find((item) => item.isCurrent);
  const currentChapter = view.currentChapter
    ? {
        slug: view.currentChapter.slug,
        title: view.currentChapter.title,
        ordinal: currentToc?.ordinal ?? 1,
        prevChapterSlug: view.currentChapter.prevChapterSlug,
        nextChapterSlug: view.currentChapter.nextChapterSlug,
      }
    : null;
  const sidenotes = view.reading.sidenotes.map((note) => ({
    id: note.id,
    ...(note.label ? { label: note.label } : {}),
    body: plainText(note.contentHtml),
  }));
  const backlinks: Array<{
    id: string;
    kind: "folio" | "event" | "thread" | "note";
    title: string;
    subtitle?: string;
    targetSlug?: string;
    trackSlug?: string;
    postId?: string;
  }> = [];
  if (view.backlinks.volume) {
    backlinks.push({
      id: `volume:${view.backlinks.volume.slug}`,
      kind: "folio",
      title: view.backlinks.volume.title,
      targetSlug: view.backlinks.volume.slug,
    });
  }
  if (view.backlinks.eventReviews) {
    backlinks.push({
      id: `event-reviews:${input.slug}`,
      kind: "event",
      title: "event reviews",
      subtitle: String(view.backlinks.eventReviews.count),
      targetSlug: String(row.event_slug ?? row.edition_slug ?? ""),
      ...(typeof row.track_slug === "string" && row.track_slug.length > 0
        ? { trackSlug: row.track_slug }
        : {}),
    });
  }
  for (const echo of view.backlinks.salonEchoes) {
    backlinks.push({
      id: echo.postRef,
      kind: echo.channel === "threads" ? "thread" : "note",
      title: echo.title ?? echo.excerpt,
      subtitle: echo.displayName,
      postId: echo.postRef,
    });
  }
  const comments: Array<{
    id: string;
    authorName: string;
    authorAvatarUrl?: string | null;
    body: string;
    createdAt: string;
  }> = [];
  type CommentEntry =
    (typeof view.comments)[number] | (typeof view.comments)[number]["replies"][number];
  const appendComment = (entry: CommentEntry) => {
    if (entry.entry.kind === "comment") {
      comments.push({
        id: entry.commentRef,
        authorName: entry.entry.displayName,
        authorAvatarUrl: entry.entry.publicProfile?.avatarUrl ?? null,
        body: plainText(entry.entry.contentHtml),
        createdAt: entry.dateLabel ?? "",
      });
    }
    for (const reply of entry.replies ?? []) appendComment(reply);
  };
  for (const comment of view.comments) appendComment(comment);
  const adjacent = {
    prev: view.adjacentNavigation.prevWork
      ? {
          slug: view.adjacentNavigation.prevWork.slug,
          title: view.adjacentNavigation.prevWork.title,
          penName: view.adjacentNavigation.prevWork.bylineLabel || "Anonymous",
        }
      : null,
    next: view.adjacentNavigation.nextWork
      ? {
          slug: view.adjacentNavigation.nextWork.slug,
          title: view.adjacentNavigation.nextWork.title,
          penName: view.adjacentNavigation.nextWork.bylineLabel || "Anonymous",
        }
      : null,
  };
  return {
    ...workCard(row, names),
    allowBookshelf: false,
    chapterSlug,
    sanitizedHtml,
    hasHeimuSpoiler:
      sanitizedHtml.includes("ps-block-heimu") || sanitizedHtml.includes("[\u9ED1\u5E55]"),
    ...(view.work.subtitleHook ? { subtitle: view.work.subtitleHook } : {}),
    editionTitle: String(row.edition_title ?? ""),
    updatedStampLabel: view.updatedStampLabel,
    toc,
    currentChapter,
    sidenotes,
    backlinks,
    adjacent,
    comments,
  };
});

const collectionPost = `p.prefix_tag='${PERSONAL_COLLECTION_TAG}' OR p.channel='folios'`;
const collectionKind = `CASE WHEN ${collectionPost} THEN 'folio' WHEN p.channel='notes' THEN 'note' ELSE 'thread' END`;

function salonSource(user: string | null, sort: "recent" | "reply", detail = false) {
  const works = user ? "IN ('published','members_only')" : "='published'";
  const posts = user ? "IN ('public','members_only')" : "='public'";
  const snapshot = "CASE WHEN json_valid(p.source_ref_json) THEN p.source_ref_json ELSE '{}' END";
  const field = (key: string) => `json_extract(${snapshot},'$.${key}')`;
  // createSalonReply and deleteSalonReply maintain this in their write transaction.
  const lastReplyAt = "COALESCE(p.last_activity_at,p.created_at)";
  const postKey = `p.is_pinned||':'||${sort === "reply" ? lastReplyAt : "p.created_at"}`;
  const published = "COALESCE(w.initial_published_at,w.created_at)";
  const workKey = `w.folio_pinned||':'||${published}`;
  const postFields = `p.id ref,${postKey} sort_key,${collectionKind} kind,p.title,
    p.display_name author,p.visibility,p.created_at,${lastReplyAt} last_reply_at,p.updated_at,NULL slug,NULL version,
    CASE WHEN ${field("targetType")}='book_chapter' THEN 0
         WHEN ${field("targetType")}='work_chapter' THEN EXISTS(
           SELECT 1 FROM work_chapters c WHERE c.work_id=p.source_work_id
             AND c.slug=${field("chapterSlug")} AND c.visibility='published')
         ELSE 1 END AS public_source,
    ${detail ? "p.body_markdown" : "NULL"} body,
    ${detail ? "p.body_markdown" : "substr(p.body_markdown,1,160)"} summary,
    p.body_markdown,p.body_html,p.source_ref_json,p.source_work_id,p.referenced_work_ids_json,p.collection_notes_json,
    p.user_id,p.prefix_tag,p.channel,p.replies_count reply_count,p.is_pinned pinned,
    CASE WHEN ${collectionPost} THEN '${PERSONAL_COLLECTION_TAG}'
         WHEN p.channel='threads' THEN '讨论' ELSE '随笔' END category_label`;
  const postGate = `p.deleted_at IS NULL AND p.is_collapsed=0 AND p.channel IN ('notes','threads','folios') AND p.visibility ${posts}
    AND (p.source_ref_json IS NULL OR json_valid(p.source_ref_json))
    AND CASE
      WHEN ${field("targetType")}='book_chapter' THEN
        EXISTS(SELECT 1 FROM reading_books b LEFT JOIN reading_enrollments enr ON enr.book_id=b.id AND enr.user_id=?
          WHERE ? IS NOT NULL AND (b.id=${field("bookId")} OR (${field("bookId")} IS NULL AND b.slug=${field("bookSlug")}))
          AND ${READING_GATE_SQL})
      WHEN ${field("targetType")} IN ('work','work_chapter') THEN
        EXISTS(SELECT 1 FROM works w
          WHERE w.id=p.source_work_id AND w.visibility ${works}
          AND (w.visibility='published' OR (p.visibility='members_only' AND COALESCE(${field("d22AudienceRestricted")},0)=0))
          AND (COALESCE(${field("targetType")},'')<>'work_chapter' OR EXISTS(SELECT 1 FROM work_chapters c
            WHERE c.work_id=w.id AND c.slug=${field("chapterSlug")} AND c.visibility ${works})))
      ELSE 1
    END`;
  const workFields = `'work:'||w.slug ref,${workKey} sort_key,'folio' kind,w.title,
      NULL,CASE WHEN w.visibility='published' THEN 'public' ELSE 'members_only' END,
      ${published},NULL,NULL,w.slug,w.version,w.visibility='published',
      ${detail ? "COALESCE(NULLIF(w.subtitle_hook,''),w.content_html)" : "NULL"} body,
      ${detail ? "COALESCE(NULLIF(w.subtitle_hook,''),substr(w.content_html,1,2000))" : "COALESCE(NULLIF(w.subtitle_hook,''),substr(w.content_html,1,160))"} summary,
      COALESCE(NULLIF(w.subtitle_hook,''),w.content_html),w.content_html,NULL,NULL,NULL,NULL,
      NULL,NULL,NULL,0,w.folio_pinned,'个人发布' category_label`;
  const workGate = `w.folio_listed=1 AND w.visibility ${works}`;
  return { postFields, postGate, postKey, workFields, workGate, workKey, published };
}

function salonByRef(user: string | null, ref: string, detail = false) {
  const { postFields, postGate, workFields, workGate } = salonSource(user, "recent", detail);
  return {
    sql: `SELECT ${detail ? postFields : "p.channel"} FROM salon_posts p WHERE p.id=? AND ${postGate}
      UNION ALL SELECT ${detail ? workFields : "NULL"} FROM works w WHERE w.slug=? AND ${workGate}`,
    args: [ref, user, user, ref.startsWith("work:") ? ref.slice(5) : null],
  };
}

async function salonPage(
  db: DB,
  user: string | null,
  input: MobileV3Request<"GET powlshaw/salon/list">,
) {
  const { kind, month, cursor, sort = "recent", limit = 30 } = input;
  if (cursor && typeof cursor.sortKey !== "string") fail(400, "invalid_cursor");
  const { postFields, postGate, postKey, workFields, workGate, workKey, published } = salonSource(
    user,
    sort,
  );
  const args: Args = [user, user];
  const order = "ORDER BY sort_key DESC,ref DESC LIMIT ?";
  function bounds(created: string, key: string, ref: string) {
    let sql = "";
    if (month) {
      sql += ` AND ${created} GLOB ?`;
      args.push(`${month}-*`);
    }
    if (cursor) {
      sql += ` AND (${key},${ref})<(?,?)`;
      args.push(cursor.sortKey, cursor.id);
    }
    args.push(limit + 1);
    return sql;
  }
  let channel = "";
  if (kind === "folio") channel = ` AND (${collectionPost})`;
  else if (kind) {
    channel = " AND p.channel=? AND p.prefix_tag IS NOT ?";
    args.push(kind === "note" ? "notes" : "threads", PERSONAL_COLLECTION_TAG);
  }
  // Bound each branch before merging narrow keys. Only the winning IDs need bodies.
  const posts = `SELECT * FROM (SELECT p.id ref,${postKey} sort_key,NULL work_slug
    FROM salon_posts p WHERE ${postGate}${channel}${bounds("p.created_at", postKey, "p.id")} ${order})`;
  const includeWorks = !kind || kind === "folio";
  const works = includeWorks
    ? `UNION ALL SELECT * FROM (SELECT 'work:'||w.slug ref,${workKey} sort_key,w.slug work_slug
      FROM works w WHERE ${workGate}${bounds(published, workKey, "'work:'||w.slug")} ${order})`
    : "";
  const workRows = includeWorks
    ? `UNION ALL SELECT ${workFields} FROM winners k JOIN works w ON w.slug=k.work_slug`
    : "";
  const { rows } = await db.execute({
    sql: `WITH winners AS (${posts} ${works} ${order})
      SELECT ${postFields} FROM winners k JOIN salon_posts p ON p.id=k.ref WHERE k.work_slug IS NULL
      ${workRows} ORDER BY sort_key DESC,ref DESC`,
    args: [...args, limit + 1],
  });
  return pageResult(rows, limit);
}

type SalonRich = {
  sanitizedHtml: string;
  bodyMarkdown: string;
  prefixTag: string | null;
  folioType?: "official_work" | "personal_collection";
  workSlug?: string;
  quoteText?: string;
  sourceWork?: {
    slug: string;
    title: string;
    penName: string;
    chapterSlug?: string;
    visibility: "published" | "members_only";
    isPublic: boolean;
  } | null;
  linkedWorks: { slug: string; title: string; penName: string; trackLabel?: string }[];
  publishedMonth: string;
  likeCount: number;
  viewerLiked: boolean;
};

function parseSalonSnapshot(raw: unknown): Record<string, unknown> {
  if (typeof raw !== "string" || raw.length === 0) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function parseSalonReferenceIds(raw: unknown): string[] {
  if (typeof raw !== "string" || raw.length === 0) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((value): value is string => typeof value === "string" && value.length > 0)
      : [];
  } catch {
    return [];
  }
}

function sanitizeSalonHtml(raw: string): string {
  return sanitizeHtml(raw || "", {
    allowedTags: [
      "h1",
      "h2",
      "h3",
      "h4",
      "p",
      "br",
      "blockquote",
      "em",
      "strong",
      "u",
      "del",
      "ins",
      "ul",
      "ol",
      "li",
      "a",
      "code",
      "pre",
      "span",
      "figure",
      "figcaption",
      "img",
    ],
    allowedAttributes: {
      "*": ["class", "id", "title"],
      a: ["href", "rel"],
      img: ["src", "alt", "width", "height"],
      span: ["class", "data-heimu", "data-footnote", "data-sidenote"],
    },
    allowedClasses: { "*": ["ps-block-heimu"] },
    allowedSchemes: ["http", "https", "mailto"],
    allowProtocolRelative: false,
    transformTags: {
      a: sanitizeHtml.simpleTransform("a", { rel: "noopener noreferrer nofollow" }),
    },
  });
}

async function salonRichRows(
  db: DB,
  rows: readonly Row[],
  user: string | null,
): Promise<Map<string, SalonRich>> {
  const works = user ? "IN ('published','members_only')" : "='published'";
  const sourceIds = [
    ...new Set(rows.map((row) => String(row.source_work_id ?? "")).filter(Boolean)),
  ];
  const linkedIds = [
    ...new Set(rows.flatMap((row) => parseSalonReferenceIds(row.referenced_work_ids_json))),
  ];
  const allWorkIds = [...new Set([...sourceIds, ...linkedIds])];
  const workRows =
    allWorkIds.length === 0
      ? []
      : (
          await db.execute({
            sql: `SELECT w.id,w.slug,w.title,w.visibility,
          (SELECT t.name FROM event_submissions es JOIN event_tracks t ON t.id=es.track_id
             JOIN events e ON e.id=es.event_id
            WHERE es.work_id=w.id AND es.advancement_status<>'withdrawn' AND e.taken_down_at IS NULL
            ORDER BY e.created_at DESC,e.id DESC LIMIT 1) track_label
           FROM works w WHERE w.id IN (${allWorkIds.map(() => "?").join(",")}) AND w.visibility ${works}`,
            args: allWorkIds,
          })
        ).rows;
  const byId = new Map(workRows.map((row) => [String(row.id), row]));
  const slugs = workRows.map((row) => String(row.slug));
  const names = await penNames(db, slugs);
  const penName = (slug: string) => (names.get(slug) ?? []).join(" / ") || "Anonymous";
  const prefixes = rows.map((row) => ({ id: row.ref, prefix: salonLikePrefix(String(row.ref)) }));
  const likes = rows.length
    ? (
        await db.execute({
          sql: `WITH keys AS (SELECT json_extract(value,'$.id') ref,json_extract(value,'$.prefix') prefix FROM json_each(?))
      SELECT k.ref,count(*) n,max(s.updated_by_id=?) liked FROM keys k JOIN site_settings s
      ON s.key>=k.prefix AND s.key<k.prefix||'~' WHERE s.updated_by_id IS NOT NULL GROUP BY k.ref`,
          args: [JSON.stringify(prefixes), user],
        })
      ).rows
    : [];
  const likesById = new Map(likes.map((row) => [row.ref, row]));
  const rich = new Map<string, SalonRich>();
  for (const row of rows) {
    const snapshot = parseSalonSnapshot(row.source_ref_json);
    const sourceRow = byId.get(String(row.source_work_id ?? ""));
    const linkedWorks = parseSalonReferenceIds(row.referenced_work_ids_json)
      .map((id) => byId.get(id))
      .filter((entry): entry is Row => entry !== undefined)
      .map((entry) => ({
        slug: String(entry.slug),
        title: String(entry.title),
        penName: penName(String(entry.slug)),
        ...(entry.track_label ? { trackLabel: String(entry.track_label) } : {}),
      }));
    // A published work can still have a members-only chapter.
    const publicSource = sourceRow?.visibility === "published" && Number(row.public_source) === 1;
    const sourceWork: SalonRich["sourceWork"] = sourceRow
      ? {
          slug: String(sourceRow.slug),
          title: String(sourceRow.title),
          penName: penName(String(sourceRow.slug)),
          visibility: publicSource ? "published" : "members_only",
          isPublic: publicSource,
          ...(typeof snapshot.chapterSlug === "string" && snapshot.chapterSlug.length > 0
            ? { chapterSlug: snapshot.chapterSlug }
            : {}),
        }
      : null;
    const bodyMarkdown = String(row.body_markdown ?? row.body ?? "");
    const bodyHtml = String(row.body_html ?? row.body ?? "");
    const kind = String(row.kind);
    const folioType =
      kind === "folio" ? (row.slug ? "official_work" : "personal_collection") : undefined;
    rich.set(String(row.ref), {
      sanitizedHtml: sanitizeSalonHtml(bodyHtml),
      bodyMarkdown,
      prefixTag: row.prefix_tag == null ? null : String(row.prefix_tag),
      ...(folioType ? { folioType } : {}),
      ...(kind === "folio" && row.slug ? { workSlug: String(row.slug) } : {}),
      ...(typeof snapshot.quoteText === "string" && snapshot.quoteText.length > 0
        ? { quoteText: snapshot.quoteText }
        : {}),
      sourceWork,
      linkedWorks,
      publishedMonth: String(row.created_at ?? "").slice(0, 7),
      likeCount: Number(likesById.get(row.ref)?.n ?? 0),
      viewerLiked: !!likesById.get(row.ref)?.liked,
    });
  }
  return rich;
}

function postCard(
  row: Row,
  names: Map<string, string[]>,
  rich: SalonRich,
  badge?: { avatarUrl: string | null },
) {
  return {
    postRef: row.ref,
    kind: row.kind,
    title: row.title || null,
    author: row.slug
      ? (names.get(String(row.slug))?.join(" / ") ?? "Anonymous")
      : row.author || "Member",
    ...(badge ? { authorAvatarUrl: badge.avatarUrl } : {}),
    visibility: row.visibility,
    isPublic:
      row.visibility === "public" &&
      Number(row.public_source) === 1 &&
      (!row.source_work_id || rich.sourceWork?.isPublic === true),
    createdAt: row.created_at,
    revision: row.version ?? revision(row),
    summary: row.summary == null ? "" : plainText(String(row.summary)).slice(0, 160),
    bodyMarkdown: rich.bodyMarkdown,
    sanitizedHtml: rich.sanitizedHtml,
    prefixTag: rich.prefixTag,
    ...(rich.folioType ? { folioType: rich.folioType } : {}),
    ...(rich.workSlug ? { workSlug: rich.workSlug } : {}),
    ...(rich.quoteText ? { quoteText: rich.quoteText } : {}),
    sourceWork: rich.sourceWork,
    linkedWorks: rich.linkedWorks,
    publishedMonth: rich.publishedMonth,
    likeCount: rich.likeCount,
    viewerLiked: rich.viewerLiked,
    replyCount: Number(row.reply_count ?? 0),
    lastReplyAt: row.last_reply_at == null ? null : String(row.last_reply_at),
    pinned: Number(row.pinned ?? 0) === 1,
    categoryLabel: String(row.category_label ?? ""),
  };
}
export const salonListV3 = endpoint("GET powlshaw/salon/list", async ({ db, user }, input) => {
  const { rows, nextCursor } = await salonPage(db, user, input);
  const names = await penNames(
    db,
    rows.filter((r) => r.slug).map((r) => String(r.slug)),
  );
  const rich = await salonRichRows(db, rows, user);
  const badges = await loadPublicAccountBadges(
    db,
    rows.map((row) => String(row.user_id ?? "")),
  );
  return {
    items: rows.map((row) =>
      postCard(row, names, rich.get(String(row.ref))!, badges.get(String(row.user_id ?? ""))),
    ),
    nextCursor,
  };
});

async function actorFor({ db, token }: Viewer) {
  if (!token) return null;
  return (await getSessionActor(db, token, new Date(), "device")) ?? fail(401, "unauthorized");
}
export const salonDetailV3 = endpoint("GET powlshaw/salon/detail", async (ctx, input) => {
  const { db, user } = ctx;
  const row = (await db.execute(salonByRef(user, input.postRef, true))).rows[0] ?? missing();
  if (row.slug) {
    const names = await penNames(db, [String(row.slug)]);
    const rich = (await salonRichRows(db, [row], user)).get(String(row.ref))!;
    const badge = await loadPublicAccountBadges(db, [String(row.user_id ?? "")]);
    return {
      ...postCard(row, names, rich, badge.get(String(row.user_id ?? ""))),
      replies: { items: [], nextCursor: null },
    };
  }
  const view = await loadSalonThreadDetailView(db, await actorFor(ctx), input.postRef);
  if (!view || view.item.post.isDeleted || view.item.post.isCollapsed) missing();
  const { rows, nextCursor } = await page(
    db,
    input,
    `SELECT r.id ref,r.created_at sort_key,r.parent_reply_id,r.display_name,r.content_html,r.user_id
    FROM salon_replies r WHERE r.post_id=?`,
    [input.postRef],
  );
  const rich = (await salonRichRows(db, [row], user)).get(String(row.ref))!;
  const badges = await loadPublicAccountBadges(
    db,
    rows.map((r) => String(r.user_id ?? "")),
  );
  const postBadge = await loadPublicAccountBadges(db, [String(row.user_id ?? "")]);
  return {
    ...postCard(row, new Map(), rich, postBadge.get(String(row.user_id ?? ""))),
    author: view.item.post.displayName,
    bodyMarkdown: rich.bodyMarkdown || (view.item.post.quote?.quoteText ?? ""),
    replies: {
      items: rows.map((r) => ({
        replyRef: r.ref,
        parentRef: r.parent_reply_id,
        author: r.display_name || "Member",
        authorAvatarUrl: badges.get(String(r.user_id ?? ""))?.avatarUrl ?? null,
        bodyMarkdown: plainText(String(r.content_html)),
        createdAt: r.sort_key,
      })),
      nextCursor,
    },
  };
});

function writeFailure(status: number, code: string): never {
  if (status === 409)
    fail(409, code === "operation_conflict" ? "operation_conflict" : "revision_conflict");
  if (status === 429) fail(429, "rate_limited");
  if (status === 404) missing();
  if (status === 403) fail(403, "forbidden");
  if (status === 401) fail(401, "unauthorized");
  fail(400, "invalid_input");
}
export const salonNoteV3 = device("POST powlshaw/salon/notes", async (_ctx, input, request) => {
  // The existing service already owns its receipt, source verification, indexing and transaction.
  const response = await postSalonNote(
    new Request(request.url, {
      method: "POST",
      headers: request.headers,
      body: JSON.stringify(input),
    }),
  );
  const result = await response.json();
  if (!response.ok) writeFailure(response.status, result.error);
  return { id: result.postRef, revision: 1 };
});

export const salonReplyV3 = mutation("POST powlshaw/salon/reply", async (ctx, input) => {
  const actor = (await actorFor(ctx)) ?? fail(401, "unauthorized");
  const view = await loadSalonThreadDetailView(ctx.db, actor, input.postRef);
  if (!view || view.item.post.isDeleted || view.item.post.isCollapsed) missing();
  // Join createSalonReply's transaction to the outer receipt transaction. Only the
  // outer owner commits, including the notification, counter and invalidation tags.
  const execute = ctx.db.execute.bind(ctx.db);
  const joined = {
    execute,
    transaction: async () => ({ execute, commit: async () => {}, rollback: async () => {} }),
  } as unknown as DB;
  const result = await createSalonReply(joined, {
    actor,
    postId: input.postRef,
    rawInput: {
      contentMarkdown: input.bodyMarkdown,
      parentReplyId: input.parentReplyId ?? input.parentRef ?? null,
    },
  });
  if (!result.ok) writeFailure(result.status, result.code);
  await mergePendingTagsInTransaction(
    ctx.db,
    [
      cacheTag.salon(),
      cacheTag.salon(view.item.post.channel),
      ...(view.item.visibility === "public" ? [cacheTag.home()] : []),
    ],
    new Date(),
  );
  return { id: result.replyId, revision: 1 };
});

export const summaryV3 = device("GET inbox/summary", ({ db, user }) => loadInboxSummary(db, user));

export const inboxV3 = device("GET inbox/list", async ({ db, user }, input) => {
  let authorId: string | null = null;
  if (input.authorSlug) {
    const row = (
      await db.execute({
        sql: "SELECT id FROM authors WHERE slug=? AND claimed_by_user_id=?",
        args: [input.authorSlug, user],
      })
    ).rows[0];
    if (!row) fail(403, "forbidden");
    authorId = String(row.id);
  }
  // The web inbox stops at 50. Apply the same recipient, askbox and live bubble gates
  // before the mobile keyset limit, redacting login names on historical notifications.
  const { rows, nextCursor } = await page(
    db,
    input,
    `SELECT n.id ref,n.created_at sort_key,n.type,n.target_type,n.target_url,
    n.excerpt,n.read_at,a.slug,a.display_name,CASE WHEN EXISTS(SELECT 1 FROM users u WHERE u.username=n.actor_display)
      THEN '成员' ELSE n.actor_display END actor_display
    FROM notifications n LEFT JOIN authors a ON a.id=n.recipient_author_id AND a.claimed_by_user_id=n.recipient_user_id
    WHERE n.recipient_user_id=? AND (?='all' OR n.read_at IS NULL) AND (? IS NULL OR n.recipient_author_id=?)
    AND ${notificationAccess()} AND (n.target_type<>'bubble' OR EXISTS(
      SELECT 1 FROM margin_bubbles mb WHERE mb.id=n.target_id AND mb.note_text<>?
      AND (mb.target_type<>'book_chapter' OR ${readingNotificationSql()})))`,
    [user, input.filter ?? "all", authorId, authorId, WITHDRAWN_BUBBLE_PLACEHOLDER],
  );
  return {
    ...(await loadInboxSummary(db, user)),
    nextCursor,
    items: rows.map((row) => ({
      notificationRef: row.ref,
      type: row.type,
      actorDisplay: row.actor_display,
      targetType: row.target_type,
      targetUrl: row.target_url,
      excerpt50: String(row.excerpt ?? "").slice(0, 50),
      createdAt: row.sort_key,
      isRead: row.read_at !== null,
      recipientAuthor: row.slug ? { slug: row.slug, displayName: row.display_name } : null,
    })),
  };
});
export const markReadV3 = mutation("POST inbox/read", async ({ db, user }, input) => {
  await markInboxRead(db, user, "all" in input ? undefined : input.notificationRefs);
  return loadInboxSummary(db, user);
});
