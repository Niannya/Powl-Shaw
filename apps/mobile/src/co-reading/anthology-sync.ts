import { purgeWorkRef, type StoragePartition } from "../storage";
import { account, checked, type MobileClient } from "./client";
import {
  recoverBookInstalls,
  installBook,
  snapshot,
  withdraw,
  type BookFiles,
  type Entry,
} from "./offline-sync";

type Source = { kind: "event"; slug: string } | { kind: "collection"; postId: string };
export interface Volume {
  bookId: string;
  source: Source;
}
type Visibility = "published" | "members_only";
export interface AnthologyItem {
  workSlug: string;
  roundEventSlug: string | null;
  trackSlug: string | null;
  chapterSlug: string | null;
  version: number;
  visibility?: Visibility;
  workVersion?: number;
  workVisibility?: Visibility;
}
interface Work {
  workSlug: string;
  roundEventSlug: string | null;
  trackSlug: string | null;
  title: string;
  version: number;
  visibility: Visibility;
  structureMode?: "single" | "multi_chapter";
  chapters: { chapterSlug: string; title: string; version: number; visibility: Visibility }[];
}
interface ManifestPage {
  title: string;
  works: Work[];
  nextCursor: object | null;
}
export interface PackProgress {
  phase: "manifest" | "content";
  loaded: number;
  total: number;
  message: string;
}
type Report = (progress: PackProgress) => void;
type Instruction = {
  index: number;
  action: "keep" | "update" | "remove_source" | "remove_relation" | "purge_work_ref";
  rootRef?: string;
};
interface Validation {
  sourceAvailable: boolean;
  instructions: Instruction[];
}
interface Chunk {
  index: number;
  workSlug: string;
  chapterSlug: string | null;
  version: number;
  contentHtml: string;
  nextOffset: number | null;
}
const sourceRef = (s: Source) =>
  s.kind === "event" ? "event:" + s.slug : "collection:" + s.postId;
const root = (i: AnthologyItem) =>
  "work:" + i.workSlug + (i.chapterSlug ? "#ch:" + i.chapterSlug : "");
const relation = (i: AnthologyItem) => JSON.stringify([i.workSlug, i.roundEventSlug, i.trackSlug]);
const load = (store: StoragePartition, v: Volume) =>
  snapshot(store, v.bookId, "site_anthology", sourceRef(v.source));

function ordered<T extends { index: number }>(data: T[], length: number) {
  if (!Array.isArray(data) || data.length !== length) throw Error("Incomplete anthology response");
  const rows = data.slice().sort((a, b) => a.index - b.index);
  for (const [i, row] of rows.entries())
    if (row.index !== i) throw Error("Invalid anthology response index");
  return rows;
}

async function purgeDenied(store: StoragePartition, item: AnthologyItem, ref?: string) {
  if (ref !== "work:" + item.workSlug && ref !== root(item)) throw Error("Mismatched purge target");
  await purgeWorkRef(store, ref, { reason: "D22" });
}

async function removeSource(store: StoragePartition, bookId: string) {
  const spine = await store.list("spine_items", { book_id: bookId });
  for (const work of new Set(spine.map((s) => s.canonical_work_slug)))
    if (work) await withdraw(store, bookId, work);
  await account(store).run(({ db }) =>
    db.transaction(async () => {
      await db.exec("DELETE FROM remote_cache WHERE kind='manifest' AND remote_ref=?", bookId);
      await db.exec("DELETE FROM local_books WHERE id=? AND source_kind='site_anthology'", bookId);
    }),
  );
}

async function cachedItems(
  store: StoragePartition,
  old: Awaited<ReturnType<typeof load>>,
): Promise<AnthologyItem[]> {
  const [cache] = await store.list("remote_cache", { kind: "manifest", remote_ref: old.id });
  if (cache) return JSON.parse(cache.payload_json).items;
  // A purge in another volume invalidates packaged manifests. The spine remains authoritative.
  return old.spine.map((s) => ({
    workSlug: s.canonical_work_slug!,
    chapterSlug: s.canonical_chapter_slug,
    roundEventSlug: s.round_event_slug,
    trackSlug: s.track_slug,
    version: s.content_revision,
  }));
}

