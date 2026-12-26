import { context, type DualPartitionStore, type PartitionContext } from "./repository";
import type { Rows, ScopeKey } from "./schema";

// SHA-256 (FIPS 180-4). WebCrypto's one-shot digest would require loading
// the whole book into a contiguous buffer. Keep just one slice and schedule.
const constants = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];
function rotate(x: number, n: number) {
  return (x >>> n) | (x << (32 - n));
}
export async function stableIdentity(file: Blob) {
  const state = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);
  function compress(data: DataView) {
    for (let offset = 0; offset < data.byteLength; offset += 64) {
      for (let i = 0; i < 16; i++) w[i] = data.getUint32(offset + i * 4);
      for (let i = 16; i < 64; i++) {
        const x = w[i - 15]!,
          y = w[i - 2]!;
        w[i] =
          w[i - 16]! +
          (rotate(x, 7) ^ rotate(x, 18) ^ (x >>> 3)) +
          w[i - 7]! +
          (rotate(y, 17) ^ rotate(y, 19) ^ (y >>> 10));
      }
      let a = state[0]!,
        b = state[1]!,
        c = state[2]!,
        d = state[3]!,
        e = state[4]!,
        f = state[5]!,
        g = state[6]!,
        h = state[7]!;
      for (let i = 0; i < 64; i++) {
        const t1 =
          h +
          (rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)) +
          ((e & f) ^ (~e & g)) +
          constants[i]! +
          w[i]!;
        const t2 = (rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)) + ((a & b) ^ (a & c) ^ (b & c));
        h = g;
        g = f;
        f = e;
        e = (d + t1) | 0;
        d = c;
        c = b;
        b = a;
        a = (t1 + t2) | 0;
      }
      const block = [a, b, c, d, e, f, g, h];
      for (let i = 0; i < 8; i++) state[i] = state[i]! + block[i]!;
    }
  }
  const chunk = 128 * 1024;
  let offset = 0;
  for (; offset + chunk <= file.size; offset += chunk)
    compress(new DataView(await file.slice(offset, offset + chunk).arrayBuffer()));
  const remaining = file.size - offset;
  const tail = new Uint8Array(Math.ceil((remaining + 9) / 64) * 64);
  tail.set(new Uint8Array(await file.slice(offset).arrayBuffer()));
  tail[remaining] = 0x80;
  const view = new DataView(tail.buffer);
  view.setBigUint64(tail.length - 8, BigInt(file.size) * 8n);
  compress(view);
  return (
    "sha256:" + Array.from(state, (v) => v.toString(16).padStart(8, "0")).join("") + ":" + file.size
  );
}

// Structural subset keeps this module independent of the Track 1 UI and its
// runtime imports. Extra fields survive in chapter files and metadata.
interface GoldenBook {
  id: string;
  sourceKind: Rows["local_books"]["source_kind"];
  stableIdentity: string;
  title: string;
  author: string;
  format: string;
  lastOpenedAt: number;
  chapters: readonly { id: string; title: string; paragraphs: readonly string[] }[];
}
interface Snapshot {
  revision: number;
  storageBackend: string;
  books: readonly GoldenBook[];
  prefs: object;
  marks: readonly {
    id: string;
    bookId: string;
    chapterIndex: number;
    paragraphIndex: number;
    startUtf16: number;
    endUtf16: number;
    quote: string;
    note: string;
    color: string;
    style: string;
    createdAt: number;
  }[];
  progress: Readonly<
    Record<string, { bookId: string; updatedAt: number; bookmarkedChapters: readonly number[] }>
  >;
  memos: Readonly<Record<string, string>>;
}
type Writer = (scope: ScopeKey, relativePath: string, bytes: Uint8Array) => Promise<void>;
type ResolveWork = (
  book: GoldenBook,
  ordinal: number,
) => { work: string; chapter?: string } | undefined;
async function migrateBook(
  ctx: PartitionContext,
  book: GoldenBook,
  snapshot: Snapshot,
  write: Writer,
  resolve?: ResolveWork,
) {
  const { id, chapters, ...metadata } = book;
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) throw Error("Invalid golden book ID");
  const site = book.sourceKind === "site_work";
  const workAt = (ordinal: number) =>
    resolve?.(book, ordinal) ??
    (site && book.stableIdentity.startsWith("work:")
      ? { work: book.stableIdentity.slice(5), chapter: chapters[ordinal]?.id }
      : undefined);
  const bookWork = site ? workAt(0)?.work : null;
  await ctx.put(
    "local_books",
    {
      id,
      source_kind: book.sourceKind,
      remote_ref: ctx.scope === "device" ? null : book.stableIdentity,
      stable_identity: book.stableIdentity,
      title: book.title,
      author: book.author,
      format: book.format,
      last_opened_at: book.lastOpenedAt,
      created_at: book.lastOpenedAt,
    },
    true,
  );
  await ctx.put(
    "preferences",
    {
      target_kind: "book",
      target_id: id,
      key: "golden_metadata",
      value_json: JSON.stringify(metadata),
    },
    true,
  );
  for (const [ordinal, chapter] of chapters.entries()) {
    const bytes = new TextEncoder().encode(JSON.stringify(chapter));
    const ref = workAt(ordinal);
    const link = {
      book_id: id,
      canonical_work_slug: ref?.work ?? null,
      canonical_chapter_slug: ref?.chapter ?? null,
    };
    const assetId = "golden:" + id + ":" + ordinal;
    const path = "books/" + id + "/golden-" + ordinal + ".json";
    const digest = await stableIdentity(new Blob([bytes]));
    await write(ctx.scope, path, bytes);
    await ctx.put(
      "assets",
      {
        ...link,
        id: assetId,
        kind: "chapter_html",
        relative_path: path,
        size: bytes.length,
        digest,
        mime: "application/json",
        state: "ready",
      },
      true,
    );
    await ctx.put(
      "spine_items",
      {
        ...link,
        id: assetId,
        ordinal,
        kind: "chapter",
        title: chapter.title,
        href: chapter.id,
        asset_id: assetId,
        fts_rowid: ordinal + 1,
      },
      true,
    );
  }
  const progress = snapshot.progress[id];
  if (progress) {
    await ctx.put(
      "reading_progress",
      { book_id: id, current_locator: JSON.stringify(progress), updated_at: progress.updatedAt },
      true,
    );
    for (const chapterIndex of new Set(progress.bookmarkedChapters)) {
      const ref = workAt(chapterIndex);
      await ctx.put(
        "marks",
        {
          id: "bookmark:" + id + ":" + chapterIndex,
          book_id: id,
          canonical_work_slug: ref?.work ?? null,
          canonical_chapter_slug: ref?.chapter ?? null,
          kind: "bookmark",
          locator_json: JSON.stringify({ chapterIndex }),
          updated_at: progress.updatedAt,
        },
        true,
      );
    }
  }
  for (const mark of snapshot.marks) {
    if (mark.bookId !== id) continue;
    const { quote, note, color, style, ...locator } = mark;
    const ref = workAt(mark.chapterIndex);
    await ctx.put(
      "marks",
      {
        id: mark.id,
        book_id: id,
        canonical_work_slug: ref?.work ?? null,
        canonical_chapter_slug: ref?.chapter ?? null,
        kind: note ? "note" : "highlight",
        quote,
        note,
        color,
        style,
        locator_json: JSON.stringify(locator),
        updated_at: mark.createdAt,
      },
      true,
    );
  }
  const memo = snapshot.memos[id];
  if (memo !== undefined)
    await ctx.put(
      "marks",
      {
        id: "memo:" + id,
        book_id: id,
        canonical_work_slug: bookWork ?? null,
        kind: "book_note",
        note: memo,
        updated_at: book.lastOpenedAt,
      },
      true,
    );
}

