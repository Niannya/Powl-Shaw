/**
 * Read-only real-time data projection for the Time Machine retro WordPress 5.8
 * archive (`/past/**`).
 *
 * - Strictly surfaces `works.visibility = 'published'` and `events.taken_down_at IS NULL`.
 * - Dynamically maps all live editions (`powlshaw_main`), special events (`special_event`),
 *   multi-round series (D91), friendship matches (`*-friendship`), exchange writing buckets,
 *   and standalone/FOLIOS public works (`未分类`) onto the 2021 WordPress category tree.
 * - Preserves V6 blind-review safety (`D48`/`D54`): unrevealed or blind-phase works hide
 *   real pen names (`safeBylines`), omit exact dates/monthly archive buckets, and use
 *   deterministic hash ordering rather than submission timestamps.
 */
import { cacheLife, cacheTag } from "next/cache";
import { connection } from "next/server";
import {
  CACHE_TAGS,
  EVENT_ACTIVITY_META,
  FOUNDED_YEAR,
  getOriginalWorkSlugs,
  isCacheTag,
  toPublicCommentDto,
  type EventRow,
  type WorkChapterRow,
  type WorkRow,
} from "@powlshaw/contracts";
import { TIME_MACHINE_COPY } from "../../config/time-machine-copy";
import type { LibsqlClient } from "../../../../../packages/db/src/client";
import { loadPublicBadgesForRows } from "../auth/public-badges.ts";
import { getDatabase } from "../db/index.ts";
import {
  bylineLabel,
  isBlindEvent,
  plainText,
  readNullableString,
  readNumber,
  readString,
  safeBylines,
  sha256Hex,
  toChapterRow,
  toCommentRow,
  toEventRow,
  toWorkRow,
} from "../works/adjacent.ts";
import { loadWorkCredits, loadWorkCreditsByWorkIds } from "../works/credits.ts";
import { isPublicWorkSlug } from "../works/ids.ts";

type RowRecord = Record<string, unknown>;

export const PAST_PAGE_SIZE = 15;
const RECENT_POSTS_LIMIT = 8;
const RECENT_COMMENTS_LIMIT = 6;
const EXCERPT_MAX_CHARS = 155;
const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp", "gif", "avif", "svg"]);

export type PastCategoryKind =
  | "main_edition"
  | "round"
  | "track"
  | "friendship"
  | "special_event"
  | "exchange_bucket"
  | "uncategorized";

export interface PastCategoryRef {
  readonly slug: string;
  readonly segments: readonly string[];
  readonly name: string;
  readonly href: string;
}

export interface PastCategoryNode extends PastCategoryRef {
  readonly kind: PastCategoryKind;
  readonly description: string | null;
  readonly count: number;
  readonly children: readonly PastCategoryNode[];
}

export interface PastPostSummary {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly byline: string;
  readonly isBlind: boolean;
  readonly publishedAt: string | null;
  readonly dateLabel: string | null;
  readonly archiveYear: number | null;
  readonly archiveMonth: number | null;
  readonly excerpt: string;
  readonly commentCount: number;
  readonly categories: readonly PastCategoryRef[];
  readonly href: string;
}

export interface PastRecentComment {
  readonly id: string;
  readonly authorName: string;
  readonly postSlug: string;
  readonly postTitle: string;
  readonly postHref: string;
  readonly excerpt: string;
  readonly dateLabel: string;
}

export interface PastArchiveMonth {
  readonly year: number;
  readonly month: number;
  readonly label: string;
  readonly count: number;
  readonly href: string;
}

export interface PastSidebarData {
  readonly categories: readonly PastCategoryNode[];
  readonly mainEditions: readonly PastCategoryNode[];
  readonly specialEvents: readonly PastCategoryNode[];
  readonly uncategorizedNode: PastCategoryNode;
  readonly recentPosts: readonly PastPostSummary[];
  readonly recentComments: readonly PastRecentComment[];
  readonly archives: readonly PastArchiveMonth[];
}

export interface PastPaginatedFeed {
  readonly posts: readonly PastPostSummary[];
  readonly page: number;
  readonly totalPages: number;
  readonly totalItems: number;
}

export interface PastCategoryView {
  readonly category: PastCategoryNode;
  readonly breadcrumbs: readonly PastCategoryRef[];
  readonly feed: PastPaginatedFeed;
}

export interface PastCommentNode {
  readonly id: string;
  readonly displayName: string;
  readonly contentHtml: string;
  readonly dateLabel: string;
  readonly replyToName: string | null;
  readonly replies: readonly PastCommentNode[];
}

export interface PastPostDetail {
  readonly slug: string;
  readonly title: string;
  readonly subtitleHook: string;
  readonly byline: string;
  readonly isBlind: boolean;
  readonly dateLabel: string | null;
  readonly structureMode: "single" | "multi_chapter";
  readonly layoutPreset: WorkRow["layout_preset"];
  readonly contentHtml: string;
  readonly chapters: readonly {
    readonly slug: string;
    readonly title: string;
    readonly href: string;
  }[];
  readonly activeChapterSlug: string | null;
  readonly activeChapterTitle: string | null;
  readonly galleryImages: readonly { readonly fileName: string; readonly src: string }[];
  readonly hasPdfSpread: boolean;
  readonly categories: readonly PastCategoryRef[];
  readonly primaryBreadcrumb: readonly PastCategoryRef[];
  readonly comments: readonly PastCommentNode[];
  readonly commentCount: number;
  readonly prevPost: {
    readonly slug: string;
    readonly title: string;
    readonly href: string;
  } | null;
  readonly nextPost: {
    readonly slug: string;
    readonly title: string;
    readonly href: string;
  } | null;
  readonly newSiteHref: string;
}

interface TrackRowLite {
  readonly id: string;
  readonly eventId: string;
  readonly slug: string;
  readonly name: string;
  readonly sortOrder: number;
}

interface SubmissionRowLite {
  readonly eventId: string;
  readonly trackId: string;
  readonly workId: string;
}

interface SnapshotWork {
  readonly summary: PastPostSummary;
  readonly sortKey: string;
  readonly primaryBreadcrumb: readonly PastCategoryRef[];
}

interface MutableCategoryNode {
  readonly slug: string;
  readonly segments: readonly string[];
  readonly name: string;
  readonly kind: PastCategoryKind;
  readonly description: string | null;
  readonly href: string;
  readonly directWorkIds: Set<string>;
  readonly children: MutableCategoryNode[];
}

interface PastSnapshot {
  readonly sidebar: PastSidebarData;
  readonly orderedPosts: readonly SnapshotWork[];
  readonly postBySlug: ReadonlyMap<string, SnapshotWork>;
  readonly postById: ReadonlyMap<string, SnapshotWork>;
  readonly nodeBySlug: ReadonlyMap<string, PastCategoryNode>;
  readonly breadcrumbsBySlug: ReadonlyMap<string, readonly PastCategoryRef[]>;
  readonly workIdsByCategorySlug: ReadonlyMap<string, ReadonlySet<string>>;
}

const CHINESE_DIGITS = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"] as const;

