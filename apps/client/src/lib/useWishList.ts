import { useCallback, useMemo, useRef, useState, type RefObject } from "react";
import {
  buildBooklistWishKey,
  canonicalWish,
  dedupeWishRecords,
} from "@/features/wishlist/wishSources";
import type { ClientPort } from "@/ports/client-port";
import type {
  CircleFeedEntry,
  CoReadingBookSummary,
  LibraryWorkSummary,
  SalonPostItem,
  ShelfBook,
  WishItem,
} from "@/ports/types";

type Sources = {
  lobby: readonly CoReadingBookSummary[];
  shelf: readonly ShelfBook[];
  feed: readonly CircleFeedEntry[];
  posts: readonly SalonPostItem[];
  works: readonly LibraryWorkSummary[];
};

export type WishSource =
  | { kind: "coreading"; book: CoReadingBookSummary & { shelfOnly?: boolean } }
  | { kind: "booklist"; entry: CircleFeedEntry }
  | { kind: "salon_collection"; post: SalonPostItem }
  | { kind: "salon_work"; work: { slug: string; title: string } };

function blocked(item: WishItem, denied: ReadonlySet<string>) {
  if (item.sourceKind === "coreading") {
    return (
      denied.has(`coreading:${item.bookId ?? item.sourceId}`) ||
      denied.has(`coreading:${item.sourceId}`)
    );
  }
  return item.sourceKind === "booklist" && denied.has(`booklist:${item.sourceId}`);
}

function resolveSource(item: WishItem, sources: Sources): WishSource | null {
  const { sourceKind: kind, sourceId } = item;
  switch (kind) {
    case "coreading": {
      const id = item.bookId ?? sourceId;
      const book = sources.lobby.find((entry) => entry.id === id);
      if (book) return book.status === "taken_down" ? null : { kind, book };
      // An enrolled member can still read a soft-deleted book from the shelf.
      const local = sources.shelf.find(
        (entry) =>
          entry.origin === "coreading" &&
          !entry.coReadingTakenDown &&
          (entry.coReadingBookId ?? entry.id) === id,
      );
      if (!local) return null;
      return {
        kind,
        book: {
          id,
          slug: local.coReadingSlug ?? "",
          title: local.title,
          author: local.author,
          description: local.description ?? "",
          coverUrl: local.coverUrl ?? null,
          totalChapters: local.totalChapters,
          viewerCompletedChapters: local.completedChapterKeys.length,
          viewerCurrentChapter: local.currentChapterIndex,
          offlineCached: local.offlineReady,
          enrolled: true,
          shelfOnly: true,
          status: "active",
          editionNo: "",
          enrolledCount: 0,
          bubbleCount: 0,
          essayCount: 0,
        },
      };
    }
    case "booklist": {
      const entry = sources.feed.find((post) => post.kind === "book_list" && post.id === sourceId);
      return entry?.listItems?.some(
        ({ title, author }) =>
          title.trim() && buildBooklistWishKey(entry.id, title, author) === item.key,
      )
        ? { kind, entry }
        : null;
    }
    case "salon_collection": {
      const post = sources.posts.find(
        (post) =>
          post.id === (item.postId ?? sourceId) &&
          post.kind === "folio" &&
          !post.pendingSync &&
          !post.workSlug,
      );
      return post ? { kind, post } : null;
    }
    case "salon_work": {
      const slug = item.workSlug ?? sourceId;
      const work = sources.works.find((entry) => entry.slug === slug);
      if (work) return { kind, work };
      for (const post of sources.posts) {
        if (post.pendingSync) continue;
        if (post.workSlug === slug) return { kind, work: { slug, title: post.title } };
        const linked = post.linkedWorks?.find((entry) => entry.slug === slug);
        if (linked) return { kind, work: linked };
        if (post.sourceWork?.slug === slug) return { kind, work: post.sourceWork };
      }
      return null;
    }
  }
}

