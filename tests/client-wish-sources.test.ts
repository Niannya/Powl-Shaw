import { describe, expect, it } from "vitest";
import {
  buildBooklistWishKey,
  buildCoreadingWishKey,
  buildSalonCollectionWishKey,
  buildSalonWorkWishKey,
  dedupeWishRecords,
  pruneD94WishRecords,
  resolveWishSourceAvailability,
  type WishRecord,
} from "../apps/client/src/features/wishlist/wishSources";

function wish(input: Omit<WishRecord, "key"> & { key?: string }): WishRecord {
  const key = input.key ?? `${input.sourceKind}:${input.sourceId}`;
  return { ...input, key };
}

describe("wishlist source records", () => {
  it("keeps a booklist key stable when the list is reordered", () => {
    const first = [
      { entryId: "list-1", title: "  雪国 ", author: "川端康成" },
      { entryId: "list-2", title: "百年孤独", author: "加西亚·马尔克斯" },
    ];
    const reordered = [first[1]!, first[0]!];

    expect(buildBooklistWishKey(first[0]!.entryId, first[0]!.title, first[0]!.author)).toBe(
      buildBooklistWishKey(reordered[1]!.entryId, reordered[1]!.title, reordered[1]!.author),
    );
  });

  it("deduplicates the same source and keeps the newest timestamp", () => {
    const older = wish({
      key: buildCoreadingWishKey("book-1"),
      sourceKind: "coreading",
      sourceId: "book-1",
      bookId: "book-1",
      title: "旧标题",
      createdAt: "2026-12-25T00:00:00.000Z",
    });
    const newer = {
      ...older,
      title: "新标题",
      createdAt: "2026-12-25T01:00:00.000Z",
    };

    expect(dedupeWishRecords([older, newer])).toEqual([newer]);
  });

  it("preserves distinct records from different sources", () => {
    const items = [
      wish({
        key: buildCoreadingWishKey("shared-id"),
        sourceKind: "coreading",
        sourceId: "shared-id",
        bookId: "shared-id",
        title: "同一本书",
        createdAt: "2026-12-25T00:00:00.000Z",
      }),
      wish({
        key: buildSalonWorkWishKey("shared-id"),
        sourceKind: "salon_work",
        sourceId: "shared-id",
        workSlug: "shared-id",
        title: "同一本书",
        createdAt: "2026-12-25T00:01:00.000Z",
      }),
      wish({
        key: buildSalonCollectionWishKey("post-1"),
        sourceKind: "salon_collection",
        sourceId: "post-1",
        postId: "post-1",
        title: "一组作品",
        createdAt: "2026-12-25T00:02:00.000Z",
      }),
    ];

    const deduped = dedupeWishRecords(items);
    expect(deduped).toHaveLength(3);
    expect(deduped.map((item) => item.key)).toEqual([
      "salon_collection:post-1",
      "salon_work:shared-id",
      "coreading:shared-id",
    ]);
  });

  it("prunes D94 takedowns and denials while retaining soft-deleted and concluded sources", () => {
    const takenDown = wish({
      key: buildCoreadingWishKey("taken-down"),
      sourceKind: "coreading",
      sourceId: "taken-down",
      bookId: "taken-down",
      title: "已下架",
      createdAt: "2026-12-25T00:00:00.000Z",
    });
    const denied = {
      ...takenDown,
      key: "coreading:denied",
      sourceId: "denied",
      bookId: "denied",
    };
    const softDeleted = {
      ...takenDown,
      key: "coreading:deleted",
      sourceId: "deleted",
      bookId: "deleted",
    };
    const concluded = {
      ...takenDown,
      key: "coreading:concluded",
      sourceId: "concluded",
      bookId: "concluded",
    };
    const availability = new Map([
      [takenDown.key, "taken_down" as const],
      [denied.key, "denied" as const],
      [softDeleted.key, "deleted" as const],
      [concluded.key, "concluded" as const],
    ]);

    expect(pruneD94WishRecords([takenDown, denied, softDeleted, concluded], availability)).toEqual([
      softDeleted,
      concluded,
    ]);
  });

  it("keeps a missing source removable with a graceful fallback", () => {
    const item = wish({
      key: buildSalonWorkWishKey("gone-work"),
      sourceKind: "salon_work",
      sourceId: "gone-work",
      workSlug: "gone-work",
      title: "暂不可见的作品",
      createdAt: "2026-12-25T00:00:00.000Z",
    });

    const [resolved] = resolveWishSourceAvailability(
      [item],
      new Map([[item.key, { available: false }]]),
    );
    expect(resolved).toMatchObject({
      isAvailable: false,
      availabilityLabel: "暂时无法查看",
      canRemove: true,
    });
  });
});