export function formatChineseEditionNumber(value: number): string {
  if (!Number.isInteger(value) || value <= 0) return String(value);
  if (value < 10) return CHINESE_DIGITS[value] ?? String(value);
  if (value === 10) return "十";
  if (value < 20) return `十${CHINESE_DIGITS[value - 10] ?? ""}`;
  if (value < 100) {
    const tens = Math.floor(value / 10);
    const ones = value % 10;
    return `${CHINESE_DIGITS[tens] ?? ""}十${ones === 0 ? "" : (CHINESE_DIGITS[ones] ?? "")}`;
  }
  return String(value);
}

export function formatChineseDate(iso: string | null): string | null {
  if (!iso || iso.length < 10) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})/u.exec(iso);
  if (!match) return null;
  const year = Number.parseInt(match[1] ?? "", 10);
  const month = Number.parseInt(match[2] ?? "", 10);
  const day = Number.parseInt(match[3] ?? "", 10);
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return null;
  return `${year}年${month}月${day}日`;
}

function parseYearMonth(iso: string | null): { year: number; month: number } | null {
  if (!iso || iso.length < 7) return null;
  const match = /^(\d{4})-(\d{2})/u.exec(iso);
  if (!match) return null;
  const year = Number.parseInt(match[1] ?? "", 10);
  const month = Number.parseInt(match[2] ?? "", 10);
  if (!Number.isFinite(year) || year < 2000 || month < 1 || month > 12) return null;
  return { year, month };
}

function categoryHref(segments: readonly string[]): string {
  return `/past/category/${segments.map((s) => encodeURIComponent(s)).join("/")}`;
}

function postHref(slug: string): string {
  return `/past/post/${encodeURIComponent(slug)}`;
}

function buildExcerpt(subtitleHook: string, htmlPreview: string): string {
  const fromBody = plainText(htmlPreview);
  const base = fromBody.length > 0 ? fromBody : subtitleHook.trim();
  if (base.length <= EXCERPT_MAX_CHARS) return base;
  return `${base.slice(0, EXCERPT_MAX_CHARS).trimEnd()}……`;
}

function resolveSpecialEventYear(event: EventRow): number {
  const meta = EVENT_ACTIVITY_META[event.slug];
  if (meta !== undefined) return meta.year;
  const explicit = /(?:^|\D)((?:201[7-9]|202[0-9]|203[0-9]))(?:\D|$)/u.exec(
    `${event.title} ${event.slug}`,
  );
  if (explicit?.[1]) return Number.parseInt(explicit[1], 10);
  if (event.edition_number !== null && event.edition_number >= 1) {
    return FOUNDED_YEAR + event.edition_number - 1;
  }
  const ref = event.writing_deadline_at ?? event.created_at;
  const parsed = Number.parseInt(ref.slice(0, 4), 10);
  return Number.isFinite(parsed) && parsed >= FOUNDED_YEAR ? parsed : FOUNDED_YEAR;
}

function cleanRoundLabel(event: EventRow): string {
  const stripped = event.title
    .trim()
    .replace(/^第\s*(?:\d+|[一二三四五六七八九十百]+)\s*届\s*破晓[\s·・:：-]*/u, "")
    .trim();
  if (stripped.length > 0) return stripped;
  if (event.round_code && event.round_code.trim().length > 0) return event.round_code.trim();
  return event.title.trim() || event.slug;
}

function makeMutableNode(input: {
  segments: readonly string[];
  name: string;
  kind: PastCategoryKind;
  description?: string | null;
}): MutableCategoryNode {
  return {
    slug: input.segments.join("/"),
    segments: input.segments,
    name: input.name,
    kind: input.kind,
    description: input.description ?? null,
    href: categoryHref(input.segments),
    directWorkIds: new Set<string>(),
    children: [],
  };
}

function escapeSqlLike(input: string): string {
  return input.replace(/[\\%_]/gu, (ch) => `\\${ch}`);
}

function toPastCategoryRef(
  node: Pick<PastCategoryNode, "slug" | "segments" | "name" | "href">,
): PastCategoryRef {
  return {
    slug: node.slug,
    segments: node.segments,
    name: node.name,
    href: node.href,
  };
}

