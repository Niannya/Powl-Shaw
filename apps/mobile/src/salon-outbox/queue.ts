import { encode, sha256 } from "../byos/journal";
import { account, type MobileClient } from "../co-reading/client";
import type { StoragePartition } from "../storage";

interface Quote {
  targetType: "work" | "work_chapter" | "book_chapter";
  slug: string;
  chapterSlug?: string | null;
  chapterIndex?: number | null;
  contentRevision: number;
  textVersion: 1;
  paragraphIndex: number;
  offsetStart: number;
  offsetEnd: number;
  quoteText: string;
}
export interface SalonDraft {
  sourceKind?: "reading_book" | "site_work" | "site_anthology" | "local" | "personal_cloud";
  authorSlug?: string | null;
  title?: string | null;
  bodyMarkdown: string;
  visibility: "public" | "members_only";
  localExcerpt?: boolean;
  quoteSource?: Quote | null;
}
function note(operationId: string, d: SalonDraft) {
  const q = d.quoteSource;
  if (d.sourceKind === "reading_book" || q?.targetType === "book_chapter")
    throw Error("共读原文不能发布到展厅");
  return {
    operationId,
    authorSlug: d.authorSlug,
    title: d.title?.trim() ?? d.title,
    bodyMarkdown: d.bodyMarkdown,
    visibility: d.visibility,
    localExcerpt:
      d.sourceKind === "local" || d.sourceKind === "personal_cloud" || d.localExcerpt === true,
    quoteSource: q
      ? {
          targetType: q.targetType,
          slug: q.slug,
          chapterSlug: q.chapterSlug,
          chapterIndex: q.chapterIndex,
          contentRevision: q.contentRevision,
          textVersion: q.textVersion,
          paragraphIndex: q.paragraphIndex,
          offsetStart: q.offsetStart,
          offsetEnd: q.offsetEnd,
          quoteText: q.quoteText,
        }
      : q,
  };
}
const digestOf = (body: ReturnType<typeof note>) =>
  sha256(encode("salon.notes:" + JSON.stringify(body)));

const recoverable = `FROM sync_outbox o JOIN drafts d ON d.id=o.entity_ref AND d.scope_key=o.scope_key
 WHERE o.channel='powlshaw' AND o.op='salon_note' AND d.kind='salon_note'
 AND o.state IN ('pending','needs_user_action')`;

type RecoverableRow = {
  operation_id: string;
  state: "pending" | "needs_user_action";
  retry_at: number | null;
  payload_json: string;
  body_json: string;
  updated_at: number;
};

export async function listRecoverableSalonDrafts(store: StoragePartition) {
  const rows = await account(store).run(({ db }) =>
    db.query<RecoverableRow>(
      `SELECT o.operation_id,o.state,o.retry_at,o.payload_json,d.body_json,d.updated_at
     ${recoverable} ORDER BY d.updated_at DESC,o.operation_id`,
    ),
  );
  return rows.map((row) => {
    const { attempts, lastStatus } = JSON.parse(row.payload_json) as {
      attempts: number;
      lastStatus?: number;
    };
    return {
      operationId: row.operation_id,
      state: row.state,
      retryAt: row.retry_at,
      attempts,
      draft: JSON.parse(row.body_json) as SalonDraft,
      updatedAt: row.updated_at,
      ...(lastStatus === undefined ? {} : { lastStatus }),
    };
  });
}

type Context = ReturnType<typeof account>;
function withDraft(
  store: StoragePartition,
  id: string,
  edit: (c: Context, draftId: string) => Promise<void>,
) {
  return account(store).run((c) =>
    c.db.transaction(async () => {
      const [row] = await c.db.query<{ id: string }>(
        `SELECT d.id ${recoverable} AND o.operation_id=?`,
        id,
      );
      if (!row) throw Error("Salon draft no longer queued");
      await edit(c, row.id);
    }),
  );
}

export function retrySalonDraft(store: StoragePartition, operationId: string) {
  return withDraft(store, operationId, async (c) => {
    await c.db.exec(
      "UPDATE sync_outbox SET state='pending',retry_at=NULL WHERE operation_id=?",
      operationId,
    );
  });
}

export function deleteSalonDraft(store: StoragePartition, operationId: string) {
  return withDraft(store, operationId, async (c, draftId) => {
    await c.db.exec("DELETE FROM sync_outbox WHERE operation_id=?", operationId);
    await c.db.exec("DELETE FROM drafts WHERE id=?", draftId);
  });
}