// Retry the same immutable snapshot with an idempotent file writer. Commit each
// partition's marker with its rows. Never overwrite an existing library on collision.
export async function importFromGoldenSnapshot(
  store: DualPartitionStore,
  scope: string,
  snapshot: Snapshot,
  write: Writer,
  resolve?: ResolveWork,
) {
  const ids = new Set(snapshot.books.map((b) => b.id));
  if (
    [
      ...Object.keys(snapshot.progress),
      ...Object.keys(snapshot.memos),
      ...snapshot.marks.map((m) => m.bookId),
    ].some((id) => !ids.has(id))
  )
    throw Error("Orphaned golden record");
  const account = await store.account(scope);
  for (const partition of [store.personal, account]) {
    await context(partition).run(async (ctx) => {
      const id = "migrate_golden_v1";
      const books = snapshot.books.filter(
        (book) =>
          (book.sourceKind === "local" || book.sourceKind === "personal_cloud") ===
          (ctx.scope === "device"),
      );
      const [done] = await ctx.db.query<Rows["jobs"]>("SELECT * FROM jobs WHERE id=?", id);
      if (done) {
        if (done.root_ref !== account.scope || done.generation !== snapshot.revision)
          throw Error("Golden migration source changed");
        if (done.phase === "completed") return;
      } else
        await ctx.db.transaction(async () => {
          if (ctx.scope === "device") {
            await ctx.put(
              "preferences",
              {
                target_kind: "global",
                target_id: "reader",
                key: "golden_prefs",
                value_json: JSON.stringify(snapshot.prefs),
              },
              true,
            );
          }
          for (const book of books) await migrateBook(ctx, book, snapshot, write, resolve);
          await ctx.put(
            "jobs",
            {
              id,
              kind: "migrate",
              root_ref: account.scope,
              generation: snapshot.revision,
              phase: "indexing",
              checkpoint_json: JSON.stringify({ storageBackend: snapshot.storageBackend }),
            },
            true,
          );
        });
      // Only index committed chapters. A retry must skip any intervening revocation.
      for (const book of books) {
        const items = await ctx.db.query<Rows["spine_items"]>(
          "SELECT * FROM spine_items WHERE book_id=?",
          book.id,
        );
        if (!items.length) continue;
        const index = await ctx.index(book.id);
        await index.transaction(async () => {
          for (const item of items) {
            const chapter = book.chapters[item.ordinal];
            if (
              item.id !== "golden:" + book.id + ":" + item.ordinal ||
              !chapter ||
              item.href !== chapter.id ||
              item.content_revision !== 1
            )
              continue;
            await index.exec(
              "INSERT OR REPLACE INTO fts(rowid,body) VALUES (?,?)",
              item.fts_rowid,
              chapter.paragraphs.join("\n"),
            );
          }
        });
      }
      await ctx.db.exec("UPDATE jobs SET phase='completed' WHERE id=?", id);
    });
  }
}
