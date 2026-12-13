/**
 * 活动/赛道/作者骨架（10 届全量合成）。
 *
 * 历史目录没有 `events_catalog.yaml`，所以届次、赛道一律从只读清单推导：
 * - 每届固定生成 1 个 `legacy-<n>` 活动；
 * - 赛道按路径中的 `奇幻组/科幻组/外场/文学组` 发现；
 * - 第 10 届无分类主赛道映射到 `literary`，外场映射到 `out_of_comp`；
 * - 无任何赛道提示的届次回退 `fantasy + scifi`。
 */
import { deterministicId, shortHash8 } from "./ids.js";
import { parseRoundCode } from "./scan.js";
import type { InventoryEntry } from "./types.js";
import type { BundleAuthor, BundleEvent, BundleEventTrack, BundleWork } from "./types.js";

export type TrackVariant = BundleEventTrack["trackVariant"];

export interface Catalog {
  readonly events: readonly BundleEvent[];
  readonly eventByEdition: ReadonlyMap<number, BundleEvent>;
  readonly eventByEditionRound: ReadonlyMap<string, BundleEvent>;
  readonly eventBySlug: ReadonlyMap<string, BundleEvent>;
  readonly eventById: ReadonlyMap<string, BundleEvent>;
  readonly tracksByEdition: ReadonlyMap<number, readonly BundleEventTrack[]>;
  readonly tracksByEvent: ReadonlyMap<string, readonly BundleEventTrack[]>;
  readonly trackById: ReadonlyMap<string, BundleEventTrack>;
}

const TRACK_ORDER: readonly TrackVariant[] = [
  "fantasy",
  "scifi",
  "literary",
  "out_of_comp",
  "special",
];

const TRACK_LABEL: Readonly<Record<TrackVariant, string>> = {
  fantasy: "奇幻组",
  scifi: "科幻组",
  literary: "文学组",
  out_of_comp: "外场",
  special: "特别活动",
};

const TRACK_HINT_TO_VARIANT: Readonly<Record<string, TrackVariant>> = {
  奇幻组: "fantasy",
  科幻组: "scifi",
  文学组: "literary",
  外场: "out_of_comp",
};

export const LEGACY_EDITORIAL_NAME = "破晓编辑室";
export const ANONYMOUS_AUTHOR_NAME = "佚名";
const OFFICIAL_OR_ANONYMOUS_AUTHOR_PATTERN = /^(?:破晓)?(?:编辑室|编辑部|官方|佚名|无名)$/u;

export function eventSlug(edition: number): string {
  return `legacy-${edition}`;
}

export function trackSlug(edition: number, variant: TrackVariant): string {
  return `legacy-${edition}-${variant}`;
}

export function buildTrack(
  edition: number,
  variant: TrackVariant,
  sortOrder: number,
): BundleEventTrack {
  const slug = trackSlug(edition, variant);
  return {
    id: deterministicId("event_track", `${edition}:${variant}`),
    slug,
    name: TRACK_LABEL[variant],
    trackVariant: variant,
    isOutOfCompBucket: variant === "out_of_comp",
    isTeaRoom: false,
    sortOrder,
  };
}

export const ROUND_CODE_BY_TITLE: Readonly<Record<string, string>> = {
  太空电梯: "hard_sf",
  白日梦: "soft_sf",
  白蚁是一种雨季: "soft_sf",
  白蚁: "soft_sf",
  五十五号海上塔: "soft_sf",
  向光而行: "soft_sf",
  青木瓜: "soft_sf",
  失恋者: "fantasy",
};

const ROUND_LABEL: Readonly<Record<string, string>> = {
  hard_sf: "硬科幻",
  soft_sf: "软科幻",
  fantasy: "奇幻",
};

export function normalizeRoundCode(value: string | null | undefined): string {
  const normalized = (value ?? "").trim();
  return normalized.length > 0 ? normalized : "main";
}

export function resolveLongReviewRoundCodes(text: string): string[] {
  const codes = new Set<string>();
  for (const [title, roundCode] of Object.entries(ROUND_CODE_BY_TITLE)) {
    if (text.includes(title)) codes.add(roundCode);
  }
  return [...codes].sort();
}

export function resolveLongReviewRoundCode(text: string): string | null {
  const codes = resolveLongReviewRoundCodes(text);
  return codes.length === 1 ? (codes[0] ?? null) : null;
}

