import {
  beginInstallation,
  recoverInstallations,
  type Installation,
} from "../storage/install-recovery";
import { encode, sha256 } from "../byos/journal";
import { purgeBook, purgeWorkRef, type StoragePartition, type Input, type Rows } from "../storage";
import type { PartitionContext } from "../storage/repository";
import { account, checked, type MobileClient } from "./client";

/** Paths are relative to the active account's private directory. */
export interface BookFiles {
  write(path: string, html: string): Promise<void>;
  read(path: string): Promise<string>;
  /** Recovery may repeat a removal or clean up a path that was never written. Missing files are success. */
  remove(path: string): Promise<void>;
}
interface Chapter {
  ref: string;
  chapterId?: string;
  title: string;
  version: number;
}
export interface ReadingSource {
  /** The caller supplies authorized, self-contained chapter HTML for offline use. */
  manifest(): Promise<{ title: string; chapters: Chapter[] }>;
  chapter(ref: string): Promise<{ html: string; version?: number; digest?: string }>;
}
interface ReadingBook {
  bookId: string;
  bookSlug: string;
}
export interface Entry extends Chapter {
  workSlug?: string;
  chapterSlug?: string | null;
  roundEventSlug?: string | null;
  trackSlug?: string | null;
}

async function generation(ctx: PartitionContext, id: string) {
  // A purge may have completed while a network request was in flight.
  const [row] = await ctx.db.query<{
    purges: number;
    revision: number | null;
    checkpoint: string | null;
  }>(
    `SELECT
 (SELECT count(*) FROM jobs WHERE kind IN ('purge_book','purge_work_ref')) AS purges,
 (SELECT content_revision FROM local_books WHERE id=?) AS revision,
 (SELECT checkpoint_json FROM sync_cursors WHERE stream_ref=? AND channel='powlshaw') AS checkpoint`,
    id,
    id,
  );
  return row!;
}

export async function snapshot(
  store: StoragePartition,
  id: string,
  kind: "reading_book" | "site_anthology",
  remote: string,
) {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) throw Error("Invalid book id");
  return account(store).run(async (ctx) => {
    const { db } = ctx;
    const [book] = await db.query<Rows["local_books"]>("SELECT * FROM local_books WHERE id=?", id);
    if (book && (book.source_kind !== kind || book.remote_ref !== remote))
      throw Error("Book source mismatch");
    const spine = await db.query<Rows["spine_items"]>(
      "SELECT * FROM spine_items WHERE book_id=? ORDER BY ordinal",
      id,
    );
    const assets = await db.query<Rows["assets"]>(
      "SELECT * FROM assets WHERE book_id=? AND kind='chapter_html'",
      id,
    );
    return { id, kind, remote, book, spine, assets, stamp: await generation(ctx, id) };
  });
}

type Snapshot = Awaited<ReturnType<typeof snapshot>>;
async function assertCurrent(ctx: PartitionContext, old: Snapshot) {
  const stamp = await generation(ctx, old.id);
  if (
    old.stamp.purges !== stamp.purges ||
    old.stamp.revision !== stamp.revision ||
    old.stamp.checkpoint !== stamp.checkpoint
  )
    throw Error("Book changed during sync");
}

export function recoverBookInstalls(store: StoragePartition, files: BookFiles) {
  return account(store).run((ctx) => recoverInstallations(ctx, (path) => files.remove(path)), true);
}

