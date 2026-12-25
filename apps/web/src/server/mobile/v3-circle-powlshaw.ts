import { createHash, randomUUID } from "node:crypto";
import {
  MOBILE_V3_ENDPOINTS,
  compositeCursorSchema,
  cacheTag,
  type MobileV3EndpointId,
  type MobileV3Request,
  type MobileErrorCodeV3,
  type CursorPageRequest,
  type CircleShareV3,
} from "@powlshaw/contracts";
import { sanitizeWorkHtml } from "../../lib/server/workskin-sandbox";
import { notificationAccess } from "../askbox/policy";
import { withWriteTransaction } from "../auth/identity";
import { getSessionActor } from "../auth/session";
import { mergePendingTagsInTransaction } from "../cache/pending-tags";
import { getDatabase, type LibsqlClient } from "../db";
import { loadInboxSummary, markInboxRead } from "../notifications/inbox";
import { normalizeAnthologySlugs } from "../queries/anthology";
import { loadAllPublicBulletins } from "../queries/home";
import { loadSalonThreadDetailView } from "../queries/salon";
import { WITHDRAWN_BUBBLE_PLACEHOLDER } from "../reading/bubbles";
import { READING_GATE_SQL, readingInteractionSql } from "../reading/permissions";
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
  ) {
    super(code);
  }
}
function fail(status: number, code: MobileErrorCodeV3, revision?: number): never {
  throw new ApiError(status, code, revision);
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

// The registry owns authentication policy, input parsing and the final strict DTO boundary.
function endpoint<I extends MobileV3EndpointId>(
  id: I,
  run: (ctx: Viewer, input: MobileV3Request<I>, request: Request) => Promise<unknown>,
) {
  const spec = MOBILE_V3_ENDPOINTS.find((entry) => entry.id === id)!;
  return async (request: Request) => {
    async function dispatch(ctx: Viewer) {
      const raw =
        spec.method === "GET" ? queryInput(request) : await request.json().catch(() => null);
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
      return failure(error instanceof ApiError ? error : new ApiError(500, "internal_error"));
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
    return withWriteTransaction(ctx.db, async (tx) => {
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
  });
}

async function page(db: DB, input: CursorPageRequest, source: string, args: Args, numeric = false) {
  const limit = input.limit ?? 30;
  const cursor = input.cursor;
  if (cursor && typeof cursor.sortKey !== (numeric ? "number" : "string"))
    fail(400, "invalid_cursor");
  const where = cursor ? "WHERE (sort_key,ref)<(?,?)" : "";
  if (cursor) args.push(cursor.sortKey, cursor.id);
  const { rows } = await db.execute({
    sql: `SELECT * FROM (${source}) ${where} ORDER BY sort_key DESC,ref DESC LIMIT ?`,
    args: [...args, limit + 1],
  });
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

async function listCards(db: DB, ids: string[], owner?: string) {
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
  if (!ids.length) return cards;
  const { rows } = await db.execute({
    sql: `SELECT l.id,l.title AS list_title,l.description,l.visibility,l.revision,i.share_id,i.recommendation,${fields}
      FROM ${liveItems} JOIN circle_book_lists l ON i.list_id=l.id AND i.user_id=l.user_id
      WHERE l.id IN (SELECT value FROM json_each(?)) AND l.deleted_at IS NULL
       AND ${owner ? "l.user_id=?" : publicList} ORDER BY l.id,i.sort_order`,
    args: owner ? [JSON.stringify(ids), owner] : [JSON.stringify(ids)],
  });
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
        sql: "SELECT id,revision FROM local_reading_shares WHERE user_id=? AND book_identity=?",
        args: [user, input.bookIdentity],
      })
    ).rows[0];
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
export const replyExcerptV3 = mutation(
  "POST circle/excerpts/reply",
  async ({ db, user }, input) => {
    await requireExcerpt(db, input.excerptRef);
    const id = randomUUID();
    await db.execute({
      sql: "INSERT INTO local_excerpt_replies(id,excerpt_id,user_id,body,created_at) VALUES(?,?,?,?,?)",
      args: [id, input.excerptRef, user, input.body, new Date().toISOString()],
    });
    return { id, revision: 1 };
  },
);
export const reactExcerptV3 = mutation(
  "POST circle/excerpts/react",
  async ({ db, user }, { excerptRef, desiredState }) => {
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

export const feedV3 = device("GET circle/feed", async ({ db, user }, input) => {
  const { rows, nextCursor } = await page(
    db,
    input,
    `SELECT f.seq sort_key,f.entity_ref ref,f.kind,f.created_at activity_at,
    m.display_name,m.quote_exact,m.note_text bubble_note,b.slug,ch.chapter_index,${excerptFields}
    FROM mobile_circle_feed f
    LEFT JOIN margin_bubbles m ON f.kind='bubble' AND m.id=f.entity_ref
    LEFT JOIN reading_chapters ch ON m.target_id=ch.id
    LEFT JOIN reading_books b ON b.id=ch.book_id
    LEFT JOIN users viewer ON viewer.id=?
    LEFT JOIN reading_enrollments enr ON enr.book_id=b.id AND enr.user_id=viewer.id
    LEFT JOIN circle_book_lists l ON f.kind='list' AND l.id=f.entity_ref
    LEFT JOIN local_reading_excerpts x ON f.kind='excerpt' AND x.id=f.entity_ref
    LEFT JOIN local_reading_shares s ON s.id=x.share_id AND s.user_id=x.user_id
    LEFT JOIN users u ON u.id=COALESCE(l.user_id,x.user_id)
    WHERE (? IS NULL OR f.kind=?) AND (
      (f.kind='bubble' AND m.target_type='book_chapter' AND m.visibility='co_reading_shared' AND m.note_text<>?
       AND (f.root_ref IS NULL OR m.target_id=f.root_ref) AND ${readingInteractionSql()})
      OR (f.kind='excerpt' AND ${visibleExcerpt} AND s.policy_mask>0 AND (f.root_ref IS NULL OR x.share_id=f.root_ref))
      OR (f.kind='list' AND ${publicList} AND ${nonempty}))`,
    [user, input.kind ?? null, input.kind ?? null, WITHDRAWN_BUBBLE_PLACEHOLDER],
    true,
  );
  const lists = await listCards(
    db,
    rows.filter((r) => r.kind === "list").map((r) => String(r.ref)),
  );
  const items = rows
    .map((row) => {
      const activity = {
        kind: row.kind,
        entityRef: row.ref,
        createdAt: row.activity_at,
        author: row.display_name || row.nickname,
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
function workCard(row: Row, names: Map<string, string[]>) {
  return {
    slug: row.slug,
    title: row.title,
    penNames: names.get(String(row.slug)) ?? ["佚名"],
    visibility: row.visibility,
    revision: row.version,
  };
}
export const catalogV3 = endpoint("GET powlshaw/library/catalog", async ({ db }, input) => {
  const args: Args = [];
  let filter = "";
  if (input.eventSlug) {
    filter += ` AND EXISTS(SELECT 1 FROM event_submissions sub JOIN events e ON e.id=sub.event_id
      JOIN events root ON root.slug=? AND root.taken_down_at IS NULL
      WHERE sub.work_id=w.id AND sub.advancement_status<>'withdrawn' AND e.taken_down_at IS NULL
      AND (e.id=root.id OR e.parent_event_id=root.id))`;
    args.push(input.eventSlug);
  }
  if (input.query) {
    filter += ` AND (instr(lower(w.title),lower(?))>0 OR EXISTS(SELECT 1 FROM work_authors wa
      JOIN authors a ON a.id=wa.author_id AND a.claimed_by_user_id IS NOT NULL
      WHERE wa.work_id=w.id AND instr(lower(a.display_name),lower(?))>0))`;
    args.push(input.query, input.query);
  }
  const { rows, nextCursor } = await page(
    db,
    input,
    `SELECT COALESCE(w.initial_published_at,w.created_at) sort_key,w.slug ref,
    w.slug,w.title,w.version,w.visibility FROM works w WHERE w.visibility='published' ${filter}`,
    args,
  );
  const visible = rows.filter((row) => isPublicWorkSlug(String(row.slug)));
  const names = await penNames(
    db,
    visible.map((row) => String(row.slug)),
  );
  return { items: visible.map((row) => workCard(row, names)), nextCursor };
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
        sql: `SELECT w.slug,w.title,w.visibility,COALESCE(c.version,w.version) version
    FROM works w LEFT JOIN work_chapters c ON c.work_id=w.id AND c.slug=? AND c.visibility='published'
    WHERE w.slug=? AND w.visibility='published' AND (w.structure_mode<>'multi_chapter' OR c.id IS NOT NULL)`,
        args: [chapterSlug, input.slug],
      })
    ).rows[0] ?? missing();
  // The workskin sanitizer strips all reserved ps-* classes. Preserve only the
  // editor's explicit spoiler span across that pass, never arbitrary attributes.
  const marker = "ws-heimu-" + randomUUID();
  const marked = view.reading.contentHtml.replace(/<span\b[^>]*>/gi, (tag) =>
    /\sdata-heimu=["']true["']|\sclass=["'](?:[^"']*\s)?ps-block-heimu(?:\s[^"']*)?["']/i.test(tag)
      ? `<span class="${marker}">`
      : tag,
  );
  const sanitizedHtml = sanitizeWorkHtml(marked, input.slug).html.replaceAll(
    `class="${marker}"`,
    'class="ps-block-heimu" data-heimu="true"',
  );
  return {
    ...workCard(row, await penNames(db, [input.slug])),
    allowBookshelf: false,
    chapterSlug,
    sanitizedHtml,
    hasHeimuSpoiler: /\bps-block-heimu\b|\[黑幕\]/u.test(sanitizedHtml),
  };
});

const collectionKind = `CASE WHEN p.channel='notes' THEN 'note' WHEN p.prefix_tag='${PERSONAL_COLLECTION_TAG}' THEN 'folio' ELSE 'thread' END`;

// Filter quote-bearing posts before pagination; do not expose a hidden source via a title.
function salonSource(user: string | null, detail = false) {
  const works = user ? "IN ('published','members_only')" : "='published'";
  const posts = user ? "IN ('public','members_only')" : "='public'";
  const snapshot = "CASE WHEN json_valid(p.source_ref_json) THEN p.source_ref_json ELSE '{}' END";
  const field = (key: string) => `json_extract(${snapshot},'$.${key}')`;
  return `SELECT p.id ref,p.is_pinned||':'||p.last_activity_at sort_key,${collectionKind} kind,p.title,
    p.display_name author,p.visibility,p.created_at,p.updated_at,NULL slug,NULL version,
    ${detail ? "p.body_markdown" : "NULL"} body
    FROM salon_posts p WHERE p.deleted_at IS NULL AND p.is_collapsed=0 AND p.channel IN ('notes','threads') AND p.visibility ${posts}
    AND (p.source_ref_json IS NULL OR json_valid(p.source_ref_json))
    AND CASE WHEN ${field("targetType")}='book_chapter' THEN
      EXISTS(SELECT 1 FROM reading_books b LEFT JOIN reading_enrollments enr ON enr.book_id=b.id AND enr.user_id=?
        WHERE ? IS NOT NULL AND (b.id=${field("bookId")} OR (${field("bookId")} IS NULL AND b.slug=${field("bookSlug")}))
        AND ${READING_GATE_SQL})
      WHEN p.source_work_id IS NOT NULL THEN EXISTS(SELECT 1 FROM works w
        WHERE w.id=p.source_work_id AND w.visibility ${works}
        AND (w.visibility='published' OR (p.visibility='members_only' AND COALESCE(${field("d22AudienceRestricted")},0)=0))
        AND (COALESCE(${field("targetType")},'')<>'work_chapter' OR EXISTS(SELECT 1 FROM work_chapters c
          WHERE c.work_id=w.id AND c.slug=${field("chapterSlug")} AND c.visibility ${works})))
      ELSE p.source_ref_json IS NULL AND COALESCE(p.prefix_tag,'')<>'摘句' END
    UNION ALL SELECT 'work:'||w.slug,w.folio_pinned||':'||COALESCE(w.initial_published_at,w.created_at),'folio',w.title,
      NULL,CASE WHEN w.visibility='published' THEN 'public' ELSE 'members_only' END,
      COALESCE(w.initial_published_at,w.created_at),NULL,w.slug,w.version,
      ${detail ? "COALESCE(NULLIF(w.subtitle_hook,''),substr(w.content_html,1,2000))" : "NULL"}
      FROM works w WHERE w.folio_listed=1 AND w.visibility ${works}`;
}
function postCard(row: Row, names: Map<string, string[]>) {
  return {
    postRef: row.ref,
    kind: row.kind,
    title: row.title || null,
    author: row.slug ? (names.get(String(row.slug))?.join("、") ?? "佚名") : row.author || "成员",
    visibility: row.visibility,
    createdAt: row.created_at,
    revision: row.version ?? revision(row),
  };
}
export const salonListV3 = endpoint("GET powlshaw/salon/list", async ({ db, user }, input) => {
  const { rows, nextCursor } = await page(
    db,
    input,
    `SELECT * FROM (${salonSource(user)}) WHERE (? IS NULL OR kind=?)`,
    [user, user, input.kind ?? null, input.kind ?? null],
  );
  const names = await penNames(
    db,
    rows.filter((r) => r.slug).map((r) => String(r.slug)),
  );
  return { items: rows.map((r) => postCard(r, names)), nextCursor };
});

async function actorFor({ db, token }: Viewer) {
  if (!token) return null;
  return (await getSessionActor(db, token, new Date(), "device")) ?? fail(401, "unauthorized");
}
export const salonDetailV3 = endpoint("GET powlshaw/salon/detail", async (ctx, input) => {
  const { db, user } = ctx;
  const row =
    (
      await db.execute({
        sql: `SELECT * FROM (${salonSource(user, true)}) WHERE ref=?`,
        args: [user, user, input.postRef],
      })
    ).rows[0] ?? missing();
  if (row.slug) {
    return {
      ...postCard(row, await penNames(db, [String(row.slug)])),
      bodyMarkdown: plainText(String(row.body)),
      replies: { items: [], nextCursor: null },
    };
  }
  const view = await loadSalonThreadDetailView(db, await actorFor(ctx), input.postRef);
  if (!view || view.item.post.isDeleted || view.item.post.isCollapsed) missing();
  const { rows, nextCursor } = await page(
    db,
    input,
    `SELECT r.id ref,r.created_at sort_key,r.parent_reply_id,r.display_name,r.content_html
    FROM salon_replies r WHERE r.post_id=?`,
    [input.postRef],
  );
  return {
    ...postCard(row, new Map()),
    author: view.item.post.displayName,
    bodyMarkdown:
      view.item.post.bodyHtml === null ? (view.item.post.quote?.quoteText ?? "") : row.body,
    replies: {
      items: rows.map((r) => ({
        replyRef: r.ref,
        parentRef: r.parent_reply_id,
        author: r.display_name || "成员",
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
    rawInput: { contentMarkdown: input.bodyMarkdown, parentReplyId: input.parentRef ?? null },
  });
  if (!result.ok) writeFailure(result.status, result.code);
  await mergePendingTagsInTransaction(
    ctx.db,
    [cacheTag.salon(), cacheTag.salon(view.item.post.channel)],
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
      AND (mb.target_type<>'book_chapter' OR EXISTS(SELECT 1 FROM reading_chapters ch
        JOIN reading_books b ON b.id=ch.book_id LEFT JOIN reading_enrollments enr ON enr.book_id=b.id AND enr.user_id=n.recipient_user_id
        WHERE ch.id=mb.target_id AND b.status<>'taken_down' AND b.deleted_at IS NULL
          AND (${READING_GATE_SQL} OR (enr.id IS NULL AND mb.user_id=n.recipient_user_id))))))`,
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