async function loadPastSnapshot(
  client: LibsqlClient,
  nowIso: string = new Date().toISOString(),
): Promise<PastSnapshot> {
  const [eventsRes, tracksRes, subsRes, worksRes, commentCountsRes, recentCommentsRes] =
    await Promise.all([
      client.execute({
        sql: `SELECT * FROM events WHERE taken_down_at IS NULL ORDER BY sort_order ASC, created_at DESC, id ASC`,
        args: [],
      }),
      client.execute({
        sql: `SELECT id, event_id, slug, name, sort_order FROM event_tracks ORDER BY sort_order ASC, id ASC`,
        args: [],
      }),
      client.execute({
        sql: `SELECT es.event_id, es.track_id, es.work_id
                FROM event_submissions es
                JOIN events e ON e.id = es.event_id AND e.taken_down_at IS NULL
                JOIN works w ON w.id = es.work_id AND w.visibility = 'published'
               WHERE es.advancement_status <> 'withdrawn'
               ORDER BY es.sort_order ASC, es.initial_submitted_at ASC, es.id ASC`,
        args: [],
      }),
      client.execute({
        sql: `SELECT w.id, w.slug, w.title, w.subtitle_hook, w.structure_mode,
                     substr(w.content_html, 1, 900) AS content_preview,
                     (SELECT substr(wc.content_html, 1, 900)
                        FROM work_chapters wc
                       WHERE w.structure_mode = 'multi_chapter'
                         AND wc.work_id = w.id
                         AND wc.visibility = 'published'
                       ORDER BY wc.sort_order ASC, wc.slug ASC
                       LIMIT 1) AS first_chapter_preview,
                     w.word_count, w.layout_preset, w.visibility,
                     w.initial_published_at, w.content_updated_at, w.created_at
                FROM works w
               WHERE w.visibility = 'published'
               ORDER BY COALESCE(w.initial_published_at, w.created_at) DESC, w.id DESC`,
        args: [],
      }),
      client.execute({
        sql: `SELECT c.work_id, COUNT(*) AS cnt
                FROM comments c
                JOIN works w ON w.id = c.work_id AND w.visibility = 'published'
               WHERE c.deleted_at IS NULL
               GROUP BY c.work_id`,
        args: [],
      }),
      client.execute({
        sql: `SELECT c.id, c.work_id, c.user_id, c.author_id, c.display_name,
                     c.is_work_author_anon, c.content_html, c.created_at,
                     w.slug AS work_slug, w.title AS work_title
                FROM comments c
                JOIN works w ON w.id = c.work_id AND w.visibility = 'published'
               WHERE c.deleted_at IS NULL
               ORDER BY c.created_at DESC, c.id DESC
               LIMIT ?`,
        args: [RECENT_COMMENTS_LIMIT * 2],
      }),
    ]);

  const events = eventsRes.rows.map((row) => toEventRow(row as RowRecord));
  const eventById = new Map(events.map((event) => [event.id, event]));

  const tracksByEventId = new Map<string, TrackRowLite[]>();
  for (const row of tracksRes.rows) {
    const rec = row as RowRecord;
    const track: TrackRowLite = {
      id: readString(rec, "id"),
      eventId: readString(rec, "event_id"),
      slug: readString(rec, "slug"),
      name: readString(rec, "name"),
      sortOrder: readNumber(rec, "sort_order"),
    };
    const list = tracksByEventId.get(track.eventId);
    if (list) list.push(track);
    else tracksByEventId.set(track.eventId, [track]);
  }

  const submissions: SubmissionRowLite[] = subsRes.rows.map((row) => {
    const rec = row as RowRecord;
    return {
      eventId: readString(rec, "event_id"),
      trackId: readString(rec, "track_id"),
      workId: readString(rec, "work_id"),
    };
  });

  const commentCountByWorkId = new Map<string, number>();
  for (const row of commentCountsRes.rows) {
    const rec = row as RowRecord;
    commentCountByWorkId.set(readString(rec, "work_id"), readNumber(rec, "cnt"));
  }

  // Filter out invalid/ULID-only works if anonymous; load credits in one batch.
  const rawWorkRows: Array<{
    work: WorkRow;
    previewHtml: string;
  }> = [];
  for (const row of worksRes.rows) {
    const rec = row as RowRecord;
    const work = toWorkRow({
      ...rec,
      content_html: readString(rec, "content_preview"),
      motif_tag: "",
      folio_listed: 0,
      folio_status: "completed",
      toc_json: "[]",
      content_doc_json: null,
      sidenotes_json: "[]",
      typography_config_json: "{}",
      raw_custom_css: "",
      compiled_scoped_css: "",
      color_scheme_policy: "follow_site",
      bgm_meta_json: null,
      attachment_keys_json: "[]",
      lore_universe_id: null,
      allow_robots_index: 0,
      needs_search_reindex: 0,
      version: 1,
    });
    if (!isPublicWorkSlug(work.slug)) continue;
    const previewHtml =
      work.structure_mode === "multi_chapter"
        ? readString(rec, "first_chapter_preview") || readString(rec, "content_preview")
        : readString(rec, "content_preview");
    rawWorkRows.push({ work, previewHtml });
  }

  const workIds = rawWorkRows.map((entry) => entry.work.id);
  const creditsByWorkId = await loadWorkCreditsByWorkIds(client, workIds);
  const workById = new Map(rawWorkRows.map((entry) => [entry.work.id, entry.work]));

  // Detect works attached to any currently blind event so timestamps & ordering never leak.
  const blindEventIds = new Set(
    events.filter((event) => isBlindEvent(event, nowIso)).map((event) => event.id),
  );
  const blindWorkIds = new Set<string>();
  const subsByEventId = new Map<string, SubmissionRowLite[]>();
  const subsByEventTrack = new Map<string, Set<string>>();
  for (const sub of submissions) {
    if (!workById.has(sub.workId)) continue;
    if (blindEventIds.has(sub.eventId)) blindWorkIds.add(sub.workId);
    const list = subsByEventId.get(sub.eventId);
    if (list) list.push(sub);
    else subsByEventId.set(sub.eventId, [sub]);
    const trackKey = `${sub.eventId}:${sub.trackId}`;
    const set = subsByEventTrack.get(trackKey) ?? new Set<string>();
    set.add(sub.workId);
    subsByEventTrack.set(trackKey, set);
  }

  // Build hierarchical WordPress-style category tree.
  const rootNodes: MutableCategoryNode[] = [];
  const mainRootNodes: MutableCategoryNode[] = [];
  const specialRootNodes: MutableCategoryNode[] = [];

  // 1. Main editions (`powlshaw_main`)
  const mainEvents = events.filter((event) => event.category === "powlshaw_main");
  const mainByEdition = new Map<number, EventRow[]>();
  const unnumberedMains: EventRow[] = [];
  for (const event of mainEvents) {
    if (event.edition_number !== null && event.edition_number >= 1) {
      const list = mainByEdition.get(event.edition_number);
      if (list) list.push(event);
      else mainByEdition.set(event.edition_number, [event]);
    } else {
      unnumberedMains.push(event);
    }
  }

  // Attach `*-friendship` special events onto their matching main edition.
  const attachedFriendshipEventIds = new Set<string>();
  const friendshipByEdition = new Map<number, EventRow[]>();
  for (const event of events) {
    if (event.category !== "special_event") continue;
    if (!/-friendship$/u.test(event.slug)) continue;
    if (event.edition_number === null || !mainByEdition.has(event.edition_number)) continue;
    attachedFriendshipEventIds.add(event.id);
    const list = friendshipByEdition.get(event.edition_number);
    if (list) list.push(event);
    else friendshipByEdition.set(event.edition_number, [event]);
  }

  const attachTracksUnder = (
    parent: MutableCategoryNode,
    event: EventRow,
    prefixSegments: readonly string[],
  ): void => {
    const tracks = tracksByEventId.get(event.id) ?? [];
    if (tracks.length === 0) {
      for (const sub of subsByEventId.get(event.id) ?? []) {
        parent.directWorkIds.add(sub.workId);
      }
      return;
    }
    const usedSlugs = new Set<string>();
    for (const track of tracks) {
      const rawSeg = track.slug.trim() || track.id;
      const seg = usedSlugs.has(rawSeg) ? `${rawSeg}-${track.id.slice(0, 6)}` : rawSeg;
      usedSlugs.add(seg);
      const trackNode = makeMutableNode({
        segments: [...prefixSegments, seg],
        name: track.name.trim() || track.slug,
        kind: "track",
      });
      for (const workId of subsByEventTrack.get(`${event.id}:${track.id}`) ?? []) {
        trackNode.directWorkIds.add(workId);
      }
      parent.children.push(trackNode);
    }
    // Capture any submission whose track_id was somehow missing from track list
    for (const sub of subsByEventId.get(event.id) ?? []) {
      const hasTrack = tracks.some((t) => t.id === sub.trackId);
      if (!hasTrack) parent.directWorkIds.add(sub.workId);
    }
  };

  const editionNumbers = [...mainByEdition.keys()].sort((a, b) => b - a);
  for (const editionNumber of editionNumbers) {
    const edEvents = mainByEdition.get(editionNumber) ?? [];
    const rootSegments = [`powlshaw-${editionNumber}`];
    const editionNode = makeMutableNode({
      segments: rootSegments,
      name: `第${formatChineseEditionNumber(editionNumber)}届“破晓”征文`,
      kind: "main_edition",
    });

    if (edEvents.length === 1) {
      const sole = edEvents[0]!;
      attachTracksUnder(editionNode, sole, rootSegments);
    } else {
      // Multi-round edition: separate round rows from an empty parent shell if present.
      const roundEvents = edEvents
        .filter((ev) => {
          const isContainerOnly =
            ev.parent_event_id === null &&
            (ev.round_code === null || ev.round_code.trim() === "") &&
            (subsByEventId.get(ev.id)?.length ?? 0) === 0 &&
            edEvents.some((peer) => peer.parent_event_id === ev.id);
          return !isContainerOnly;
        })
        .sort(
          (a, b) =>
            a.sort_order - b.sort_order ||
            a.created_at.localeCompare(b.created_at) ||
            a.slug.localeCompare(b.slug),
        );
      for (const roundEvent of roundEvents) {
        const roundSegments = [...rootSegments, roundEvent.slug];
        const roundNode = makeMutableNode({
          segments: roundSegments,
          name: cleanRoundLabel(roundEvent),
          kind: "round",
        });
        attachTracksUnder(roundNode, roundEvent, roundSegments);
        editionNode.children.push(roundNode);
      }
    }

    const friendships = friendshipByEdition.get(editionNumber) ?? [];
    if (friendships.length > 0) {
      const friendNode = makeMutableNode({
        segments: [...rootSegments, "friendship"],
        name: TIME_MACHINE_COPY.taxonomy.friendshipLabel,
        kind: "friendship",
      });
      for (const fEvent of friendships) {
        for (const sub of subsByEventId.get(fEvent.id) ?? []) {
          friendNode.directWorkIds.add(sub.workId);
        }
      }
      editionNode.children.push(friendNode);
    }

    mainRootNodes.push(editionNode);
    rootNodes.push(editionNode);
  }

  // Unnumbered main events (if any)
  for (const event of unnumberedMains.sort((a, b) => b.created_at.localeCompare(a.created_at))) {
    const segs = [`powlshaw-${event.slug}`];
    const node = makeMutableNode({
      segments: segs,
      name: event.title.trim() || event.slug,
      kind: "main_edition",
    });
    attachTracksUnder(node, event, segs);
    mainRootNodes.push(node);
    rootNodes.push(node);
  }

  // 2. Special events (`special_event`, excluding attached friendship events & D91 child rounds)
  const specialEvents = events.filter(
    (event) => event.category === "special_event" && !attachedFriendshipEventIds.has(event.id),
  );
  const specialChildrenByParent = new Map<string, EventRow[]>();
  const specialRoots: EventRow[] = [];
  for (const event of specialEvents) {
    if (event.parent_event_id && eventById.has(event.parent_event_id)) {
      const list = specialChildrenByParent.get(event.parent_event_id);
      if (list) list.push(event);
      else specialChildrenByParent.set(event.parent_event_id, [event]);
    } else {
      specialRoots.push(event);
    }
  }

  specialRoots.sort(
    (a, b) =>
      resolveSpecialEventYear(b) - resolveSpecialEventYear(a) ||
      b.created_at.localeCompare(a.created_at) ||
      a.sort_order - b.sort_order ||
      a.slug.localeCompare(b.slug),
  );

  for (const event of specialRoots) {
    const segs = [`event-${event.slug}`];
    const rootNode = makeMutableNode({
      segments: segs,
      name: event.title.trim() || event.slug,
      kind: "special_event",
    });
    const childRounds = (specialChildrenByParent.get(event.id) ?? []).sort(
      (a, b) =>
        a.sort_order - b.sort_order ||
        a.created_at.localeCompare(b.created_at) ||
        a.slug.localeCompare(b.slug),
    );

    if (childRounds.length > 0) {
      // Direct works on parent (if any) stay on parent
      for (const sub of subsByEventId.get(event.id) ?? []) {
        rootNode.directWorkIds.add(sub.workId);
      }
      for (const roundEvent of childRounds) {
        const roundSegs = [...segs, roundEvent.slug];
        const roundNode = makeMutableNode({
          segments: roundSegs,
          name: cleanRoundLabel(roundEvent),
          kind: "round",
        });
        const roundTracks = tracksByEventId.get(roundEvent.id) ?? [];
        if (roundTracks.length > 1) {
          attachTracksUnder(roundNode, roundEvent, roundSegs);
        } else {
          for (const sub of subsByEventId.get(roundEvent.id) ?? []) {
            roundNode.directWorkIds.add(sub.workId);
          }
        }
        rootNode.children.push(roundNode);
      }
    } else {
      const originalSlugSet = new Set(getOriginalWorkSlugs(event.slug));
      const eventSubs = subsByEventId.get(event.id) ?? [];
      const eventTracks = tracksByEventId.get(event.id) ?? [];
      if (originalSlugSet.size > 0 && eventSubs.length > 0) {
        const originalsNode = makeMutableNode({
          segments: [...segs, "originals"],
          name: TIME_MACHINE_COPY.taxonomy.originalsBucketLabel,
          kind: "exchange_bucket",
        });
        const draftsNode = makeMutableNode({
          segments: [...segs, "drafts"],
          name: TIME_MACHINE_COPY.taxonomy.draftsBucketLabel,
          kind: "exchange_bucket",
        });
        for (const sub of eventSubs) {
          const w = workById.get(sub.workId);
          if (w && originalSlugSet.has(w.slug)) {
            originalsNode.directWorkIds.add(sub.workId);
          } else {
            draftsNode.directWorkIds.add(sub.workId);
          }
        }
        if (originalsNode.directWorkIds.size > 0 && draftsNode.directWorkIds.size > 0) {
          rootNode.children.push(originalsNode, draftsNode);
        } else {
          for (const sub of eventSubs) rootNode.directWorkIds.add(sub.workId);
        }
      } else if (eventTracks.length > 1) {
        attachTracksUnder(rootNode, event, segs);
      } else {
        for (const sub of eventSubs) rootNode.directWorkIds.add(sub.workId);
      }
    }

    specialRootNodes.push(rootNode);
    rootNodes.push(rootNode);
  }

  // Collect all work IDs assigned to at least one event category.
  const categorizedWorkIds = new Set<string>();
  const collectWorkIds = (node: MutableCategoryNode): Set<string> => {
    const combined = new Set<string>(node.directWorkIds);
    for (const id of node.directWorkIds) categorizedWorkIds.add(id);
    for (const child of node.children) {
      for (const id of collectWorkIds(child)) {
        combined.add(id);
      }
    }
    return combined;
  };
  for (const root of rootNodes) {
    collectWorkIds(root);
  }

  // 3. Uncategorized (`未分类`): all published works without an active public event submission.
  const uncategorizedMutable = makeMutableNode({
    segments: ["uncategorized"],
    name: TIME_MACHINE_COPY.taxonomy.uncategorizedLabel,
    kind: "uncategorized",
    description: null,
  });
  for (const { work } of rawWorkRows) {
    if (!categorizedWorkIds.has(work.id)) {
      uncategorizedMutable.directWorkIds.add(work.id);
    }
  }
  rootNodes.push(uncategorizedMutable);

  // Finalize immutable tree + indexes + work-to-category maps.
  const nodeBySlug = new Map<string, PastCategoryNode>();
  const breadcrumbsBySlug = new Map<string, readonly PastCategoryRef[]>();
  const workIdsByCategorySlug = new Map<string, ReadonlySet<string>>();
  const workCategoryRefs = new Map<string, PastCategoryRef[]>();
  const workPrimaryBreadcrumb = new Map<string, readonly PastCategoryRef[]>();

  const finalizeNode = (
    node: MutableCategoryNode,
    ancestors: readonly PastCategoryRef[],
  ): { immutable: PastCategoryNode; subtreeWorkIds: Set<string> } => {
    const selfRef: PastCategoryRef = {
      slug: node.slug,
      segments: node.segments,
      name: node.name,
      href: node.href,
    };
    const chain = [...ancestors, selfRef];
    const subtreeWorkIds = new Set<string>(node.directWorkIds);
    const finalizedChildren: PastCategoryNode[] = [];
    for (const child of node.children) {
      const res = finalizeNode(child, chain);
      finalizedChildren.push(res.immutable);
      for (const wid of res.subtreeWorkIds) subtreeWorkIds.add(wid);
    }
    const immutable: PastCategoryNode = {
      slug: node.slug,
      segments: node.segments,
      name: node.name,
      kind: node.kind,
      description: node.description,
      href: node.href,
      count: subtreeWorkIds.size,
      children: finalizedChildren,
    };
    nodeBySlug.set(immutable.slug, immutable);
    breadcrumbsBySlug.set(immutable.slug, chain);
    workIdsByCategorySlug.set(immutable.slug, subtreeWorkIds);

    for (const wid of node.directWorkIds) {
      const refs = workCategoryRefs.get(wid) ?? [];
      for (const crumb of chain) {
        if (!refs.some((existing) => existing.slug === crumb.slug)) {
          refs.push(crumb);
        }
      }
      workCategoryRefs.set(wid, refs);
      if (!workPrimaryBreadcrumb.has(wid)) {
        workPrimaryBreadcrumb.set(wid, chain);
      }
    }

    return { immutable, subtreeWorkIds };
  };

  const finalizedRoots = rootNodes.map((root) => finalizeNode(root, []).immutable);
  const finalizedMain = mainRootNodes.map((root) => nodeBySlug.get(root.slug)!);
  const finalizedSpecial = specialRootNodes.map((root) => nodeBySlug.get(root.slug)!);
  const finalizedUncategorized = nodeBySlug.get("uncategorized")!;

  // Project summaries with strict blind safety and build monthly archive buckets.
  const archiveCounts = new Map<string, { year: number; month: number; count: number }>();
  const orderedPosts: SnapshotWork[] = [];

  for (const { work, previewHtml } of rawWorkRows) {
    const credits = creditsByWorkId.get(work.id) ?? [];
    const bylines = safeBylines(work, credits);
    const isBlind = bylines.kind === "anonymous" || blindWorkIds.has(work.id);
    const byline = bylineLabel(bylines);
    const rawTimestamp = work.initial_published_at ?? work.created_at;
    const publishedAt = isBlind ? null : rawTimestamp;
    const dateLabel = isBlind ? null : formatChineseDate(rawTimestamp);
    const ym = isBlind ? null : parseYearMonth(rawTimestamp);
    if (ym) {
      const key = `${ym.year}-${String(ym.month).padStart(2, "0")}`;
      const existing = archiveCounts.get(key);
      if (existing) existing.count += 1;
      else archiveCounts.set(key, { year: ym.year, month: ym.month, count: 1 });
    }
    const categories = workCategoryRefs.get(work.id) ?? [toPastCategoryRef(finalizedUncategorized)];
    const primaryBreadcrumb = workPrimaryBreadcrumb.get(work.id) ?? [
      toPastCategoryRef(finalizedUncategorized),
    ];
    const summary: PastPostSummary = {
      id: work.id,
      slug: work.slug,
      title: work.title,
      byline,
      isBlind,
      publishedAt,
      dateLabel,
      archiveYear: ym?.year ?? null,
      archiveMonth: ym?.month ?? null,
      excerpt: buildExcerpt(work.subtitle_hook, previewHtml),
      commentCount: commentCountByWorkId.get(work.id) ?? 0,
      categories,
      href: postHref(work.slug),
    };
    // Blind works never sort by submission timestamp; place them with deterministic hash key.
    const sortKey = isBlind
      ? `0000-00-00:${sha256Hex(`past:${work.id}`)}`
      : `${rawTimestamp}:${work.id}`;
    orderedPosts.push({ summary, sortKey, primaryBreadcrumb });
  }

  orderedPosts.sort((a, b) => (a.sortKey < b.sortKey ? 1 : a.sortKey > b.sortKey ? -1 : 0));

  const postBySlug = new Map<string, SnapshotWork>();
  const postById = new Map<string, SnapshotWork>();
  for (const item of orderedPosts) {
    postBySlug.set(item.summary.slug, item);
    postById.set(item.summary.id, item);
  }

  const archives: PastArchiveMonth[] = [...archiveCounts.values()]
    .sort((a, b) => b.year - a.year || b.month - a.month)
    .map(({ year, month, count }) => ({
      year,
      month,
      label: `${year}年${month}月`,
      count,
      href: `/past/archive/${year}/${String(month).padStart(2, "0")}`,
    }));

  // Project recent public comments with live D80 account nicknames where applicable.
  const rawRecentComments = recentCommentsRes.rows
    .map((row) => {
      const rec = row as RowRecord;
      return {
        id: readString(rec, "id"),
        workId: readString(rec, "work_id"),
        userId: readNullableString(rec, "user_id"),
        authorId: readNullableString(rec, "author_id"),
        displayName: readString(rec, "display_name"),
        isWorkAuthorAnon: readNumber(rec, "is_work_author_anon") === 1,
        contentHtml: readString(rec, "content_html"),
        createdAt: readString(rec, "created_at"),
        workSlug: readString(rec, "work_slug"),
        workTitle: readString(rec, "work_title"),
      };
    })
    .filter((entry) => postBySlug.has(entry.workSlug));

  const recentBadges = await loadPublicBadgesForRows(
    client,
    rawRecentComments.map((entry) => ({
      key: entry.id,
      userId: entry.userId,
      authorId: entry.authorId,
      anonymous: entry.isWorkAuthorAnon,
    })),
  );

  const recentComments: PastRecentComment[] = [];
  for (const entry of rawRecentComments) {
    const workEntry = postBySlug.get(entry.workSlug);
    if (!workEntry) continue;
    const badge = recentBadges.get(entry.id);
    const authorName = entry.isWorkAuthorAnon
      ? entry.displayName || "匿名作者"
      : entry.authorId === null && badge
        ? badge.nickname
        : entry.displayName || "匿名读者";
    const text = plainText(entry.contentHtml);
    recentComments.push({
      id: entry.id,
      authorName,
      postSlug: entry.workSlug,
      postTitle: entry.workTitle,
      postHref: `${postHref(entry.workSlug)}#comment-${encodeURIComponent(entry.id)}`,
      excerpt: text.length > 48 ? `${text.slice(0, 48).trimEnd()}…` : text,
      dateLabel: formatChineseDate(entry.createdAt) ?? "",
    });
    if (recentComments.length >= RECENT_COMMENTS_LIMIT) break;
  }

  const sidebar: PastSidebarData = {
    categories: finalizedRoots,
    mainEditions: finalizedMain,
    specialEvents: finalizedSpecial,
    uncategorizedNode: finalizedUncategorized,
    recentPosts: orderedPosts.slice(0, RECENT_POSTS_LIMIT).map((item) => item.summary),
    recentComments,
    archives,
  };

  return {
    sidebar,
    orderedPosts,
    postBySlug,
    postById,
    nodeBySlug,
    breadcrumbsBySlug,
    workIdsByCategorySlug,
  };
}