export async function updateSalonDraft(
  store: StoragePartition,
  operationId: string,
  nextDraft: SalonDraft,
) {
  const body = note(operationId, nextDraft);
  const original = JSON.stringify(nextDraft);
  const digest = await digestOf(body);
  const root = quoteRoot(body.quoteSource);
  return withDraft(store, operationId, async (c, draftId) => {
    await c.db.exec(
      "UPDATE drafts SET title=?,body_json=?,canonical_work_slug=?,remote_ref=?,updated_at=? WHERE id=?",
      body.title ?? null,
      original,
      body.quoteSource?.slug ?? null,
      root,
      Date.now(),
      draftId,
    );
    await c.db.exec(
      "UPDATE sync_outbox SET root_ref=?,payload_json=?,state='pending',retry_at=NULL WHERE operation_id=?",
      root ?? "salon:" + operationId,
      JSON.stringify({ digest, attempts: 0 }),
      operationId,
    );
  });
}

function quoteRoot(q: ReturnType<typeof note>["quoteSource"]) {
  return q ? "work:" + q.slug + (q.chapterSlug ? "#ch:" + q.chapterSlug : "") : null;
}

export async function queueAndFlushSalonNote(
  store: StoragePartition,
  client: MobileClient,
  draft: SalonDraft,
  online: boolean,
) {
  const id = await queueSalonNote(store, draft);
  if (online) await flushSalonOutbox(store, client);
  return id;
}

/** 联网后发布. The draft is the single durable copy of the author's unmodified input. */
export async function queueSalonNote(store: StoragePartition, draft: SalonDraft) {
  const ctx = account(store);
  const id = crypto.randomUUID();
  const body = note(id, draft);
  const q = body.quoteSource;
  const root = quoteRoot(q);
  const original = JSON.stringify(draft);
  const digest = await digestOf(body);
  await ctx.run((c) =>
    c.db.transaction(async () => {
      await c.put(
        "drafts",
        {
          id,
          kind: "salon_note",
          title: body.title ?? null,
          body_json: original,
          canonical_work_slug: q?.slug ?? null,
          remote_ref: root,
          updated_at: Date.now(),
        },
        true,
      );
      await c.put(
        "sync_outbox",
        {
          operation_id: id,
          channel: "powlshaw",
          root_ref: root ?? "salon:" + id,
          entity_ref: id,
          op: "salon_note",
          state: "pending",
          payload_json: JSON.stringify({ digest, attempts: 0 }),
        },
        true,
      );
    }),
  );
  return id;
}
export async function flushSalonOutbox(
  store: StoragePartition,
  client: MobileClient,
  now = Date.now(),
) {
  const ctx = account(store);
  const rows = await store.list("sync_outbox", {
    channel: "powlshaw",
    op: "salon_note",
    state: "pending",
  });
  for (const row of rows) {
    if (row.retry_at !== null && row.retry_at > now) continue;
    const [draft] = await store.list("drafts", { id: row.entity_ref, kind: "salon_note" });
    if (!draft) continue;
    const { digest, attempts } = JSON.parse(row.payload_json) as {
      digest: string;
      attempts: number;
    };
    const id = row.operation_id;
    const original: SalonDraft = JSON.parse(draft.body_json);
    const body = note(id, original);
    let status = 409;
    if ((await digestOf(body)) === digest) {
      try {
        const response = await client.post("salon/notes", body);
        status = response.status;
        if (status === 200 || status === 201) {
          const receipt = await response.json();
          if (receipt?.ok !== true || !receipt.postId) status = 0;
        }
      } catch {
        status = 0;
      }
    }
    await ctx.run((c) =>
      c.db.transaction(async () => {
        // A concurrent flush or D22 purge may already have removed the item.
        if (
          !(
            await c.db.query(
              "SELECT 1 FROM sync_outbox WHERE operation_id=? AND state='pending' AND payload_json=?",
              id,
              row.payload_json,
            )
          ).length
        )
          return;
        if (status === 200 || status === 201) {
          await c.put("applied_operations", {
            channel: "powlshaw",
            operation_id: id,
            digest,
            applied_at: now,
          });
          await c.db.exec(
            "UPDATE drafts SET body_json=?,updated_at=? WHERE id=? AND body_json=?",
            JSON.stringify({ ...original, state: "sent" }),
            now,
            draft.id,
            draft.body_json,
          );
          await c.db.exec("DELETE FROM sync_outbox WHERE operation_id=?", id);
        } else if (!status || status >= 500 || [401, 408, 429].includes(status)) {
          const delay = Math.min(3600000, 1000 * 2 ** Math.min(12, attempts));
          await c.db.exec(
            "UPDATE sync_outbox SET retry_at=?,payload_json=? WHERE operation_id=?",
            now + delay,
            JSON.stringify({ digest, attempts: attempts + 1, lastStatus: status }),
            id,
          );
        } else {
          await c.db.exec(
            "UPDATE sync_outbox SET state='needs_user_action',retry_at=NULL,payload_json=? WHERE operation_id=?",
            JSON.stringify({ digest, attempts: attempts + 1, lastStatus: status }),
            id,
          );
        }
      }),
    );
  }
}