function roundSlug(roundCode: string): string {
  const ascii = roundCode
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  return ascii.length > 0 ? ascii : shortHash8(roundCode);
}

export function buildRoundChildEvent(
  parent: BundleEvent,
  roundCode: string,
  sortOrder: number,
): BundleEvent {
  const normalizedRound = normalizeRoundCode(roundCode);
  const slug = `${parent.slug}-${roundSlug(normalizedRound)}`;
  // 子事件复用父事件轨道 slug：event_tracks 唯一键是 (event_id, slug)，跨轮次保持
  // `work.trackId` / `review.trackId` 稳定，避免同一赛道因轮次子事件被改名。
  const tracks = parent.tracks.map((track, index) => ({
    ...track,
    id: deterministicId("event_track", `${slug}:${track.slug}`),
    sortOrder: index + 1,
  }));
  return {
    id: deterministicId("event", slug),
    legacySourceId: `${parent.legacySourceId}:round:${normalizedRound}`,
    slug,
    title: `${parent.title} · ${ROUND_LABEL[normalizedRound] ?? normalizedRound}`,
    category: parent.category,
    editionNumber: parent.editionNumber,
    roundCode: normalizedRound,
    parentEventId: parent.parentEventId ?? parent.id,
    status: "archived",
    sortOrder,
    manifestoMarkdown: "",
    tracks,
  };
}

function trackHintFromSource(sourceId: string): string | null {
  if (/外场/u.test(sourceId)) return "外场";
  if (/奇幻组/u.test(sourceId)) return "奇幻组";
  if (/科幻组/u.test(sourceId)) return "科幻组";
  if (/文学组/u.test(sourceId)) return "文学组";
  return null;
}

function discoverVariants(edition: number, inventory: readonly InventoryEntry[]): TrackVariant[] {
  const found = new Set<TrackVariant>();
  for (const entry of inventory) {
    if (entry.edition !== edition) continue;
    const hint = entry.trackHint ?? trackHintFromSource(entry.sourceId);
    if (hint !== null) {
      const variant = TRACK_HINT_TO_VARIANT[hint];
      if (variant !== undefined) found.add(variant);
    }
    if (edition === 10 && /正赛/u.test(entry.sourceId)) {
      found.add("literary");
    }
    if (edition === 10 && /外场/u.test(entry.sourceId)) {
      found.add("out_of_comp");
    }
  }
  if (edition === 10) {
    found.add("literary");
    if (inventory.some((entry) => entry.edition === 10 && /外场/u.test(entry.sourceId))) {
      found.add("out_of_comp");
    }
  }
  if (found.size === 0) {
    found.add("fantasy");
    found.add("scifi");
  }
  return TRACK_ORDER.filter((variant) => found.has(variant));
}

interface ActivityDescriptor {
  readonly slug: string;
  readonly title: string;
}

/**
 * 历史活动目录没有独立赛事行；按路径中的明确活动标记拆分普通活动文集。
 * 外场仍属届次主赛，模糊的“活动”字样不触发拆分。
 */
function activityDescriptorForSource(sourceId: string, edition: number): ActivityDescriptor | null {
  const compact = sourceId.replace(/[\s　]+/gu, "");
  const seasonal =
    /(20\d{2})年?(冬季活动|冬日活动|冬活|夏季活动|夏活)/u.exec(compact) ??
    /(20\d{2})年?(冬季活动|冬日活动|冬活|夏季活动|夏活)/u.exec(sourceId);
  if (seasonal?.[1] !== undefined) {
    const year = seasonal[1];
    const winter = /冬/u.test(seasonal[2] ?? "");
    const season = winter ? "winter" : "summer";
    return {
      slug: `legacy-${edition}-${season}-${year}`,
      title: `第${edition}届破晓 · ${year}年${winter ? "冬季活动" : "夏季活动"}`,
    };
  }

  if (/友谊赛/u.test(compact)) {
    return { slug: `legacy-${edition}-friendship`, title: `第${edition}届破晓友谊赛` };
  }
  if (/写作组夏活|SCU-SFA/iu.test(compact)) {
    return {
      slug: `legacy-${edition}-writing-group-summer`,
      title: `第${edition}届破晓写作组夏活`,
    };
  }
  if (/疯狂写作实验室/u.test(compact)) {
    return { slug: `legacy-${edition}-writing-lab`, title: `第${edition}届破晓疯狂写作实验室` };
  }
  if (/人月计划/u.test(compact)) {
    return { slug: `legacy-${edition}-human-moon`, title: `第${edition}届破晓人月计划` };
  }
  if (/舒适圈破壁机/u.test(compact)) {
    return { slug: `legacy-${edition}-comfort-zone`, title: `第${edition}届破晓舒适圈破壁机` };
  }
  const fiction = /(20\d{2})年?虚构写作活动/u.exec(compact);
  if (fiction?.[1] !== undefined) {
    return {
      slug: `legacy-${edition}-fiction-${fiction[1]}`,
      title: `第${edition}届破晓 · ${fiction[1]}年虚构写作活动`,
    };
  }
  if (/中秋活动/u.test(compact)) {
    return { slug: `legacy-${edition}-mid-autumn`, title: `第${edition}届破晓中秋活动` };
  }
  return null;
}