// Stage under fresh names. Never overwrite files referenced by the live spine.
export async function installBook(
  store: StoragePartition,
  files: BookFiles,
  old: Snapshot,
  title: string,
  revision: number,
  entries: Entry[],
  download: (
    needs: (entry: Entry) => boolean,
    save: (entry: Entry, html: string, digest?: string) => Promise<void>,
  ) => Promise<void>,
  finish: (ctx: PartitionContext) => Promise<void>,
  dirty = new Set<string>(),
) {
  const { id, kind, remote } = old;
  const previous = new Map(old.spine.map((s) => [s.href, s]));
  const assets = new Map(old.assets.map((a) => [a.id, a]));
  const ready = new Map<string, Input<"assets">>();
  const staged = new Map<string, { key: string; path: string }>();
  const refs = new Set<string>();
  let nextRow = 0;
  for (const s of old.spine) nextRow = Math.max(nextRow, s.fts_rowid);
  for (const entry of entries) {
    if (
      !entry.ref ||
      refs.has(entry.ref) ||
      !Number.isSafeInteger(entry.version) ||
      entry.version < 1
    )
      throw Error("Invalid chapter manifest");
    refs.add(entry.ref);
    const item = previous.get(entry.ref);
    const asset = item?.asset_id ? assets.get(item.asset_id) : undefined;
    if (
      asset &&
      asset.state === "ready" &&
      asset.revision === entry.version &&
      !dirty.has(entry.ref) &&
      (!entry.chapterId || !dirty.has(entry.chapterId))
    ) {
      const html = await files.read(asset.relative_path).catch(() => undefined);
      if (typeof html === "string" && (await sha256(encode(html))) === asset.digest)
        ready.set(entry.ref, asset);
    }
  }
  const retained = new Set(Array.from(ready.values(), (a) => a.id));
  const obsolete = old.assets.filter((a) => !retained.has(a.id));
  const rowIds = new Map<string, number>();
  const removed = old.spine.filter((s) => !refs.has(s.href)).map((s) => s.fts_rowid);
  for (const entry of entries) {
    if (ready.has(entry.ref)) continue;
    const key = crypto.randomUUID();
    staged.set(entry.ref, { key, path: "books/" + id + "/" + key + ".html" });
    rowIds.set(entry.ref, previous.get(entry.ref)?.fts_rowid ?? ++nextRow);
  }
  const plan: Installation = {
    staged: Array.from(staged.values(), (s) => s.path),
    obsolete: obsolete.map((a) => a.relative_path),
    ftsRowIds: [...removed, ...rowIds.values()],
  };
  const jobId = "install:" + id;
  const ctx = account(store);
  const release = beginInstallation(ctx, jobId);
  let finalized = false;
  try {
    await ctx.run(async (c) => {
      await assertCurrent(c, old);
      await c.put(
        "jobs",
        {
          id: jobId,
          kind: "import",
          root_ref: jobId,
          generation: revision,
          phase: "staging",
          checkpoint_json: JSON.stringify(plan),
        },
        true,
      );
    });
    await download(
      (entry) => !ready.has(entry.ref),
      async (entry, html, expected) => {
        if (typeof html !== "string" || ready.has(entry.ref) || !refs.has(entry.ref))
          throw Error("Unexpected chapter");
        const bytes = encode(html),
          digest = await sha256(bytes);
        if (expected !== undefined && digest !== expected) throw Error("Invalid chapter digest");
        const { key, path } = staged.get(entry.ref)!;
        await files.write(path, html);
        if ((await files.read(path)) !== html) throw Error("Incomplete chapter write");
        ready.set(entry.ref, {
          id: key,
          book_id: id,
          kind: "chapter_html",
          relative_path: path,
          size: bytes.length,
          digest,
          mime: "text/html",
          revision: entry.version,
          state: "ready",
          canonical_work_slug: entry.workSlug ?? null,
          canonical_chapter_slug: entry.chapterSlug ?? null,
        });
      },
    );
    if (ready.size !== entries.length) throw Error("Incomplete book");

    await ctx.run(async (ctx) => {
      try {
        await assertCurrent(ctx, old);
        const { db } = ctx,
          index = await ctx.index(id);
        await db.transaction(async () => {
          await ctx.put("local_books", {
            id,
            source_kind: kind,
            remote_ref: remote,
            stable_identity: remote,
            title,
            format: "html",
            content_revision: revision,
            created_at: old.book?.created_at ?? Date.now(),
            availability: "ready",
            local_file_released: 0,
          });
          // Free changed ordinals first so a swap cannot violate the unique constraint.
          const unchanged = new Set<string>();
          for (const item of old.spine) {
            const entry = entries[item.ordinal];
            if (
              entry?.ref === item.href &&
              ready.get(entry.ref)?.id === item.asset_id &&
              entry.title === item.title &&
              (entry.roundEventSlug ?? null) === item.round_event_slug &&
              (entry.trackSlug ?? null) === item.track_slug
            ) {
              unchanged.add(item.href);
            } else await db.exec("DELETE FROM spine_items WHERE id=?", item.id);
          }
          for (const asset of obsolete) await db.exec("DELETE FROM assets WHERE id=?", asset.id);
          await index.transaction(async () => {
            await index.exec("CREATE TABLE install_pending(rowid INTEGER PRIMARY KEY,body TEXT)");
            for (const row of removed)
              await index.exec("INSERT INTO install_pending(rowid) VALUES (?)", row);
            for (const [ordinal, entry] of entries.entries()) {
              if (unchanged.has(entry.ref)) continue;
              const asset = ready.get(entry.ref)!;
              const prior = previous.get(entry.ref);
              const row = prior?.fts_rowid ?? rowIds.get(entry.ref)!;
              if (!assets.has(asset.id)) {
                await ctx.put("assets", asset, true);
                const html = await files.read(asset.relative_path);
                if ((await sha256(encode(html))) !== asset.digest)
                  throw Error("Chapter changed before commit");
                await index.exec(
                  "INSERT INTO install_pending(rowid,body) VALUES (?,?)",
                  row,
                  html.replace(/<[^>]*>/g, " "),
                );
              }
              await ctx.put(
                "spine_items",
                {
                  id: prior?.id ?? crypto.randomUUID(),
                  book_id: id,
                  ordinal,
                  kind: "chapter",
                  title: entry.title,
                  href: entry.ref,
                  asset_id: asset.id,
                  fts_rowid: row,
                  content_revision: entry.version,
                  canonical_work_slug: entry.workSlug ?? null,
                  canonical_chapter_slug: entry.chapterSlug ?? null,
                  round_event_slug: entry.roundEventSlug ?? null,
                  track_slug: entry.trackSlug ?? null,
                },
                true,
              );
            }
            await finish(ctx);
            await db.exec("UPDATE jobs SET phase='committed' WHERE id=?", jobId);
          });
        });
      } finally {
        finalized = true;
        release();
        await recoverInstallations(ctx, (path) => files.remove(path));
      }
    });
  } finally {
    if (!finalized) {
      release();
      await ctx.run((c) => recoverInstallations(c, (path) => files.remove(path)), true);
    }
  }
}