function paginatePosts(items: readonly PastPostSummary[], rawPage: number): PastPaginatedFeed {
  const totalItems = items.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / PAST_PAGE_SIZE));
  const safePage = Number.isFinite(rawPage)
    ? Math.min(totalPages, Math.max(1, Math.trunc(rawPage)))
    : 1;
  const start = (safePage - 1) * PAST_PAGE_SIZE;
  return {
    posts: items.slice(start, start + PAST_PAGE_SIZE),
    page: safePage,
    totalPages,
    totalItems,
  };
}

async function searchPublishedWorkIds(
  client: LibsqlClient,
  rawQuery: string,
): Promise<Set<string>> {
  const rawTrimmed = rawQuery.replace(/\s+/gu, " ").trim();
  if (rawTrimmed.length === 0) return new Set();
  const nfkcTrimmed = rawTrimmed.normalize("NFKC");
  const rawPattern = `%${escapeSqlLike(rawTrimmed)}%`;
  const nfkcPattern = `%${escapeSqlLike(nfkcTrimmed)}%`;
  const needleLower = nfkcTrimmed.toLowerCase();
  const result = await client.execute({
    sql: `SELECT w.id, w.title, w.subtitle_hook, w.content_html,
                 (SELECT group_concat(a.display_name, ' ')
                    FROM work_authors wa
                    JOIN authors a ON a.id = wa.author_id
                   WHERE wa.work_id = w.id
                     AND wa.is_revealed = 1
                     AND NOT EXISTS (
                       SELECT 1 FROM work_authors pending
                        WHERE pending.work_id = w.id AND pending.is_revealed <> 1
                     )) AS revealed_authors,
                 (SELECT group_concat(wc.title || ' ' || wc.content_html, ' ')
                    FROM work_chapters wc
                   WHERE w.structure_mode = 'multi_chapter'
                     AND wc.work_id = w.id
                     AND wc.visibility = 'published') AS chapters_html
            FROM works w
           WHERE w.visibility = 'published'
             AND (
               w.title LIKE ? ESCAPE '\\'
               OR w.title LIKE ? ESCAPE '\\'
               OR w.subtitle_hook LIKE ? ESCAPE '\\'
               OR w.content_html LIKE ? ESCAPE '\\'
               OR (w.structure_mode = 'multi_chapter' AND EXISTS (
                 SELECT 1 FROM work_chapters wc
                  WHERE wc.work_id = w.id
                    AND wc.visibility = 'published'
                    AND (
                      wc.title LIKE ? ESCAPE '\\'
                      OR wc.title LIKE ? ESCAPE '\\'
                      OR wc.content_html LIKE ? ESCAPE '\\'
                    )
               ))
               OR EXISTS (
                 SELECT 1 FROM work_authors wa
                 JOIN authors a ON a.id = wa.author_id
                  WHERE wa.work_id = w.id
                    AND wa.is_revealed = 1
                    AND NOT EXISTS (
                      SELECT 1 FROM work_authors pending
                       WHERE pending.work_id = w.id AND pending.is_revealed <> 1
                    )
                    AND (a.display_name LIKE ? ESCAPE '\\' OR a.display_name LIKE ? ESCAPE '\\')
               )
             )
           ORDER BY CASE
                      WHEN LOWER(w.title) = LOWER(?) THEN 0
                      WHEN LOWER(w.title) LIKE LOWER(?) ESCAPE '\\' THEN 1
                      ELSE 2
                    END ASC,
                    w.initial_published_at DESC
           LIMIT 500`,
    args: [
      rawPattern,
      nfkcPattern,
      rawPattern,
      rawPattern,
      rawPattern,
      nfkcPattern,
      rawPattern,
      rawPattern,
      nfkcPattern,
      rawTrimmed,
      rawPattern,
    ],
  });
  const matched = new Set<string>();
  for (const rawRow of result.rows) {
    const row = rawRow as RowRecord;
    const title = readString(row, "title").normalize("NFKC").toLowerCase();
    const subtitle = readString(row, "subtitle_hook").normalize("NFKC").toLowerCase();
    const authorsText = readString(row, "revealed_authors").normalize("NFKC").toLowerCase();
    if (
      title.includes(needleLower) ||
      subtitle.includes(needleLower) ||
      authorsText.includes(needleLower)
    ) {
      matched.add(readString(row, "id"));
      continue;
    }
    const plainBody = readString(row, "content_html")
      .replace(/<[^>]+>/g, " ")
      .normalize("NFKC")
      .toLowerCase();
    const plainChapters = readString(row, "chapters_html")
      .replace(/<[^>]+>/g, " ")
      .normalize("NFKC")
      .toLowerCase();
    if (plainBody.includes(needleLower) || plainChapters.includes(needleLower)) {
      matched.add(readString(row, "id"));
    }
  }
  return matched;
}