/** Updates are signalled to the caller. Never promote a cached version without its body. */
export async function validateAnthology(
  store: StoragePartition,
  client: MobileClient,
  volume: Volume,
) {
  const old = await load(store, volume);
  const items = await cachedItems(store, old);
  const updates = new Set<string>();
  // Membership belongs to the round/track, not to each chapter in that round.
  const memberships = new Map<string, Set<string>>();
  for (const item of items) {
    const set = memberships.get(item.workSlug) ?? new Set<string>();
    set.add(relation(item));
    memberships.set(item.workSlug, set);
  }
  const denied = new Set<string>();
  let changed = false;
  const { bookId, source } = volume;
  let available = true;
  for (let start = 0; start < items.length; start += 8) {
    const batch = items.slice(start, start + 8);
    const result = await checked<Validation>(
      await client.post("anthology/validate", { source, items: batch }),
    );
    if (typeof result.sourceAvailable !== "boolean") throw Error("Invalid anthology validation");
    const instructions = ordered(result.instructions, batch.length);
    // D22 affects other volumes too. Handle it before any source-local cleanup.
    for (const { index, action, rootRef } of instructions) {
      if (action !== "purge_work_ref") continue;
      if (!rootRef) throw Error("Missing purge target");
      if (!denied.has(rootRef)) await purgeDenied(store, batch[index]!, rootRef);
      denied.add(rootRef);
    }
    if (
      available &&
      (!result.sourceAvailable || instructions.some((i) => i.action === "remove_source"))
    ) {
      available = false;
      await removeSource(store, bookId);
    }
    // Still check subsequent batches for D22 after source access is lost.
    if (!available) continue;
    for (const { index, action } of instructions) {
      const item = batch[index]!;
      switch (action) {
        case "purge_work_ref":
        case "remove_source":
        case "keep":
          break;
        case "remove_relation": {
          const remaining = memberships.get(item.workSlug)!;
          if (remaining.delete(relation(item))) {
            changed = true;
            if (!remaining.size) await withdraw(store, bookId, item.workSlug);
          }
          break;
        }
        case "update":
          updates.add(root(item));
          break;
        default:
          throw Error("Unknown anthology instruction");
      }
    }
  }
  if (available && (changed || denied.size)) {
    // A second round can still grant access to the very same chapter.
    const kept = items.filter(
      (i) =>
        memberships.get(i.workSlug)!.has(relation(i)) &&
        !denied.has(root(i)) &&
        !denied.has("work:" + i.workSlug),
    );
    await account(store).run((ctx) =>
      ctx.db.transaction(async () => {
        const [current] = await ctx.db.query<{ content_revision: number }>(
          "SELECT content_revision FROM local_books WHERE id=?",
          bookId,
        );
        if (!current) return;
        const live = await ctx.db.query<{ href: string }>(
          "SELECT href FROM spine_items WHERE book_id=?",
          bookId,
        );
        const refs = new Set(kept.map(root));
        if (live.length !== refs.size || live.some((s) => !refs.has(s.href)))
          throw Error("Volume changed during validation");
        for (const i of kept) {
          if (!refs.delete(root(i))) continue;
          await ctx.db.exec(
            "UPDATE spine_items SET round_event_slug=?,track_slug=? WHERE book_id=? AND href=?",
            i.roundEventSlug,
            i.trackSlug,
            bookId,
            root(i),
          );
        }
        await ctx.put("remote_cache", {
          kind: "manifest",
          remote_ref: bookId,
          root_ref: bookId,
          revision: current.content_revision,
          payload_json: JSON.stringify({ source, items: kept }),
          validated_at: Date.now(),
        });
      }),
    );
  }
  return { sourceAvailable: available, updates: available ? [...updates] : [] };
}

async function manifest(
  store: StoragePartition,
  client: MobileClient,
  { bookId, source }: Volume,
  report?: Report,
) {
  let cursor: object | null = null,
    title = "";
  const seen = new Set<string>();
  const items: AnthologyItem[] = [];
  const entries = new Map<string, Entry>();
  const memberships = new Set<string>();
  do {
    const response = await client.post("anthology/pack", { phase: "manifest", source, cursor });
    if (response.status === 404 && (await response.json()).error === "source_unavailable")
      await removeSource(store, bookId);
    const page: ManifestPage = await checked<ManifestPage>(response);
    title = page.title;
    for (const work of page.works) {
      const { workSlug, roundEventSlug, trackSlug, version, visibility } = work;
      if (!workSlug || workSlug.includes("#") || !Number.isSafeInteger(version) || version < 1)
        throw Error("Invalid anthology work");
      // The last page of a split work may repeat its header with zero chapters.
      const chapters =
        work.chapters.length || work.structureMode === "multi_chapter"
          ? work.chapters
          : [{ chapterSlug: null, title: work.title, version, visibility }];
      for (const chapter of chapters) {
        if (
          chapter.chapterSlug !== null &&
          (!chapter.chapterSlug || chapter.chapterSlug.includes("#"))
        )
          throw Error("Invalid chapter slug");
        const item = {
          workSlug,
          roundEventSlug,
          trackSlug,
          workVersion: version,
          workVisibility: visibility,
          chapterSlug: chapter.chapterSlug,
          version: chapter.version,
          visibility: chapter.visibility,
        };
        const ref = root(item),
          key = JSON.stringify([relation(item), item.chapterSlug]);
        const prior = entries.get(ref);
        if (prior && prior.version !== item.version) throw Error("Inconsistent anthology manifest");
        if (!prior) entries.set(ref, { ...item, ref, title: chapter.title });
        if (!memberships.has(key)) {
          items.push(item);
          memberships.add(key);
        }
      }
    }
    cursor = page.nextCursor;
    const key = JSON.stringify(cursor);
    if (cursor !== null && (!cursor || typeof cursor !== "object" || seen.has(key)))
      throw Error("Invalid manifest cursor");
    seen.add(key);
    report?.({
      phase: "manifest",
      loaded: entries.size,
      total: cursor ? 0 : entries.size,
      message: "正在下载目录",
    });
  } while (cursor);
  return { title, items, entries: [...entries.values()] };
}

