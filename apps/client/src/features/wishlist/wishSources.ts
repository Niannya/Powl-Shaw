export type WishSourceKind = "coreading" | "booklist" | "salon_collection" | "salon_work";

export interface WishRecord {
  readonly key: string;
  readonly sourceKind: WishSourceKind;
  readonly sourceId: string;
  readonly title: string;
  readonly author?: string;
  readonly workSlug?: string;
  readonly postId?: string;
  readonly bookId?: string;
  readonly createdAt: string;
}

/** Statuses are local snapshots. Resolving a status never performs I/O. */
export type WishAvailabilityStatus =
  | "available"
  | "taken_down"
  | "denied"
  | "unavailable"
  | "deleted"
  | "concluded"
  | "not_found"
  | "forbidden";

export interface WishSourceAvailability {
  readonly status?: WishAvailabilityStatus;
  readonly available?: boolean;
  readonly takenDown?: boolean;
  readonly denied?: boolean;
}

export type WishAvailabilityValue = WishAvailabilityStatus | WishSourceAvailability | boolean;

export type WishAvailabilityInput =
  | ReadonlyMap<string, WishAvailabilityValue>
  | Readonly<Record<string, WishAvailabilityValue>>
  | ReadonlySet<string>;

export interface ResolvedWishRecord extends WishRecord {
  readonly availabilityStatus: WishAvailabilityStatus;
  readonly isAvailable: boolean;
  readonly canRemove: true;
  readonly availabilityLabel?: "暂时无法查看";
}

function requiredKeyPart(name: string, value: string): string {
  const part = value.trim();
  if (!part) throw new Error(`${name} is required to build a wish key`);
  return part;
}

/** Normalize user-facing text without changing its visible value in the drawer. */
export function normalizeWishText(value: string | null | undefined): string {
  return (value ?? "").normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
}

export function buildCoreadingWishKey(bookId: string): string {
  return `coreading:${requiredKeyPart("bookId", bookId)}`;
}

export const buildCoReadingWishKey = buildCoreadingWishKey;
export const coreadingWishKey = buildCoreadingWishKey;

export function buildBooklistWishKey(entryId: string, title: string, author?: string): string {
  const normalizedTitle = normalizeWishText(title);
  if (!normalizedTitle) throw new Error("title is required to build a booklist wish key");
  const normalizedAuthor = normalizeWishText(author);
  return `booklist:v2:${JSON.stringify([requiredKeyPart("entryId", entryId), normalizedTitle, normalizedAuthor])}`;
}

// Derive the tuple from the stored fields, never by splitting a legacy key.
// The native remove operation still needs the exact key originally persisted.
export function canonicalWish(item: WishRecord): WishRecord {
  if (item.sourceKind !== "booklist" || !item.sourceId.trim() || !normalizeWishText(item.title)) {
    return item;
  }
  const key = buildBooklistWishKey(item.sourceId, item.title, item.author);
  return item.key === key ? item : { ...item, key };
}

export const buildCircleBooklistWishKey = buildBooklistWishKey;
export const booklistWishKey = buildBooklistWishKey;
export const circleBooklistWishKey = buildBooklistWishKey;

export function buildSalonCollectionWishKey(postId: string): string {
  return `salon_collection:${requiredKeyPart("postId", postId)}`;
}

export const salonCollectionWishKey = buildSalonCollectionWishKey;

export function buildSalonWorkWishKey(workSlug: string): string {
  return `salon_work:${requiredKeyPart("workSlug", workSlug)}`;
}

export const salonWorkWishKey = buildSalonWorkWishKey;

function createdAtValue(createdAt: string): number | null {
  const timestamp = Date.parse(createdAt);
  return Number.isFinite(timestamp) ? timestamp : null;
}

function compareCreatedAt(left: WishRecord, right: WishRecord): number {
  const leftTime = createdAtValue(left.createdAt);
  const rightTime = createdAtValue(right.createdAt);
  if (leftTime !== null && rightTime !== null && leftTime !== rightTime) {
    return rightTime - leftTime;
  }
  if (leftTime !== null && rightTime === null) return -1;
  if (leftTime === null && rightTime !== null) return 1;
  return right.createdAt.localeCompare(left.createdAt) || left.key.localeCompare(right.key);
}

export function sortWishRecords(items: readonly WishRecord[]): WishRecord[] {
  return [...items].sort(compareCreatedAt);
}

/** Keep the newest record for a key, then present the list newest first. */
export function dedupeWishRecords(items: readonly WishRecord[]): WishRecord[] {
  const byKey = new Map<string, WishRecord>();
  for (const item of items) {
    const current = byKey.get(item.key);
    if (!current || compareCreatedAt(item, current) < 0) byKey.set(item.key, item);
  }
  return sortWishRecords([...byKey.values()]);
}

export const dedupeWishes = dedupeWishRecords;
export const sortAndDedupeWishRecords = dedupeWishRecords;

function lookupAvailability(
  item: WishRecord,
  availability: WishAvailabilityInput | undefined,
): WishAvailabilityValue | undefined {
  if (!availability) return undefined;
  if (availability instanceof Set) {
    return availability.has(item.key) || availability.has(item.sourceId)
      ? "available"
      : "unavailable";
  }
  const keys = [item.key, `${item.sourceKind}:${item.sourceId}`, item.sourceId];
  if (availability instanceof Map) {
    for (const key of keys) {
      const value = availability.get(key);
      if (value !== undefined) return value;
    }
    return undefined;
  }
  const table = availability as Readonly<Record<string, WishAvailabilityValue>>;
  for (const key of keys) {
    const value = table[key];
    if (value !== undefined) return value;
  }
  return undefined;
}

function statusFromValue(value: WishAvailabilityValue | undefined): WishAvailabilityStatus {
  if (value === undefined || value === true) return "available";
  if (value === false) return "unavailable";
  if (typeof value === "string") return value;
  if (value.takenDown || value.status === "taken_down") return "taken_down";
  if (value.denied || value.status === "denied" || value.status === "forbidden") return "denied";
  if (value.available === false) return "unavailable";
  return value.status ?? "available";
}

function statusAllowsViewing(status: WishAvailabilityStatus): boolean {
  return status === "available" || status === "deleted" || status === "concluded";
}

/** Remove only D94 hard blocks. Ordinary soft deletion and concluded books remain. */
export function pruneD94WishRecords(
  items: readonly WishRecord[],
  availability?: WishAvailabilityInput,
): WishRecord[] {
  return items.filter((item) => {
    const status = statusFromValue(lookupAvailability(item, availability));
    return status !== "taken_down" && status !== "denied";
  });
}

export const pruneTakenDownWishes = pruneD94WishRecords;
export const pruneD94Wishes = pruneD94WishRecords;
export const pruneD94WishItems = pruneD94WishRecords;
export const pruneUnavailableWishes = pruneD94WishRecords;

/**
 * Resolve against already-loaded source snapshots. This helper never fetches a
 * source. A missing or unavailable snapshot remains removable and gets a plain
 * fallback label for the drawer.
 */
export function resolveWishSourceAvailability(
  items: readonly WishRecord[],
  availability?: WishAvailabilityInput,
): ResolvedWishRecord[] {
  return dedupeWishRecords(items).map((item) => {
    const availabilityStatus = statusFromValue(lookupAvailability(item, availability));
    const isAvailable = statusAllowsViewing(availabilityStatus);
    return {
      ...item,
      availabilityStatus,
      isAvailable,
      canRemove: true as const,
      ...(isAvailable ? {} : { availabilityLabel: "暂时无法查看" as const }),
    };
  });
}

export const resolveWishSources = resolveWishSourceAvailability;