function extractAttachmentsMeta(
  workSlug: string,
  rawJson: string,
): {
  readonly galleryImages: readonly { readonly fileName: string; readonly src: string }[];
  readonly hasPdf: boolean;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { galleryImages: [], hasPdf: false };
  }
  if (!Array.isArray(parsed)) return { galleryImages: [], hasPdf: false };
  const galleryImages: { fileName: string; src: string }[] = [];
  let hasPdf = false;
  const seen = new Set<string>();
  for (const item of parsed) {
    if (typeof item !== "string" || item.trim().length === 0) continue;
    const trimmed = item.trim();
    const sep = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
    const fileName = (sep >= 0 ? trimmed.slice(sep + 1) : trimmed)
      .replace(/[\u0000-\u001f\u007f]/gu, "")
      .trim();
    if (!fileName || fileName.length > 160 || fileName.includes("..") || seen.has(fileName))
      continue;
    seen.add(fileName);
    const dot = fileName.lastIndexOf(".");
    const ext = dot >= 0 ? fileName.slice(dot + 1).toLowerCase() : "";
    if (ext === "pdf") {
      hasPdf = true;
    } else if (IMAGE_EXTENSIONS.has(ext)) {
      galleryImages.push({
        fileName,
        src: `/api/media/works/${encodeURIComponent(workSlug)}/${encodeURIComponent(fileName)}`,
      });
    }
  }
  return { galleryImages, hasPdf };
}

