import { context, type PartitionContext, type StoragePartition } from "./repository";
import type { Rows, ScopeKey } from "./schema";

type Membership = (bookId: string, workSlug: string) => number | Promise<number>;
type Withdrawal = { reason: "D79"; activeMembershipCount: Membership };
interface Target {
  scope: ScopeKey;
  kind: "purge_book" | "purge_work_ref";
  rootRef: string;
  reason: "D79" | "D22" | "taken_down";
}
interface BookPlan {
  id: string;
  destroy: boolean;
  paths: string[];
  ftsRowIds: number[];
}
export interface PurgePlan extends Target {
  affectedBooks: BookPlan[];
  ftsFiles: string[];
}
export interface PurgeHooks {
  // Synchronous in-memory fence. May run again on recovery.
  revoke(target: Target): void;
  // Paths are relative to this scope. Also remove sidecars, stale generations and
  // temporary files. Missing files must be treated as already deleted.
  quarantineDelete(plan: PurgePlan): Promise<void>;
  activeMembershipCount?: Membership;
}
type Job = Rows["jobs"];
const pending = "kind IN ('purge_book','purge_work_ref') AND phase <> 'completed'";
function workRef(ref: string) {
  const match = /^work:([^#]+)(?:#ch:([^#]+))?$/.exec(ref);
  if (!match?.[1]) throw Error("Invalid work ref");
  return { work: match[1], chapter: match[2] };
}
function selection(target: Target) {
  if (target.kind === "purge_book") return { sql: "book_id = ?", args: [target.rootRef] };
  const { work, chapter } = workRef(target.rootRef);
  return chapter
    ? { sql: "canonical_work_slug = ? AND canonical_chapter_slug = ?", args: [work, chapter] }
    : { sql: "canonical_work_slug = ?", args: [work] };
}

async function planPurge(
  ctx: PartitionContext,
  target: Target,
  count?: Membership,
): Promise<PurgePlan> {
  const { db } = ctx;
  const { sql, args } = selection(target);
  const full = target.kind === "purge_book";
  const books = full
    ? await db.query<Rows["local_books"]>("SELECT * FROM local_books WHERE id=?", target.rootRef)
    : await db.query<Rows["local_books"]>(
        `SELECT * FROM local_books WHERE id IN (
 SELECT book_id FROM spine_items WHERE ${sql} UNION SELECT book_id FROM assets WHERE ${sql}
) OR (source_kind='site_work' AND remote_ref=?)`,
        ...args,
        ...args,
        target.rootRef,
      );
  const affectedBooks: BookPlan[] = [];
  for (const book of books) {
    if (target.reason === "D79") {
      if (book.source_kind !== "site_anthology") continue;
      if (!count) throw Error("Membership check required for recovery");
      if ((await count(book.id, workRef(target.rootRef).work)) !== 0) continue;
    }
    const destroy = full || (book.source_kind === "site_work" && !workRef(target.rootRef).chapter);
    const filter = destroy ? "book_id = ?" : `book_id = ? AND (${sql})`;
    const params = destroy ? [book.id] : [book.id, ...args];
    const rows = await db.query<{ fts_rowid: number }>(
      `SELECT fts_rowid FROM spine_items WHERE ${filter}`,
      ...params,
    );
    const assets = await db.query<{ relative_path: string }>(
      `SELECT relative_path FROM assets WHERE book_id=? AND
(kind='manifest' OR (${filter}) OR id IN (SELECT asset_id FROM spine_items WHERE ${filter}))`,
      book.id,
      ...params,
      ...params,
    );
    affectedBooks.push({
      id: book.id,
      destroy,
      paths: assets.map((a) => a.relative_path),
      ftsRowIds: rows.map((r) => r.fts_rowid),
    });
  }
  return {
    ...target,
    affectedBooks,
    ftsFiles: affectedBooks.map((b) => "indexes/" + b.id + ".fts.sqlite"),
  };
}

// Drop excerpt nodes as a whole, plus inline locator/quote fields. Retain authored text.
function scrubDraft(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(scrubDraft).filter((v) => v !== undefined);
  if (!value || typeof value !== "object") return value;
  const node = value as Record<string, unknown>;
  if (["quote", "excerpt", "draft_quote", "blockquote"].includes(String(node.type ?? node.kind)))
    return undefined;
  return Object.fromEntries(
    Object.entries(node)
      .filter(
        ([key]) =>
          !/quote|excerpt|locator|^(exact|prefix|suffix|cfi|sourceText|originalText)$/i.test(key),
      )
      .map(([key, v]) => [key, scrubDraft(v)]),
  );
}

async function sanitize(ctx: PartitionContext, sql: string, args: string[], refs: Set<string>) {
  const { db } = ctx;
  const marks = await db.query<Pick<Rows["marks"], "id" | "note">>(
    `SELECT id,note FROM marks WHERE ${sql}`,
    ...args,
  );
  for (const { id, note } of marks) {
    refs.add(id);
    refs.add("mark:" + id);
    if (note?.trim())
      await db.exec(
        `UPDATE marks SET book_id=NULL,canonical_work_slug=NULL,canonical_chapter_slug=NULL,
anchor_state='detached',quote=NULL,locator_json=NULL WHERE id=?`,
        id,
      );
    else await db.exec("DELETE FROM marks WHERE id=?", id);
  }
}

async function removeReferences(
  ctx: PartitionContext,
  refs: Set<string>,
  wholeWork: string | null,
) {
  // A conflict has only an entity_ref. Capture children before deleting their root mapping.
  // Bind the set once, including for books with thousands of spine items.
  const matches = (field: string) => `(${field} IN (SELECT value FROM json_each(?1)) OR
 (instr(${field},'#ch:')>0 AND substr(${field},1,instr(${field},'#ch:')-1)=?2))`;
  const children = await ctx.db.query<{ ref: string }>(
    `
SELECT entity_ref AS ref FROM sync_outbox WHERE ${matches("root_ref")}
UNION SELECT remote_ref AS ref FROM remote_cache WHERE ${matches("root_ref")}`,
    JSON.stringify([...refs]),
    wholeWork,
  );
  for (const { ref } of children) refs.add(ref);
  const args = [JSON.stringify([...refs]), wholeWork];
  for (const [table, fields] of [
    ["remote_cache", ["root_ref", "remote_ref"]],
    ["sync_outbox", ["root_ref", "entity_ref"]],
    ["sync_conflicts", ["entity_ref"]],
    ["publications", ["book_ref", "mark_ref", "remote_ref"]],
  ] as const) {
    await ctx.db.exec(`DELETE FROM ${table} WHERE ${fields.map(matches).join(" OR ")}`, ...args);
  }
  await ctx.db.exec(
    `DELETE FROM jobs WHERE kind IN ('build_fts','import') AND ${matches("root_ref")}`,
    ...args,
  );
}

async function repairProgress(ctx: PartitionContext, id: string, removed: Rows["spine_items"][]) {
  const [progress] = await ctx.db.query<Rows["reading_progress"]>(
    "SELECT * FROM reading_progress WHERE book_id=?",
    id,
  );
  if (!progress) return;
  const tokens = new Set(removed.flatMap((s) => [s.id, s.href, s.asset_id]));
  const ordinals = new Set(removed.map((s) => s.ordinal));
  const affected = (value: unknown): boolean => {
    if (typeof value === "number") return ordinals.has(value);
    if (typeof value === "string") return tokens.has(value);
    if (!value || typeof value !== "object") return false;
    const entry = value as Record<string, unknown>;
    const work = entry.canonical_work_slug ?? entry.workSlug;
    const chapter = entry.canonical_chapter_slug ?? entry.chapterSlug;
    if (work)
      return removed.some(
        (s) => s.canonical_work_slug === work && (!chapter || s.canonical_chapter_slug === chapter),
      );
    return Object.entries(value).some(([key, v]) =>
      typeof v === "number"
        ? ["ordinal", "chapterIndex", "sourceOrdinal"].includes(key) && affected(v)
        : affected(v),
    );
  };
  const completed: unknown[] = JSON.parse(progress.completed_json);
  function locator(raw: string | null) {
    if (!raw) return null;
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      value = raw;
    }
    return affected(value) ? null : raw;
  }
  await ctx.put("reading_progress", {
    ...progress,
    current_locator: locator(progress.current_locator),
    furthest_locator: locator(progress.furthest_locator),
    completed_json: JSON.stringify(completed.filter((v) => !affected(v))),
    updated_at: Date.now(),
  });
}

async function cleanAccount(ctx: PartitionContext, plan: PurgePlan) {
  const { db } = ctx;
  const { sql, args } = selection(plan);
  const refs = new Set<string>();
  const withdrawal = plan.reason === "D79";
  if (!withdrawal) {
    refs.add(plan.rootRef);
    await sanitize(ctx, sql, args, refs);
  }
  for (const { id, destroy } of plan.affectedBooks) {
    const [book] = await db.query<Rows["local_books"]>("SELECT * FROM local_books WHERE id=?", id);
    if (!book) continue;
    const filter = destroy ? "book_id=?" : `book_id=? AND (${sql})`;
    const params = destroy ? [id] : [id, ...args];
    const removed = await db.query<Rows["spine_items"]>(
      `SELECT * FROM spine_items WHERE ${filter}`,
      ...params,
    );
    if (destroy) {
      refs.add(id);
      refs.add("book:" + id);
      if (book.remote_ref) refs.add(book.remote_ref);
      if (plan.kind === "purge_work_ref") await sanitize(ctx, "book_id=?", [id], refs);
      await db.exec("DELETE FROM preferences WHERE target_kind='book' AND target_id=?", id);
    } else {
      // The spine is the live manifest. Invalidate the packaged copy before rebuilding it.
      await db.exec("UPDATE local_books SET content_revision=content_revision+1 WHERE id=?", id);
      await db.exec(
        "DELETE FROM remote_cache WHERE kind='manifest' AND (remote_ref IN (?,?) OR root_ref IN (?,?))",
        id,
        book.remote_ref,
        id,
        book.remote_ref,
      );
      await repairProgress(ctx, id, removed);
    }
    if (!withdrawal) {
      for (const item of removed) {
        refs.add(item.id);
        if (item.asset_id) refs.add(item.asset_id);
      }
    }
    await db.exec(
      `DELETE FROM assets WHERE book_id=? AND
(kind='manifest' OR (${filter}) OR id IN (SELECT asset_id FROM spine_items WHERE ${filter}))`,
      id,
      ...params,
      ...params,
    );
    await db.exec(`DELETE FROM spine_items WHERE ${filter}`, ...params);
  }
  if (!withdrawal) {
    const target = plan.kind === "purge_work_ref" ? workRef(plan.rootRef) : null;
    const drafts = await db.query<Rows["drafts"]>("SELECT * FROM drafts");
    for (const draft of drafts) {
      const book = plan.affectedBooks.find((b) => b.id === draft.book_id);
      const explicit = draft.remote_ref?.startsWith("work:") ? workRef(draft.remote_ref) : null;
      if (!book?.destroy && !(draft.remote_ref && refs.has(draft.remote_ref))) {
        if (!target) continue;
        const slug = explicit?.work ?? draft.canonical_work_slug;
        if (slug ? slug !== target.work : !book) continue;
        if (target.chapter && explicit?.chapter && target.chapter !== explicit.chapter) continue;
      }
      let body: unknown;
      try {
        body = JSON.parse(draft.body_json);
      } catch {
        body = {};
      }
      await db.exec(
        "UPDATE drafts SET body_json=?,canonical_work_slug=NULL,remote_ref=NULL,book_id=NULL WHERE id=?",
        JSON.stringify(scrubDraft(body) ?? {}),
        draft.id,
      );
    }
    await removeReferences(ctx, refs, target && !target.chapter ? plan.rootRef : null);
  }
  for (const b of plan.affectedBooks)
    if (b.destroy) await db.exec("DELETE FROM local_books WHERE id=?", b.id);
}

async function finish(ctx: PartitionContext, job: Job, count?: Membership) {
  const { db, hooks } = ctx;
  if (!hooks) throw Error("Purge hooks required");
  const checkpoint: Target | PurgePlan = JSON.parse(job.checkpoint_json ?? "null");
  if (
    checkpoint.scope !== ctx.scope ||
    checkpoint.rootRef !== job.root_ref ||
    checkpoint.kind !== job.kind
  )
    throw Error("Invalid purge checkpoint");
  const plan =
    "affectedBooks" in checkpoint
      ? checkpoint
      : await planPurge(ctx, checkpoint, count ?? hooks.activeMembershipCount);
  if (job.phase === "blocked") {
    await db.exec("UPDATE jobs SET checkpoint_json=? WHERE id=?", JSON.stringify(plan), job.id);
    for (const book of plan.affectedBooks) {
      const index = await ctx.index(book.id);
      if (book.destroy) await index.exec("DELETE FROM fts");
      else
        for (let start = 0; start < book.ftsRowIds.length; start += 500) {
          const batch = book.ftsRowIds.slice(start, start + 500);
          await index.exec(
            `DELETE FROM fts WHERE rowid IN (${batch.map(() => "?").join(",")})`,
            ...batch,
          );
        }
    }
    await db.transaction(async () => {
      await cleanAccount(ctx, plan);
      await db.exec("UPDATE jobs SET phase='files' WHERE id=?", job.id);
    });
  } else if (job.phase !== "files") throw Error("Unknown purge phase");
  for (const book of plan.affectedBooks) await ctx.closeIndex(book.id);
  await hooks.quarantineDelete(plan);
  await db.truncate();
  const remaining = await db.query<{ book_id: string }>("SELECT DISTINCT book_id FROM spine_items");
  const retained = new Set(remaining.map((r) => r.book_id));
  for (const book of plan.affectedBooks) if (!book.destroy) retained.add(book.id);
  for (const id of retained) await (await ctx.index(id)).truncate();
  await db.exec("UPDATE jobs SET phase='completed',checkpoint_json=NULL WHERE id=?", job.id);
}

async function refreshBlocked(ctx: PartitionContext) {
  const hasPersisted =
    (await ctx.db.query(`SELECT 1 FROM jobs WHERE ${pending} LIMIT 1`)).length > 0;
  ctx.blocked = ctx.pendingPurges > 0 || hasPersisted;
}

export function resumePendingPurgeJobs(store: StoragePartition) {
  const ctx = context(store);
  ctx.pendingPurges += 1;
  ctx.blocked = true;
  return ctx.run(async () => {
    try {
      const jobs = await ctx.db.query<Job>(`SELECT * FROM jobs WHERE ${pending} ORDER BY rowid`);
      for (const job of jobs) {
        ctx.hooks?.revoke(JSON.parse(job.checkpoint_json ?? "null"));
        await finish(ctx, job);
      }
    } finally {
      ctx.pendingPurges = Math.max(0, ctx.pendingPurges - 1);
      await refreshBlocked(ctx);
    }
  }, true);
}

async function begin(store: StoragePartition, target: Target, count?: Membership) {
  const ctx = context(store);
  if (!ctx.hooks || ctx.scope === "device") throw Error("Account purge hooks required");
  ctx.pendingPurges += 1;
  ctx.blocked = true;
  let failure: { error: unknown } | undefined;
  try {
    ctx.hooks.revoke(target);
  } catch (error) {
    failure = { error };
  }
  return ctx.run(async () => {
    try {
      const job: Job = {
        id: target.kind + "_" + crypto.randomUUID(),
        scope_key: ctx.scope,
        kind: target.kind,
        root_ref: target.rootRef,
        generation: 1,
        phase: "blocked",
        checkpoint_json: JSON.stringify(target),
        retry_at: null,
      };
      await ctx.put("jobs", job, true);
      if (failure) throw failure.error;
      await finish(ctx, job, count);
    } finally {
      ctx.pendingPurges = Math.max(0, ctx.pendingPurges - 1);
      await refreshBlocked(ctx);
    }
  }, true);
}

export function purgeBook(store: StoragePartition, bookId: string) {
  return begin(store, {
    kind: "purge_book",
    scope: store.scope,
    rootRef: bookId,
    reason: "taken_down",
  });
}
export async function purgeWorkRef(
  store: StoragePartition,
  ref: string,
  options?: Withdrawal | { reason: "D22" },
) {
  const { chapter } = workRef(ref);
  if (options?.reason === "D79" && chapter) throw Error("Withdrawal is work-level");
  await begin(
    store,
    { kind: "purge_work_ref", scope: store.scope, rootRef: ref, reason: options?.reason ?? "D22" },
    options?.reason === "D79" ? options.activeMembershipCount : undefined,
  );
}