export function buildCatalog(inventory: readonly InventoryEntry[]): Catalog {
  const editions = new Set<number>([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  for (const entry of inventory) {
    if (entry.edition !== null) editions.add(entry.edition);
  }

  const events: BundleEvent[] = [];
  const eventByEdition = new Map<number, BundleEvent>();
  const eventByEditionRound = new Map<string, BundleEvent>();
  const eventBySlug = new Map<string, BundleEvent>();
  const eventById = new Map<string, BundleEvent>();
  const tracksByEdition = new Map<number, readonly BundleEventTrack[]>();
  const tracksByEvent = new Map<string, readonly BundleEventTrack[]>();
  const trackById = new Map<string, BundleEventTrack>();

  for (const edition of [...editions].sort((a, b) => a - b)) {
    const variants = discoverVariants(edition, inventory);
    const tracks = variants.map((variant, index) => buildTrack(edition, variant, index + 1));
    for (const track of tracks) {
      trackById.set(track.slug, track);
    }
    const slug = eventSlug(edition);
    const event: BundleEvent = {
      id: deterministicId("event", slug),
      legacySourceId: slug,
      slug,
      title: `第${edition}届破晓`,
      category: "powlshaw_main",
      editionNumber: edition,
      roundCode: "main",
      parentEventId: null,
      status: "archived",
      sortOrder: edition,
      manifestoMarkdown: "",
      tracks,
    };
    events.push(event);
    eventByEdition.set(edition, event);
    eventBySlug.set(slug, event);
    eventById.set(event.id, event);
    tracksByEdition.set(edition, tracks);
    tracksByEvent.set(event.id, tracks);

    const roundCodes = [
      ...new Set(
        inventory
          .filter((entry) => entry.edition === edition)
          .map((entry) => parseRoundCode(entry.sourceId))
          .filter((roundCode): roundCode is string => roundCode !== null),
      ),
    ].sort((left, right) => left.localeCompare(right, "zh", { numeric: true }));
    if (roundCodes.length > 0) {
      for (const [index, roundCode] of roundCodes.entries()) {
        const child = buildRoundChildEvent(event, roundCode, edition * 1000 + index + 1);
        events.push(child);
        eventByEditionRound.set(`${edition}:${roundCode}`, child);
        eventBySlug.set(child.slug, child);
        eventById.set(child.id, child);
        tracksByEvent.set(child.id, child.tracks);
        for (const track of child.tracks) trackById.set(track.slug, track);
      }
    }
  }

  const activities = new Map<
    string,
    { readonly edition: number; readonly descriptor: ActivityDescriptor }
  >();
  for (const entry of inventory) {
    if (entry.edition === null) continue;
    const descriptor = activityDescriptorForSource(entry.sourceId, entry.edition);
    if (descriptor === null) continue;
    activities.set(`${entry.edition}:${descriptor.slug}`, {
      edition: entry.edition,
      descriptor,
    });
  }
  const activityCountsByEdition = new Map<number, number>();
  for (const key of [...activities.keys()].sort((left, right) =>
    left.localeCompare(right, "en", { numeric: true }),
  )) {
    const activity = activities.get(key);
    if (activity === undefined) continue;
    const { edition, descriptor } = activity;
    const index = (activityCountsByEdition.get(edition) ?? 0) + 1;
    activityCountsByEdition.set(edition, index);
    const track: BundleEventTrack = {
      id: deterministicId("event_track", `${descriptor.slug}:special`),
      slug: `${descriptor.slug}-special`,
      name: "活动文集",
      trackVariant: "special",
      isOutOfCompBucket: false,
      isTeaRoom: false,
      sortOrder: 1,
    };
    const event: BundleEvent = {
      id: deterministicId("event", descriptor.slug),
      legacySourceId: descriptor.slug,
      slug: descriptor.slug,
      title: descriptor.title,
      category: "special_event",
      editionNumber: edition,
      roundCode: "main",
      parentEventId: null,
      status: "archived",
      sortOrder: edition * 100 + index,
      manifestoMarkdown: "",
      tracks: [track],
    };
    events.push(event);
    eventBySlug.set(event.slug, event);
    eventById.set(event.id, event);
    trackById.set(track.slug, track);
    tracksByEvent.set(event.id, [track]);
  }

  events.sort(
    (left, right) => left.sortOrder - right.sortOrder || left.slug.localeCompare(right.slug, "en"),
  );
  return {
    events,
    eventByEdition,
    eventByEditionRound,
    eventBySlug,
    eventById,
    tracksByEdition,
    tracksByEvent,
    trackById,
  };
}

/**
 * 从文件名提取作品标题：优先 `《...》`；否则剥掉组别/轮次/编号/字数/版本后缀。
 */
export function extractWorkTitle(fileName: string): string {
  const stem = fileName.replace(/\.[^.]+$/u, "").trim();
  const bracket = /《([^《》]+)》/u.exec(stem);
  if (bracket?.[1] !== undefined) {
    const inner = bracket[1].trim();
    if (inner.length > 0) return inner;
  }

  let title = stem
    .replace(/^【[^】]*】\s*/u, "")
    .replace(/^\[[^\]]*\]\s*/u, "")
    .replace(/^第[一二三四五六七八九十0-9]+届/u, "")
    .replace(
      /^(?:奇幻组|科幻组|文学组|外场)?(?:第?[一二三四五六七八九十0-9]+轮|预赛|初赛|半决赛|决赛|终极对决|正赛)?(?:第[一二三四五六七八九十0-9]+组)?(?:[A-Za-z]\d{1,3})?[-—·、_\s]*/u,
      "",
    )
    .replace(/^[A-Za-z]\d{1,3}\s+/u, "")
    .replace(/【\d{2,7}】\s*$/u, "")
    .replace(/[（(]\s*\d{2,7}\s*字\s*[)）]\s*$/u, "")
    .replace(/[（(]\s*(?:终|改|修|修订|排版修正版|完)\s*[)）]\s*$/u, "")
    .replace(/\s*[(（]\d{1,2}[)）]\s*$/u, "")
    .replace(/\s*ver\d+(?:\.\d+)*\s*$/iu, "")
    .replace(/[-—_·、\s]+$/u, "")
    .trim();

  if (title.length === 0) title = stem;
  return title.length > 0 ? title : "未命名稿件";
}

/** 归一化标题，用于评议表标题 ↔ 作品文件匹配。 */
export function normalizeTitle(title: string): string {
  return title
    .replace(/^[A-Za-z]\d{1,3}\s*/u, "")
    .replace(/[\s《》〈〉【】[\]（）()·、,，。.！!？?：:；;“”‘’"'—_-]/gu, "")
    .toLowerCase();
}

/** 归一化标题的编辑距离相似度；跨届仅报告，届内需结合来源上下文才可择一。 */
export function titleSimilarity(left: string, right: string): number {
  if (left === right) return 1;
  if (left.length === 0 || right.length === 0) return 0;
  if (Math.abs(left.length - right.length) / Math.max(left.length, right.length) > 0.2) {
    return 0;
  }
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let leftIndex = 1; leftIndex <= left.length; leftIndex += 1) {
    const current = [leftIndex];
    for (let rightIndex = 1; rightIndex <= right.length; rightIndex += 1) {
      const substitution = previous[rightIndex - 1] ?? 0;
      current[rightIndex] = Math.min(
        (current[rightIndex - 1] ?? 0) + 1,
        (previous[rightIndex] ?? 0) + 1,
        substitution + (left[leftIndex - 1] === right[rightIndex - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  const distance = previous[right.length] ?? 0;
  return 1 - distance / Math.max(left.length, right.length);
}

/**
 * 尝试从 `作者-《标题》.docx` / `作者—标题.docx` 识别署名。
 * 识别不到时返回 null（调用方落 `佚名`）。
 */
export function guessAuthorName(fileName: string): string | null {
  const stem = fileName.replace(/\.[^.]+$/u, "");
  const bracketIndex = stem.indexOf("《");
  if (bracketIndex > 0) {
    const prefix = stem.slice(0, bracketIndex);
    const match = /([\p{L}·]{1,12})[-—_－]\s*$/u.exec(prefix);
    if (match?.[1] !== undefined) return match[1].trim();
  }
  const direct = /^([\p{L}·]{1,12})[-—_－](?!《)/u.exec(stem);
  if (direct?.[1] !== undefined) {
    const name = direct[1].trim();
    if (!/(组|轮|赛|届|第)/u.test(name)) return name;
  }
  return null;
}

export function buildOwnerAuthor(workSourceId: string, displayName: string): BundleAuthor {
  return {
    id: deterministicId("author", `owner:${workSourceId}`),
    legacySourceId: `owner:${workSourceId}`,
    slug: `legacy-a-${shortHash8(workSourceId)}`,
    displayName,
    isClaimable:
      displayName.trim().length > 0 &&
      !OFFICIAL_OR_ANONYMOUS_AUTHOR_PATTERN.test(displayName.trim()),
    linkVisibility: "strictly_isolated",
  };
}

export function buildOfficialAuthor(edition: number): BundleAuthor {
  return {
    id: deterministicId("author", `official:${edition}`),
    legacySourceId: `official:${edition}`,
    slug: `legacy-editorial-${edition}`,
    displayName: LEGACY_EDITORIAL_NAME,
    isClaimable: false,
    linkVisibility: "strictly_isolated",
  };
}

/** 作品、投稿与评议统一使用同一届次/活动归属。 */
export function resolveEventForSource(
  catalog: Catalog,
  edition: number,
  sourceId: string,
): BundleEvent | null {
  const main = catalog.eventByEdition.get(edition) ?? null;
  if (edition <= 0) return main;
  const descriptor = activityDescriptorForSource(sourceId, edition);
  if (descriptor === null) {
    const roundCode = parseRoundCode(sourceId);
    if (roundCode !== null) {
      return catalog.eventByEditionRound.get(`${edition}:${roundCode}`) ?? main;
    }
    return main;
  }
  return catalog.eventBySlug.get(descriptor.slug) ?? main;
}

/** 依据路径提示为作品选赛道；第 10 届 `正赛` → literary，`外场` → out_of_comp。 */
export function resolveTrackForSource(
  catalog: Catalog,
  edition: number,
  sourceId: string,
  trackHint: string | null,
): BundleEventTrack | null {
  const event = resolveEventForSource(catalog, edition, sourceId);
  const tracks =
    (event === null ? undefined : catalog.tracksByEvent.get(event.id)) ??
    catalog.tracksByEdition.get(edition) ??
    [];
  if (tracks.length === 0) return null;
  if (event?.category === "special_event") return tracks[0] ?? null;
  const hint = trackHint ?? trackHintFromSource(sourceId);
  const hintVariant = hint === null ? null : TRACK_HINT_TO_VARIANT[hint];
  if (hintVariant !== null && hintVariant !== undefined) {
    const byHint = tracks.find((track) => track.trackVariant === hintVariant);
    if (byHint) return byHint;
  }
  if (edition === 10 && /正赛/u.test(sourceId)) {
    const literary = tracks.find((track) => track.trackVariant === "literary");
    if (literary) return literary;
  }
  if (edition === 10 && /外场/u.test(sourceId)) {
    const out = tracks.find((track) => track.trackVariant === "out_of_comp");
    if (out) return out;
  }
  return tracks[0] ?? null;
}

/** 历史作品首次投稿时间：按届次派生，跨轮稳定。 */
export function editionSubmittedAt(edition: number): string {
  const year = 2016 + Math.max(1, Math.min(edition, 10));
  return `${year}-01-01T00:00:00.000Z`;
}

export function editionPublishedYearMonth(edition: number): string {
  return `${2016 + Math.max(1, Math.min(edition, 10))}-01`;
}

export type WorkLayoutPreset = BundleWork["layoutPreset"];