async function loadReadOnlyCommentsForWork(
  client: LibsqlClient,
  work: WorkRow,
  credits: Awaited<ReturnType<typeof loadWorkCredits>>,
): Promise<{ readonly nodes: readonly PastCommentNode[]; readonly totalCount: number }> {
  const result = await client.execute({
    sql: `SELECT *
            FROM comments
           WHERE work_id = ?
             AND deleted_at IS NULL
           ORDER BY created_at ASC, id ASC
           LIMIT 200`,
    args: [work.id],
  });
  const rows = result.rows.map((row) => toCommentRow(row as RowRecord));
  if (rows.length === 0) return { nodes: [], totalCount: 0 };

  const badges = await loadPublicBadgesForRows(
    client,
    rows.map((row) => ({
      key: row.id,
      userId: row.user_id,
      authorId: row.author_id,
      anonymous: row.is_work_author_anon === 1,
    })),
  );
  const creditRows = credits.map((c) => c.credit);

  const projectedById = new Map<
    string,
    {
      id: string;
      parentId: string | null;
      displayName: string;
      contentHtml: string;
      dateLabel: string;
    }
  >();
  for (const row of rows) {
    const dto = toPublicCommentDto(row, work, creditRows);
    if (!dto || dto.kind !== "comment") continue;
    const badge = badges.get(row.id);
    const displayName =
      row.is_work_author_anon === 0 && row.author_id === null && badge
        ? badge.nickname
        : dto.displayName;
    projectedById.set(row.id, {
      id: row.id,
      parentId: row.parent_comment_id,
      displayName,
      contentHtml: dto.contentHtml,
      dateLabel: formatChineseDate(row.created_at) ?? "",
    });
  }

  const childrenByParent = new Map<string, string[]>();
  const topIds: string[] = [];
  for (const item of projectedById.values()) {
    if (item.parentId && projectedById.has(item.parentId)) {
      const list = childrenByParent.get(item.parentId) ?? [];
      list.push(item.id);
      childrenByParent.set(item.parentId, list);
    } else {
      topIds.push(item.id);
    }
  }

  const visited = new Set<string>();
  const buildTree = (id: string, parentName: string | null): PastCommentNode | null => {
    if (visited.has(id)) return null;
    visited.add(id);
    const item = projectedById.get(id);
    if (!item) return null;
    const replies: PastCommentNode[] = [];
    for (const childId of childrenByParent.get(id) ?? []) {
      const childNode = buildTree(childId, item.displayName);
      if (childNode) replies.push(childNode);
    }
    return {
      id: item.id,
      displayName: item.displayName,
      contentHtml: item.contentHtml,
      dateLabel: item.dateLabel,
      replyToName: parentName,
      replies,
    };
  };

  const nodes = topIds
    .map((id) => buildTree(id, null))
    .filter((node): node is PastCommentNode => node !== null);

  return { nodes, totalCount: projectedById.size };
}