async function content(
  store: StoragePartition,
  client: MobileClient,
  volume: Volume,
  items: AnthologyItem[],
) {
  const { source, bookId } = volume;
  const texts = items.map(() => "");
  let pending = items.map((item, position) => ({ item, position, offset: 0 }));
  while (pending.length) {
    const request = pending.map(({ item, offset }) => ({ ...item, offset }));
    const response = await client.post("anthology/pack", {
      phase: "content",
      source,
      items: request,
    });
    if (response.status === 409) {
      const body = (await response.json()) as { instructions?: Instruction[] };
      if (body.instructions) {
        for (const instruction of ordered(body.instructions, request.length)) {
          if (instruction.action === "purge_work_ref")
            await purgeDenied(store, request[instruction.index]!, instruction.rootRef);
        }
        if (body.instructions.some((i) => i.action === "remove_source"))
          await removeSource(store, bookId);
        else if (body.instructions.some((i) => i.action === "remove_relation"))
          await validateAnthology(store, client, volume);
      }
      throw Error("Anthology changed during download");
    }
    const result = await checked<{ items: Chunk[] }>(response);
    const more: typeof pending = [];
    for (const chunk of ordered(result.items, pending.length)) {
      const { item, position, offset } = pending[chunk.index]!;
      const { nextOffset, contentHtml } = chunk;
      if (
        chunk.workSlug !== item.workSlug ||
        chunk.chapterSlug !== item.chapterSlug ||
        chunk.version !== item.version ||
        typeof contentHtml !== "string"
      )
        throw Error("Mismatched anthology chapter");
      texts[position] += contentHtml;
      if (nextOffset !== null) {
        // Server offsets count Unicode scalars, not UTF-16 code units.
        if (
          !Number.isSafeInteger(nextOffset) ||
          nextOffset <= offset ||
          nextOffset !== offset + Array.from(contentHtml).length
        )
          throw Error("Invalid content offset");
        more.push({ item, position, offset: nextOffset });
      }
    }
    pending = more;
  }
  return texts;
}

export async function packAnthology(
  store: StoragePartition,
  client: MobileClient,
  files: BookFiles,
  volume: Volume,
  report?: Report,
) {
  const { bookId, source } = volume;
  await recoverBookInstalls(store, files);
  let old = await load(store, volume);
  const dirty = new Set<string>();
  if (old.book) {
    const result = await validateAnthology(store, client, volume);
    if (!result.sourceAvailable) throw Error("Anthology source unavailable");
    for (const ref of result.updates) dirty.add(ref);
    old = await load(store, volume);
  }
  const { title, entries, items } = await manifest(store, client, volume, report);
  const byRef = new Map(items.map((i) => [root(i), i]));
  const revision = (old.book?.content_revision ?? 0) + 1;
  await installBook(
    store,
    files,
    old,
    title,
    revision,
    entries,
    async (needs, save) => {
      const changed = entries.filter(needs);
      const total = entries.length;
      let loaded = total - changed.length;
      const progress = () =>
        report?.({
          phase: "content",
          loaded,
          total,
          message: "正在下载正文 " + loaded + "/" + total,
        });
      progress();
      for (let start = 0; start < changed.length; start += 8) {
        const batch = changed.slice(start, start + 8);
        const texts = await content(
          store,
          client,
          volume,
          batch.map((entry) => byRef.get(entry.ref)!),
        );
        for (const [index, entry] of batch.entries()) {
          await save(entry, texts[index]!);
          loaded++;
          progress();
        }
      }
    },
    (ctx) =>
      ctx.put("remote_cache", {
        kind: "manifest",
        remote_ref: bookId,
        root_ref: bookId,
        revision,
        payload_json: JSON.stringify({ source, items }),
        validated_at: Date.now(),
      }),
    dirty,
  );
}
