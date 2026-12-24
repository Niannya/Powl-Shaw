import { account, checked, type MobileClient } from "./client";
import type { StoragePartition, Rows } from "../storage";

type Ref = { kind: "bubble" | "excerpt"; entityRef: string };
export type CircleItem = Ref & {
  seq: number;
  rootRef: string | null;
  createdAt: string;
  author?: string;
  quote?: string;
  note?: string;
  bookId?: string | null;
  bookSlug?: string | null;
  bookTitle?: string;
  chapterIndex?: number;
};
const key = ({ kind, entityRef }: Ref) => kind + ":" + entityRef;
const ttl = 86400000;
const kind = "circle";

export function cacheCircleFeed(
  store: StoragePartition,
  items: readonly CircleItem[],
  now = Date.now(),
) {
  return account(store).run((ctx) =>
    ctx.db.transaction(async () => {
      await ctx.db.exec("DELETE FROM remote_cache WHERE kind=? AND expires_at<=?", kind, now);
      for (const item of items) {
        await ctx.db.exec(
          `INSERT INTO remote_cache(scope_key,kind,remote_ref,root_ref,revision,payload_json,expires_at,validated_at) VALUES(?,?,?,?,?,?,?,?)
ON CONFLICT(scope_key,kind,remote_ref) DO UPDATE SET revision=excluded.revision,payload_json=excluded.payload_json,root_ref=excluded.root_ref,expires_at=excluded.expires_at,validated_at=excluded.validated_at WHERE excluded.revision>=remote_cache.revision`,
          ctx.scope,
          kind,
          key(item),
          item.rootRef,
          item.seq,
          JSON.stringify(item),
          now + ttl,
          now,
        );
      }
      await ctx.db.exec(
        "DELETE FROM remote_cache WHERE kind=? AND remote_ref IN (SELECT remote_ref FROM remote_cache WHERE kind=? ORDER BY revision DESC LIMIT -1 OFFSET 100)",
        kind,
        kind,
      );
    }),
  );
}
export function readCircleCache(store: StoragePartition, now = Date.now()) {
  return account(store).run(async ({ db }) => {
    await db.exec("DELETE FROM remote_cache WHERE kind=? AND expires_at<=?", kind, now);
    const rows = await db.query<Rows["remote_cache"]>(
      "SELECT * FROM remote_cache WHERE kind=? AND expires_at>? ORDER BY revision DESC LIMIT 100",
      kind,
      now,
    );
    return rows.map((row) => JSON.parse(row.payload_json) as CircleItem);
  });
}
export async function fetchCirclePage(
  store: StoragePartition,
  client: MobileClient,
  cursor?: number,
) {
  account(store);
  const page = await checked<{ items: CircleItem[]; cursor: number | null; hasMore: boolean }>(
    await client.feed(cursor),
  );
  await cacheCircleFeed(store, page.items);
  return page;
}
export async function validateCircleCache(
  store: StoragePartition,
  client: MobileClient,
  now = Date.now(),
) {
  const items = await readCircleCache(store, now);
  if (!items.length) return [];
  const refs = items.map(({ kind, entityRef }) => ({ kind, entityRef }));
  const { valid } = await checked<{ valid: Ref[] }>(await client.post("circle/validate", { refs }));
  const keep = new Set(valid.map(key));
  await account(store).run(({ db }) =>
    db.transaction(async () => {
      for (const ref of items) {
        if (keep.has(key(ref)))
          await db.exec(
            "UPDATE remote_cache SET validated_at=? WHERE kind=? AND remote_ref=? AND revision=?",
            now,
            kind,
            key(ref),
            ref.seq,
          );
        else
          await db.exec(
            "DELETE FROM remote_cache WHERE kind=? AND remote_ref=? AND revision=?",
            kind,
            key(ref),
            ref.seq,
          );
      }
    }),
  );
  return readCircleCache(store, now);
}