// ---------------------------------------------------------------------------
// Pure client-accepting loaders (tested directly with `:memory:` DBs)
// ---------------------------------------------------------------------------

export async function loadPastSidebar(
  client: LibsqlClient,
  nowIso?: string,
): Promise<PastSidebarData> {
  const snapshot = await loadPastSnapshot(client, nowIso);
  return snapshot.sidebar;
}

export async function loadPastHomeFeed(
  client: LibsqlClient,
  options: { readonly page?: number; readonly query?: string; readonly nowIso?: string } = {},
): Promise<{
  readonly sidebar: PastSidebarData;
  readonly feed: PastPaginatedFeed;
  readonly query: string;
}> {
  const snapshot = await loadPastSnapshot(client, options.nowIso);
  const query = (options.query ?? "").trim();
  let items = snapshot.orderedPosts.map((item) => item.summary);
  if (query.length > 0) {
    const matchedIds = await searchPublishedWorkIds(client, query);
    items = items.filter((post) => matchedIds.has(post.id));
  }
  return {
    sidebar: snapshot.sidebar,
    feed: paginatePosts(items, options.page ?? 1),
    query,
  };
}

function projectCategoryArchive(
  snapshot: PastSnapshot,
  segments: readonly string[],
  page: number,
): { readonly sidebar: PastSidebarData; readonly view: PastCategoryView | null } {
  const key = segments.join("/");
  const node = snapshot.nodeBySlug.get(key);
  if (!node) return { sidebar: snapshot.sidebar, view: null };
  const allowedWorkIds = snapshot.workIdsByCategorySlug.get(key) ?? new Set<string>();
  const items = snapshot.orderedPosts
    .filter((entry) => allowedWorkIds.has(entry.summary.id))
    .map((entry) => entry.summary);
  return {
    sidebar: snapshot.sidebar,
    view: {
      category: node,
      breadcrumbs: snapshot.breadcrumbsBySlug.get(key) ?? [toPastCategoryRef(node)],
      feed: paginatePosts(items, page),
    },
  };
}

export async function loadPastCategoryArchive(
  client: LibsqlClient,
  segments: readonly string[],
  options: { readonly page?: number; readonly nowIso?: string } = {},
): Promise<{ readonly sidebar: PastSidebarData; readonly view: PastCategoryView | null }> {
  const snapshot = await loadPastSnapshot(client, options.nowIso);
  return projectCategoryArchive(snapshot, segments, options.page ?? 1);
}

function projectMonthlyArchive(
  snapshot: PastSnapshot,
  year: number,
  month: number,
  page: number,
): {
  readonly sidebar: PastSidebarData;
  readonly label: string;
  readonly feed: PastPaginatedFeed;
  readonly valid: boolean;
} {
  const valid =
    Number.isInteger(year) &&
    year >= 2000 &&
    year <= 2100 &&
    Number.isInteger(month) &&
    month >= 1 &&
    month <= 12;
  const label = valid ? `${year}年${month}月` : "";
  if (!valid) {
    return { sidebar: snapshot.sidebar, label, feed: paginatePosts([], 1), valid: false };
  }
  const items = snapshot.orderedPosts
    .filter(
      (entry) =>
        !entry.summary.isBlind &&
        entry.summary.archiveYear === year &&
        entry.summary.archiveMonth === month,
    )
    .map((entry) => entry.summary);
  return {
    sidebar: snapshot.sidebar,
    label,
    feed: paginatePosts(items, page),
    valid: true,
  };
}

export async function loadPastMonthlyArchive(
  client: LibsqlClient,
  year: number,
  month: number,
  options: { readonly page?: number; readonly nowIso?: string } = {},
): Promise<{
  readonly sidebar: PastSidebarData;
  readonly label: string;
  readonly feed: PastPaginatedFeed;
  readonly valid: boolean;
}> {
  const snapshot = await loadPastSnapshot(client, options.nowIso);
  return projectMonthlyArchive(snapshot, year, month, options.page ?? 1);
}

async function buildPastPostDetailFromSnapshot(
  client: LibsqlClient,
  snapshot: PastSnapshot,
  slug: string,
  options: { readonly chapterSlug?: string } = {},
): Promise<{ readonly sidebar: PastSidebarData; readonly post: PastPostDetail | null }> {
  const indexed = snapshot.postBySlug.get(slug);
  if (!indexed) return { sidebar: snapshot.sidebar, post: null };

  const workRes = await client.execute({
    sql: "SELECT * FROM works WHERE id = ? AND visibility = 'published' LIMIT 1",
    args: [indexed.summary.id],
  });
  const workRaw = workRes.rows[0];
  if (!workRaw) return { sidebar: snapshot.sidebar, post: null };
  const work = toWorkRow(workRaw as RowRecord);

  const [credits, chaptersRes] = await Promise.all([
    loadWorkCredits(client, work.id),
    work.structure_mode === "multi_chapter"
      ? client.execute({
          sql: `SELECT *
                  FROM work_chapters
                 WHERE work_id = ? AND visibility = 'published'
                 ORDER BY sort_order ASC, slug ASC`,
          args: [work.id],
        })
      : Promise.resolve({ rows: [] as RowRecord[] }),
  ]);

  const chapters: WorkChapterRow[] = chaptersRes.rows.map((row) => toChapterRow(row as RowRecord));
  const activeChapter =
    chapters.length > 0
      ? (chapters.find((c) => c.slug === options.chapterSlug) ?? chapters[0] ?? null)
      : null;

  const contentHtml =
    work.structure_mode === "multi_chapter" && activeChapter !== null
      ? activeChapter.content_html
      : work.content_html;

  const attachments = extractAttachmentsMeta(work.slug, work.attachment_keys_json);
  const { nodes: comments, totalCount: commentCount } = await loadReadOnlyCommentsForWork(
    client,
    work,
    credits,
  );

  // Adjacent prev/next posts in the same primary leaf category (blind-safe ordering).
  const leafCat = indexed.primaryBreadcrumb[indexed.primaryBreadcrumb.length - 1];
  const siblingIds = leafCat
    ? (snapshot.workIdsByCategorySlug.get(leafCat.slug) ?? new Set<string>())
    : new Set<string>();
  const siblings = snapshot.orderedPosts.filter((entry) => siblingIds.has(entry.summary.id));
  const currentIdx = siblings.findIndex((entry) => entry.summary.id === work.id);
  const newerNeighbor = currentIdx > 0 ? siblings[currentIdx - 1] : undefined;
  const olderNeighbor =
    currentIdx >= 0 && currentIdx < siblings.length - 1 ? siblings[currentIdx + 1] : undefined;

  const post: PastPostDetail = {
    slug: work.slug,
    title: work.title,
    subtitleHook: work.subtitle_hook,
    byline: indexed.summary.byline,
    isBlind: indexed.summary.isBlind,
    dateLabel: indexed.summary.dateLabel,
    structureMode: work.structure_mode,
    layoutPreset: work.layout_preset,
    contentHtml,
    chapters: chapters.map((chapter) => ({
      slug: chapter.slug,
      title: chapter.title,
      href: `${postHref(work.slug)}?chapter=${encodeURIComponent(chapter.slug)}`,
    })),
    activeChapterSlug: activeChapter?.slug ?? null,
    activeChapterTitle: activeChapter?.title ?? null,
    galleryImages: work.layout_preset === "long_gallery" ? attachments.galleryImages : [],
    hasPdfSpread: work.layout_preset === "pdf_spread" || attachments.hasPdf,
    categories: indexed.summary.categories,
    primaryBreadcrumb: indexed.primaryBreadcrumb,
    comments,
    commentCount,
    prevPost: olderNeighbor
      ? {
          slug: olderNeighbor.summary.slug,
          title: olderNeighbor.summary.title,
          href: olderNeighbor.summary.href,
        }
      : null,
    nextPost: newerNeighbor
      ? {
          slug: newerNeighbor.summary.slug,
          title: newerNeighbor.summary.title,
          href: newerNeighbor.summary.href,
        }
      : null,
    newSiteHref: `/works/${encodeURIComponent(work.slug)}`,
  };

  return { sidebar: snapshot.sidebar, post };
}