type Change = {
  op: string;
  entityKind: string;
  entityRef: string;
  chapterId?: string;
  rootRef?: string | null;
  reason?: string;
  bookId?: string;
};
interface Page {
  epoch: number;
  cursor: number;
  reset: boolean;
  contentRevision: number;
  changes: Change[];
  hasMore: boolean;
}

export async function withdraw(store: StoragePartition, bookId: string, workSlug: string) {
  await purgeWorkRef(store, "work:" + workSlug, {
    reason: "D79",
    activeMembershipCount: (id) => (id === bookId ? 0 : 1),
  });
}

export async function syncReadingBook(
  store: StoragePartition,
  client: MobileClient,
  files: BookFiles,
  { bookId, bookSlug }: ReadingBook,
  source: ReadingSource,
) {
  await recoverBookInstalls(store, files);
  const old = await snapshot(store, bookId, "reading_book", "reading:" + bookSlug);
  const [saved] = await store.list("sync_cursors", { channel: "powlshaw", stream_ref: bookId });
  let cursor = saved?.seq ?? 0,
    epoch = saved?.epoch;
  let reset = !old.book || !saved;
  let metadataChanged = false;
  const dirty = new Set<string>();
  async function takedown() {
    await purgeBook(store, bookId);
    await account(store).run(({ db }) =>
      db.exec("DELETE FROM sync_cursors WHERE channel='powlshaw' AND stream_ref=?", bookId),
    );
  }
  let page: Page;
  const visited = new Set<string>();
  do {
    const position = JSON.stringify([epoch, cursor]);
    if (visited.has(position)) throw Error("Repeated reading cursor");
    visited.add(position);
    const response = await client.post("reading/sync", { bookSlug, epoch, cursor });
    if (response.status === 410) return takedown();
    if (!response.ok) {
      const failure = await response.json().catch(() => null);
      if (
        failure?.error === "taken_down" ||
        (response.status === 404 && failure?.error === "not_found")
      )
        return takedown();
    }
    page = await checked<Page>(response);
    let pageReset = page.reset || page.epoch !== epoch;
    for (const change of page.changes) {
      const reason = change.reason ?? change.op;
      if (
        reason === "taken_down" ||
        change.entityKind === "taken_down" ||
        (change.entityKind === "book" && change.op === "delete")
      )
        return takedown();
      if (reason === "D22" || reason === "D79") {
        const ref = change.rootRef ?? change.entityRef;
        if (reason === "D22") await purgeWorkRef(store, ref, { reason });
        else await withdraw(store, change.bookId ?? bookId, ref.replace(/^work:/, ""));
        // These jobs only touch site works, not this reading book.
        old.stamp.purges++;
        continue;
      }
      if (change.op === "reset") pageReset = true;
      if (change.entityKind === "book") metadataChanged = true;
      if (change.entityKind === "chapter") {
        dirty.add(change.entityRef);
        if (change.chapterId) dirty.add(change.chapterId);
      }
      // Invalidate chapter cache when shared annotations change so withdrawn bubbles never stay stale
      if (
        change.entityKind === "bubble" ||
        change.entityKind === "bubble_reply" ||
        change.entityKind === "bubble_reaction"
      ) {
        if (change.rootRef) dirty.add(change.rootRef);
        if (change.chapterId) dirty.add(change.chapterId);
      }
    }
    if (
      !Number.isSafeInteger(page.cursor) ||
      page.cursor < 0 ||
      !Number.isSafeInteger(page.epoch) ||
      page.epoch < 1 ||
      typeof page.hasMore !== "boolean" ||
      !Number.isSafeInteger(page.contentRevision) ||
      (!pageReset && (page.hasMore ? page.cursor <= cursor : page.cursor < cursor))
    )
      throw Error("Invalid reading cursor");
    // A replacement EPUB may reuse every chapter version and change only illustrations.
    reset ||= pageReset || page.contentRevision !== old.book?.content_revision;
    epoch = page.epoch;
    cursor = page.cursor;
  } while (page.hasMore);
  const checkpoint = async (ctx: PartitionContext) =>
    ctx.put("sync_cursors", {
      channel: "powlshaw",
      stream_ref: bookId,
      epoch: page.epoch,
      seq: page.cursor,
      checkpoint_json: JSON.stringify([page.epoch, page.cursor]),
    });
  if (
    !reset &&
    !metadataChanged &&
    !dirty.size &&
    old.book?.content_revision === page.contentRevision &&
    !old.book.local_file_released
  ) {
    return account(store).run(async (ctx) => {
      await assertCurrent(ctx, old);
      await checkpoint(ctx);
    });
  }
  try {
    const { title, chapters } = await source.manifest();
    if (reset) for (const chapter of chapters) dirty.add(chapter.ref);
    await installBook(
      store,
      files,
      old,
      title,
      page.contentRevision,
      chapters,
      async (needs, save) => {
        for (const chapter of chapters)
          if (needs(chapter)) {
            const result = await source.chapter(chapter.ref);
            if (result.version !== undefined && result.version !== chapter.version)
              throw Error("Stale reading chapter");
            await save(chapter, result.html, result.digest);
          }
      },
      checkpoint,
      dirty,
    );
  } catch (error) {
    if (
      (error instanceof Response && error.status === 410) ||
      (error instanceof Error && error.message === "taken_down")
    )
      return takedown();
    throw error;
  }
}