export function useWishList(
  port: ClientPort,
  generation: RefObject<number>,
  changingSession: RefObject<boolean>,
  denied: RefObject<ReadonlySet<string>>,
  notify: (message: string, tone: "error") => void,
  { lobby, shelf, feed, posts, works }: Sources,
) {
  const [items, setItems] = useState<readonly WishItem[]>([]);
  const [open, setOpen] = useState(false);
  const [sourceKey, setSourceKey] = useState<string | null>(null);
  const account = useRef<{
    owner: number;
    denied: Set<string>;
    stored: readonly WishItem[];
    queue: Promise<void>;
    read: Promise<void> | null;
    loaded: boolean;
  } | null>(null);

  const resetOverlays = useCallback(() => {
    setOpen(false);
    setSourceKey(null);
  }, []);

  // Both commands return the entire partition. Serialize them so no older snapshot
  // can undo a later toggle, even when different items are changed together.
  const enqueue = useCallback(
    (change?: Parameters<ClientPort["setWish"]>[0]) => {
      const scope = account.current;
      if (!scope) return Promise.resolve();
      // Only adjacent reads share a snapshot. A write or restored source starts a new batch.
      if (!change && scope.read) return scope.read;
      const valid = () =>
        scope === account.current && scope.owner === generation.current && !changingSession.current;
      const run = async () => {
        if (!valid() || (change && blocked(change.item, scope.denied)))
          throw new Error("暂时无法查看");
        try {
          let result: readonly WishItem[];
          if (change?.action === "remove" && change.item.sourceKind === "booklist") {
            // Old and new clients may have stored the same tuple under both keys.
            const matches = scope.stored.filter(
              (item) => canonicalWish(item).key === change.item.key,
            );
            result = scope.stored;
            for (const item of matches.length ? matches : [change.item]) {
              if (!valid()) return;
              result = await port.setWish({ action: "remove", item });
            }
          } else {
            result = change ? await port.setWish(change) : await port.listWishes();
          }
          if (!valid()) return;
          scope.loaded = true;
          scope.stored = result.filter((item) => !blocked(item, scope.denied));
          const visible = dedupeWishRecords(scope.stored.map(canonicalWish));
          setItems(visible);
          if (
            change &&
            visible.some((item) => item.key === change.item.key) !== (change.action === "add")
          )
            throw new Error("想读未更新");
        } catch (error) {
          if (valid() && !(change && blocked(change.item, scope.denied)))
            notify(change ? "未能更新想读，请重试" : "未能读取想读，请重试", "error");
          throw error; // WishProvider rolls back its optimistic state.
        }
      };
      const pending = scope.queue.then(run);
      scope.read = change ? null : pending;
      const settled = () => {
        if (scope.read === pending) scope.read = null;
      };
      scope.queue = pending.then(settled, settled);
      return pending;
    },
    [changingSession, generation, notify, port],
  );

  const resetAccount = useCallback(
    (loggedIn: boolean) => {
      resetOverlays();
      setItems([]);
      account.current = loggedIn
        ? {
            owner: generation.current,
            denied: new Set(denied.current),
            stored: [],
            queue: Promise.resolve(),
            read: null,
            loaded: false,
          }
        : null;
      if (loggedIn) void enqueue().catch(() => {});
    },
    [denied, enqueue, generation, resetOverlays],
  );

  const prune = (keys: ReadonlySet<string>) => {
    const scope = account.current;
    if (!scope) return;
    for (const key of keys) scope.denied.add(key);
    scope.stored = scope.stored.filter((item) => !blocked(item, scope.denied));
    setItems((prev) => prev.filter((item) => !blocked(item, scope.denied)));
    resetOverlays();
  };

  const restore = (keys: ReadonlySet<string>) => {
    const scope = account.current;
    if (!scope) return;
    for (const key of keys) scope.denied.delete(key);
    scope.read = null;
    scope.loaded = false;
    if (!changingSession.current) void enqueue().catch(() => {});
  };

  const targets = useMemo(() => {
    const map = new Map<string, WishSource>();
    for (const item of items) {
      const source = resolveSource(item, { lobby, shelf, feed, posts, works });
      if (source) map.set(item.key, source);
    }
    return map;
  }, [items, lobby, shelf, feed, posts, works]);

  return {
    items,
    open,
    resetAccount,
    resetOverlays,
    prune,
    restore,
    onToggleWish: (item: WishItem, wished: boolean) =>
      enqueue({ item, action: wished ? "add" : "remove" }),
    show: () => {
      if (!account.current || changingSession.current) return;
      if (!account.current.loaded) void enqueue().catch(() => {});
      setOpen(true);
    },
    sourceAvailability: new Set(targets.keys()),
    source: sourceKey ? (targets.get(sourceKey) ?? null) : null,
    openSource: (item: WishItem) => {
      const scope = account.current;
      const target = targets.get(item.key);
      if (!scope || changingSession.current || !target || blocked(item, scope.denied)) return;
      setOpen(false);
      setSourceKey(item.key);
      return target.kind === "coreading" || target.kind === "booklist" ? "coreading" : "powlshaw";
    },
  };
}