export async function loadPastPostDetail(
  client: LibsqlClient,
  slug: string,
  options: { readonly chapterSlug?: string; readonly nowIso?: string } = {},
): Promise<{ readonly sidebar: PastSidebarData; readonly post: PastPostDetail | null }> {
  const snapshot = await loadPastSnapshot(client, options.nowIso);
  return buildPastPostDetailFromSnapshot(client, snapshot, slug, options);
}

// ---------------------------------------------------------------------------
// Next.js 16 `connection()` + `'use cache'` wrappers
// ---------------------------------------------------------------------------

interface SerializedPastSnapshot {
  readonly sidebar: PastSidebarData;
  readonly orderedPosts: readonly SnapshotWork[];
  readonly nodes: readonly [string, PastCategoryNode][];
  readonly breadcrumbs: readonly [string, readonly PastCategoryRef[]][];
  readonly workIdsByCategory: readonly [string, readonly string[]][];
}

function serializePastSnapshot(snapshot: PastSnapshot): SerializedPastSnapshot {
  return {
    sidebar: snapshot.sidebar,
    orderedPosts: snapshot.orderedPosts,
    nodes: [...snapshot.nodeBySlug.entries()],
    breadcrumbs: [...snapshot.breadcrumbsBySlug.entries()],
    workIdsByCategory: [...snapshot.workIdsByCategorySlug.entries()].map(([slug, ids]) => [
      slug,
      [...ids],
    ]),
  };
}

function deserializePastSnapshot(serialized: SerializedPastSnapshot): PastSnapshot {
  const postBySlug = new Map<string, SnapshotWork>();
  const postById = new Map<string, SnapshotWork>();
  for (const item of serialized.orderedPosts) {
    postBySlug.set(item.summary.slug, item);
    postById.set(item.summary.id, item);
  }
  return {
    sidebar: serialized.sidebar,
    orderedPosts: serialized.orderedPosts,
    postBySlug,
    postById,
    nodeBySlug: new Map(serialized.nodes),
    breadcrumbsBySlug: new Map(serialized.breadcrumbs),
    workIdsByCategorySlug: new Map(
      serialized.workIdsByCategory.map(([slug, ids]) => [slug, new Set(ids)]),
    ),
  };
}

/** Shared Flight-safe cached snapshot reused across all `/past/**` routes. */
async function loadPastSnapshotCached(): Promise<SerializedPastSnapshot> {
  "use cache";
  cacheLife("minutes");
  cacheTag(
    CACHE_TAGS.home(),
    CACHE_TAGS.eventsIndex(),
    CACHE_TAGS.feed(),
    CACHE_TAGS.publicProfiles(),
    CACHE_TAGS.salon("folios"),
  );
  const handle = await getDatabase();
  return serializePastSnapshot(await loadPastSnapshot(handle.client));
}

export async function getPastSidebar(): Promise<PastSidebarData> {
  await connection();
  return (await loadPastSnapshotCached()).sidebar;
}

export async function getPastHomeFeed(page = 1, query = "") {
  await connection();
  const trimmed = query.trim();
  const snapshot = await loadPastSnapshotCached();
  let items = snapshot.orderedPosts.map((item) => item.summary);
  if (trimmed.length > 0) {
    const handle = await getDatabase();
    const matchedIds = await searchPublishedWorkIds(handle.client, trimmed);
    items = items.filter((post) => matchedIds.has(post.id));
  }
  return {
    sidebar: snapshot.sidebar,
    feed: paginatePosts(items, page),
    query: trimmed,
  };
}

async function getPastCategoryArchiveCached(
  segments: readonly string[],
  page: number,
): Promise<{ readonly sidebar: PastSidebarData; readonly view: PastCategoryView | null }> {
  "use cache";
  cacheLife("minutes");
  cacheTag(
    CACHE_TAGS.home(),
    CACHE_TAGS.eventsIndex(),
    CACHE_TAGS.feed(),
    CACHE_TAGS.publicProfiles(),
    CACHE_TAGS.salon("folios"),
  );
  const snapshot = deserializePastSnapshot(await loadPastSnapshotCached());
  return projectCategoryArchive(snapshot, segments, page);
}

export async function getPastCategoryArchive(segments: readonly string[], page = 1) {
  await connection();
  return getPastCategoryArchiveCached(segments, page);
}

async function getPastMonthlyArchiveCached(year: number, month: number, page: number) {
  "use cache";
  cacheLife("minutes");
  cacheTag(
    CACHE_TAGS.home(),
    CACHE_TAGS.eventsIndex(),
    CACHE_TAGS.feed(),
    CACHE_TAGS.publicProfiles(),
    CACHE_TAGS.salon("folios"),
  );
  const snapshot = deserializePastSnapshot(await loadPastSnapshotCached());
  return projectMonthlyArchive(snapshot, year, month, page);
}

export async function getPastMonthlyArchive(year: number, month: number, page = 1) {
  await connection();
  return getPastMonthlyArchiveCached(year, month, page);
}

async function getPastPostDetailCached(slug: string, chapterSlug?: string) {
  "use cache";
  cacheLife("minutes");
  const tags: string[] = [
    CACHE_TAGS.home(),
    CACHE_TAGS.eventsIndex(),
    CACHE_TAGS.feed(),
    CACHE_TAGS.publicProfiles(),
  ];
  if (isCacheTag(`work:${slug}`)) {
    tags.push(CACHE_TAGS.work(slug));
  }
  cacheTag(...tags);
  const [snapshotRaw, handle] = await Promise.all([loadPastSnapshotCached(), getDatabase()]);
  const snapshot = deserializePastSnapshot(snapshotRaw);
  return buildPastPostDetailFromSnapshot(
    handle.client,
    snapshot,
    slug,
    chapterSlug ? { chapterSlug } : {},
  );
}

export async function getPastPostDetail(slug: string, chapterSlug?: string) {
  await connection();
  return getPastPostDetailCached(slug, chapterSlug);
}
