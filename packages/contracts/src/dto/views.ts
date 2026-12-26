import { z } from "zod";
import type { FOUNDED_YEAR, LabCatalogId, LabCatalogStatus, TrackVariant } from "../constants.ts";
import type { SiteCopyCatalog } from "../site-copy-schema.ts";
import type { NotificationRow } from "../entities/identity.ts";
import type { WorkMarkRow, WorkRow } from "../entities/works.ts";
import type { EventCategory, EventStatus } from "../entities/events.ts";
import type { ReviewPassVote } from "../entities/reviews.ts";
import type { ReadingBookRow } from "../entities/reading.ts";
import type { SalonChannel, SalonPostRow } from "../entities/salon-lore.ts";
import type { PublicAccountBadgeDto, PublicAuthorDto, PublicAuthorLinkDto } from "./identity.ts";
import type {
  PublicCommentDto,
  PublicWorkBylinesDto,
  PublicWorkDto,
  PublicWorkMarkDto,
  PublicWorkReadingDto,
  PublicWorkSidenoteDto,
} from "./works.ts";
import type { EventDto, EventInternalWorkPlaceholderDto } from "./events.ts";
import type {
  AskboxItemDto,
  ReviewCitationDto,
  ReviewPostscriptDto,
  ReviewSecondDto,
} from "./reviews.ts";
import type { PublicReadingBookDto, PublicReadingEssayDto } from "./reading.ts";
import type {
  PublicSalonPostDto,
  PublicSalonReplyDto,
  SalonWorkMicroCardDto,
} from "./salon-lore.ts";
import type { PublicBulletinDto } from "./discovery.ts";

const ulidPattern = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/i;
const internalCollectionPlaceholderLabel = "[内部馆藏篇目 · 受邀登录后可见]" as const;

// ---------------------------------------------------------------------------
// 09 · Prologue, Home, Empty Room (/wander), Search (/search) & Literary Clock
// ---------------------------------------------------------------------------

/**
 * Cached payload for `/` Prologue (`09 §2.1`, `D66`, `D69`, `D74`).
 * - No total work/word count (`D69`);
 * - Random draw happens synchronously before first paint outside `'use cache'` (`PROLOGUE_EPIGRAPH_INIT_SCRIPT`);
 * - `audioAssetKey` is `null` when no audio asset is configured so the feather trigger never 404s.
 */
export interface ProloguePayloadDto {
  readonly epigraphPool: readonly string[];
  readonly audioAssetKey: string | null;
  readonly foundedYear: typeof FOUNDED_YEAR;
  readonly copy: SiteCopyCatalog["prologue"];
}
export type ProloguePayloadDTO = ProloguePayloadDto;

/**
 * Response shape for `GET /api/literary-clock` (`09 §3 R1`).
 */
export interface LiteraryClockQuoteDto {
  readonly kind: "matched" | "fallback";
  readonly timeLabel: string;
  readonly quoteBefore: string;
  readonly matchedTimePhrase: string;
  readonly quoteAfter: string;
  readonly workTitle: string | null;
  readonly workSlug: string | null;
  readonly authorDisplayText: string | null;
}
export type LiteraryClockQuoteDTO = LiteraryClockQuoteDto;

/**
 * Sanitized row item for `<WorkIndexRow />` across all public/editorial directories (`02 §6`, `04 §5`).
 * Never contains `work.id` (ULID), `user_id`, `created_at`, or blind-phase timestamps/stamps.
 */
export interface WorkIndexItemDto {
  readonly withdrawn?: boolean;
  readonly indexLabel: string;
  readonly slug: string;
  readonly title: string;
  readonly subtitleHook: string;
  /** Author-authored free-form motif tag (`04 §5`, `D69`, H-06). */
  readonly motifTag: string;
  readonly trackVariant: TrackVariant;
  readonly trackName: string | null;
  readonly bylines: PublicWorkBylinesDto;
  readonly wordCount: number;
  readonly publishedDateLabel: string | null;
  readonly stampBadge: "new" | "updated" | null;
  readonly isFinalist: boolean;
  readonly advancementStatus?: "none" | "passed" | "finalist" | "loss_once" | "eliminated";
  readonly manualResultLabel?: string | null;
  readonly eventBadge: {
    readonly slug: string;
    readonly title: string;
    readonly editionNumber: number | null;
    readonly roundCode: string | null;
  } | null;
  readonly reviewsHref: string | null;
  readonly tags: readonly string[];
}
export type WorkIndexItemDTO = WorkIndexItemDto;

export type WorkIndexListEntryDto = EventInternalWorkPlaceholderDto | WorkIndexItemDto;
export type WorkIndexListEntryDTO = WorkIndexListEntryDto;

export interface WorkIndexProjectionInput {
  readonly indexLabel: string;
  readonly work: WorkRow;
  readonly bylines: PublicWorkBylinesDto;
  readonly trackVariant: TrackVariant;
  readonly trackName?: string | null | undefined;
  readonly publishedDateLabel?: string | null | undefined;
  readonly stampBadge?: "new" | "updated" | null | undefined;
  readonly isFinalist?: boolean | undefined;
  readonly advancementStatus?:
    "none" | "passed" | "finalist" | "loss_once" | "eliminated" | undefined;
  readonly manualResultLabel?: string | null | undefined;
  readonly eventBadge?: WorkIndexItemDto["eventBadge"] | undefined;
  readonly reviewsHref?: string | null | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly audience?: "guest" | "member" | undefined;
}

/**
 * Safe projector for `<WorkIndexRow />` enforcing P0-06 (no ULID slug) and D54 (no timestamps or
 * NEW/UPD/finalist stamps while `bylines.kind === "anonymous"`, plus D22 placeholder for guests).
 */
export function toWorkIndexListEntryDto(
  input: WorkIndexProjectionInput,
): WorkIndexListEntryDto | null {
  const audience = input.audience ?? "guest";
  const { work, bylines } = input;
  if (work.visibility === "members_only") {
    if (audience === "guest") {
      return { kind: "internal_collection", label: internalCollectionPlaceholderLabel };
    }
  } else if (work.visibility !== "published") {
    return null;
  }

  if (work.slug.length === 0 || ulidPattern.test(work.slug)) {
    return null;
  }

  const isRevealed = bylines.kind === "signed";
  const advStatus = isRevealed ? input.advancementStatus : undefined;
  const trimmedResult =
    isRevealed &&
    typeof input.manualResultLabel === "string" &&
    input.manualResultLabel.trim().length > 0
      ? input.manualResultLabel.trim()
      : null;
  return {
    indexLabel: input.indexLabel,
    slug: work.slug,
    title: work.title,
    subtitleHook: work.subtitle_hook,
    motifTag: work.motif_tag,
    trackVariant: input.trackVariant,
    trackName: input.trackName ?? null,
    bylines,
    wordCount: work.word_count,
    publishedDateLabel: isRevealed ? (input.publishedDateLabel ?? null) : null,
    stampBadge: isRevealed ? (input.stampBadge ?? null) : null,
    isFinalist: isRevealed ? Boolean(input.isFinalist) || advStatus === "finalist" : false,
    ...(advStatus && advStatus !== "none" ? { advancementStatus: advStatus } : {}),
    ...(trimmedResult !== null ? { manualResultLabel: trimmedResult } : {}),
    eventBadge: input.eventBadge ?? null,
    reviewsHref: input.reviewsHref ?? null,
    tags: input.tags ? [...input.tags] : [],
  };
}

export interface HomeCoverViewDto {
  readonly kind: "main_event" | "special_event" | "offseason_archive";
  readonly numeral: string;
  /** Optional curator-selected hero image slot (`H-02`, `09 §2.2`). */
  readonly heroImagePath: string | null;
  readonly eyebrow: string;
  readonly title: string;
  readonly keywords: readonly string[];
  readonly links: readonly { readonly label: string; readonly href: string }[];
  readonly eventSlug: string | null;
}
export type HomeCoverViewDTO = HomeCoverViewDto;

export type HomeRecentCommentSource = "work" | "salon" | "review";

export interface HomeRecentCommentDto {
  readonly id: string;
  readonly source: HomeRecentCommentSource;
  readonly authorName: string;
  readonly excerpt: string;
  readonly targetTitle: string;
  readonly href: string;
  readonly createdAt: string;
}

export interface HomePageViewDto {
  readonly cover: HomeCoverViewDto;
  readonly recentWorks: readonly WorkIndexItemDto[];
  readonly recentComments?: readonly HomeRecentCommentDto[];
  readonly chronicleEditions: readonly {
    readonly editionNumber: number;
    readonly title: string;
    readonly href: string;
    readonly year: number;
  }[];
  readonly chronicleSpecialYears: readonly {
    readonly year: number;
    readonly eventCount: number;
    readonly href: string;
  }[];
  readonly bulletins: readonly PublicBulletinDto[];
  readonly colophon: {
    readonly foundedYear: typeof FOUNDED_YEAR;
  };
}
export type HomePageViewDTO = HomePageViewDto;

/**
 * Drawable fragment in `/wander` Empty Room (`09 §2.3`, `09 §3 R1`).
 * Restricted to `published` AND `is_revealed = 1` public items;
 * canvas omits `source*` attribution while the bottom tray renders `source*` and links to `sourceHref`.
 */
export interface WanderFragmentDto {
  readonly fragmentId: string;
  readonly kind: "work_quote" | "review_quote" | "reading_quote";
  readonly workSlug: string;
  readonly paragraphIndex: number;
  readonly offsetStart: number;
  readonly offsetEnd: number;
  readonly text: string;
  readonly sourceTitle: string;
  readonly sourceAuthorLabel: string;
  readonly sourceHref: string;
}
export type WanderFragmentDTO = WanderFragmentDto;

export interface WanderPageViewDto {
  readonly fragments: readonly WanderFragmentDto[];
}
export type WanderPageViewDTO = WanderPageViewDto;

export const SEARCH_SORT_KEYS = [
  "published_desc",
  "published_asc",
  "words_desc",
  "words_asc",
  "edition_desc",
  "edition_asc",
] as const;
export type SearchSortKey = (typeof SEARCH_SORT_KEYS)[number];

export const SEARCH_VIEW_MODES = ["table", "timeline"] as const;
export type SearchViewMode = (typeof SEARCH_VIEW_MODES)[number];

/**
 * Unified `/search` filter query DTO (absorbs retired `/archive` AO3 include/exclude filters, `09 §2.4`, `D70`).
 */
export interface SearchFilterQueryDto {
  readonly query: string;
  readonly includeTracks: readonly TrackVariant[];
  readonly excludeTracks: readonly TrackVariant[];
  readonly includeAuthorSlugs: readonly string[];
  readonly excludeAuthorSlugs: readonly string[];
  readonly includeTags: readonly string[];
  readonly excludeTags: readonly string[];
  readonly includeMotifTags: readonly string[];
  readonly excludeMotifTags: readonly string[];
  readonly editions: readonly number[];
  readonly eventCategories: readonly EventCategory[];
  readonly minWords: number | null;
  readonly maxWords: number | null;
  readonly sort: SearchSortKey;
  readonly view: SearchViewMode;
  readonly page: number;
}
export type SearchFilterQueryDTO = SearchFilterQueryDto;

export interface SearchPageViewDto {
  readonly filter: SearchFilterQueryDto;
  readonly hasIncludeExcludeConflict: boolean;
  readonly totalCount: number;
  readonly pageSize: number;
  readonly groups: readonly {
    readonly groupKey: string;
    readonly groupLabel: string;
    readonly items: readonly WorkIndexItemDto[];
  }[];
  readonly facets: {
    readonly tracks?: readonly TrackVariant[];
    readonly editions: readonly number[];
    readonly authors: readonly PublicAuthorLinkDto[];
    readonly tags: readonly string[];
    readonly motifTags: readonly string[];
  };
}
export type SearchPageViewDTO = SearchPageViewDto;

export interface AnthologyExportWorkDto {
  readonly slug: string;
  readonly title: string;
  readonly bylineText: string;
  readonly normalizedHorizontalHtml: string;
  readonly sidenotes: readonly PublicWorkSidenoteDto[];
  readonly wordCount: number;
  readonly publishedYearMonth: string | null;
}
export type AnthologyExportWorkDTO = AnthologyExportWorkDto;

export interface AnthologyBundleDto {
  readonly works: readonly AnthologyExportWorkDto[];
  readonly skippedSlugs: readonly string[];
  readonly estimatedA5Pages: number;
}
export type AnthologyBundleDTO = AnthologyBundleDto;

/** V6 active public search groups (`01 §4 R7`, `09 §2.4`; `'lore'` retired per `D73`). */
export const SEARCH_PUBLIC_GROUPS = [
  "works",
  "authors",
  "reviews",
  "essays",
  "salon",
  "book_chapters",
] as const;
export type SearchPublicGroupKey = (typeof SEARCH_PUBLIC_GROUPS)[number];
export type SearchPrivateGroupKey = "my_bubbles";

export interface SearchHitDto {
  readonly group: SearchPublicGroupKey | SearchPrivateGroupKey;
  readonly title: string;
  readonly href: string;
  readonly subtitleMeta: string | null;
  readonly trackVariant: TrackVariant | null;
  readonly isSpoilerZone: boolean;
  readonly excerptSegments: readonly {
    readonly text: string;
    readonly highlighted: boolean;
  }[];
}
export type SearchHitDTO = SearchHitDto;

export interface SearchResponseDto {
  readonly query: string;
  readonly totalCount: number;
  readonly groups: Readonly<Record<SearchPublicGroupKey, readonly SearchHitDto[]>>;
  readonly myBubbles: readonly SearchHitDto[] | null;
}
export type SearchResponseDTO = SearchResponseDto;

// ---------------------------------------------------------------------------
// 03 · Author Profile (/authors/[slug]), Ownership Check & Inbox Composite DTOs
// ---------------------------------------------------------------------------

/**
 * Pure stateless `'use cache'` view payload for `/authors/[slug]` (`03 §3.2`, `D71`).
 * Never includes unbound free-alias reviews (`reviews.judge_id IS NULL`).
 */
export interface AuthorProfileViewDto {
  readonly author: PublicAuthorDto;
  readonly relatedAuthors: readonly PublicAuthorLinkDto[];
  readonly works: readonly WorkIndexItemDto[];
  readonly reviews: readonly {
    readonly eventSlug: string;
    readonly eventTitle: string;
    readonly trackVariant: TrackVariant;
    readonly workTitle: string;
    readonly workSlug: string | null;
    readonly judgeDisplayName: string;
    readonly excerptText: string;
    readonly publishedYear: string;
  }[];
  readonly readingMarks: readonly {
    readonly targetType: "work" | "reading_book";
    readonly slug: string;
    readonly title: string;
    readonly readStatus: "wish" | "reading" | "done";
    readonly tags: readonly string[];
    readonly shortMemo: string;
    readonly updatedDateLabel: string;
  }[];
  readonly readingEssays: readonly {
    readonly bookSlug: string;
    readonly bookTitle: string;
    readonly essayRef: string;
    readonly title: string;
    readonly hasSpoilerWarning: boolean;
    readonly maxSpoilerChapterIndex: number | null;
    readonly likesCount: number;
    readonly publishedDateLabel: string;
  }[];
  readonly askboxItems: readonly AskboxItemDto[];
}
export type AuthorProfileViewDTO = AuthorProfileViewDto;

export interface AuthorOwnershipDto {
  readonly isOwner: boolean;
  readonly drawerHref: string | null;
}
export type AuthorOwnershipDTO = AuthorOwnershipDto;

export interface InboxSummaryDto {
  readonly unreadCount: number;
}
export type InboxSummaryDTO = InboxSummaryDto;

export interface InboxNotificationItemDto {
  readonly notificationRef: string;
  readonly type: NotificationRow["type"];
  readonly actorDisplay: string;
  readonly targetType: NotificationRow["target_type"];
  readonly targetUrl: string;
  readonly excerpt50: string;
  readonly recipientAuthor: PublicAuthorLinkDto | null;
  readonly createdAt: string;
  readonly isRead: boolean;
}
export type InboxNotificationItemDTO = InboxNotificationItemDto;

export interface InboxPageViewDto {
  readonly filter: "all" | "unread";
  readonly selectedAuthorSlug: string | null;
  readonly ownAuthors: readonly PublicAuthorLinkDto[];
  readonly unreadCount: number;
  readonly items: readonly InboxNotificationItemDto[];
  readonly hasAccountRssToken: boolean;
}
export type InboxPageViewDTO = InboxPageViewDto;

// ---------------------------------------------------------------------------
// 04 · Works, Typography Config, CSS Sandbox & Four-Way Intertextual Backlinks
// ---------------------------------------------------------------------------

export const SELF_HOSTED_FONTS = [
  "genryumin",
  "source_han_serif",
  "lxgw_wenkai",
  "newsreader",
  "jetbrains_mono",
] as const;
export type SelfHostedFontKey = (typeof SELF_HOSTED_FONTS)[number];

export const INDENT_MODES = ["cjk_indent", "modern_block"] as const;
export type IndentMode = (typeof INDENT_MODES)[number];

/**
 * Five Round-2 locked V6 inline SVG fleuron styles (`04 §3.1`, `AST-22`, `D60`).
 * Studio pickers render `ACTIVE_FLEURON_STYLES` exclusively; `FLEURON_STYLES`
 * preserves legacy keys so persisted DB JSON and locked P2 tests remain valid.
 */
export const ACTIVE_FLEURON_STYLES = [
  "cjk_rings",
  "feather",
  "twig",
  "eclipse_phases",
  "arch_portal",
] as const;
export type ActiveFleuronStyle = (typeof ACTIVE_FLEURON_STYLES)[number];

export const LEGACY_FLEURON_STYLES = ["ivy", "asterism", "triple_zero"] as const;
export type LegacyFleuronStyle = (typeof LEGACY_FLEURON_STYLES)[number];

export const FLEURON_STYLES = [...ACTIVE_FLEURON_STYLES, ...LEGACY_FLEURON_STYLES] as const;
export type FleuronStyle = (typeof FLEURON_STYLES)[number];

export type FleuronStyleCompatInput =
  FleuronStyle | "floral" | "cjk-rings" | "eclipse-phases" | "arch-portal";

const FLEURON_STYLE_COMPAT_MAP: Readonly<Record<FleuronStyleCompatInput, ActiveFleuronStyle>> =
  Object.freeze({
    cjk_rings: "cjk_rings",
    "cjk-rings": "cjk_rings",
    triple_zero: "cjk_rings",
    feather: "feather",
    twig: "twig",
    ivy: "twig",
    floral: "twig",
    eclipse_phases: "eclipse_phases",
    "eclipse-phases": "eclipse_phases",
    asterism: "eclipse_phases",
    arch_portal: "arch_portal",
    "arch-portal": "arch_portal",
  });

/**
 * Normalizes canonical, legacy (`ivy` / `asterism` / `triple_zero` / `floral`),
 * and kebab-case UI variant keys into one of the 5 active V6 fleuron keys.
 */
export function normalizeFleuronStyle(
  style: FleuronStyleCompatInput | null | undefined,
): ActiveFleuronStyle {
  if (!style) return "cjk_rings";
  return Object.hasOwn(FLEURON_STYLE_COMPAT_MAP, style)
    ? FLEURON_STYLE_COMPAT_MAP[style]
    : "cjk_rings";
}

export const workTypographyConfigSchema = z.object({
  displayFont: z.enum(SELF_HOSTED_FONTS).default("genryumin"),
  bodyFont: z.enum(SELF_HOSTED_FONTS).default("source_han_serif"),
  measureWidth: z.enum(["narrow_32", "standard_40", "wide_44"]).default("standard_40"),
  indentMode: z.enum(INDENT_MODES).default("cjk_indent"),
  fleuronStyle: z.enum(FLEURON_STYLES).default("cjk_rings"),
  /** Explicit author opt-in to expose read-only `raw_custom_css` & leading `/* ... *\/` note after reveal (`04 §3.2`, `D75`). */
  shareCustomCssSource: z.boolean().default(false),
});

export type WorkTypographyConfigDto = z.output<typeof workTypographyConfigSchema>;
export type WorkTypographyConfigDTO = WorkTypographyConfigDto;

export interface WorkTocItemDto {
  readonly id: string;
  readonly chapterSlug: string | null;
  readonly title: string;
  readonly level: 1 | 2 | 3;
  readonly wordCount: number | null;
}
export type WorkTocItemDTO = WorkTocItemDto;

export interface CssSandboxWarningDto {
  readonly code: string;
  readonly severity: "warning" | "stripped" | "error";
  readonly line: number | null;
  readonly column: number | null;
  readonly message: string;
}
export type CssSandboxWarningDTO = CssSandboxWarningDto;

export interface WorkCommentReplyDto {
  readonly commentRef: string;
  readonly parentCommentRef?: string | null;
  readonly replyToDisplayName?: string | null;
  readonly entry: PublicCommentDto;
  readonly dateLabel: string | null;
  readonly replies?: readonly WorkCommentReplyDto[];
}
export type WorkCommentReplyDTO = WorkCommentReplyDto;

export interface WorkCommentThreadDto {
  readonly floorNumber: number;
  readonly commentRef: string;
  readonly entry: PublicCommentDto;
  readonly dateLabel: string | null;
  readonly replies: readonly WorkCommentReplyDto[];
}
export type WorkCommentThreadDTO = WorkCommentThreadDto;

/**
 * Four-way silent intertextual backlinks at the foot of `/works/[slug]` (`04 §3.2`, V6 Innovation ③).
 * `salonEchoes` MUST be filtered by current audience visibility so `members_only` posts never leak to guests.
 */
export interface WorkBacklinksDto {
  readonly volume: {
    readonly category: EventCategory;
    readonly slug: string;
    readonly title: string;
    readonly href: string;
  } | null;
  readonly eventReviews: {
    readonly count: number;
    readonly href: string;
  } | null;
  readonly salonEchoes: readonly {
    readonly postRef: string;
    readonly channel: SalonChannel;
    readonly title: string | null;
    readonly excerpt: string;
    readonly displayName: string;
    readonly href: string;
    readonly dateLabel: string;
  }[];
  readonly totalSalonEchoCount: number;
}
export type WorkBacklinksDTO = WorkBacklinksDto;

export interface WorkAdjacentLinkDto {
  readonly slug: string;
  readonly title: string;
  readonly bylineLabel: string;
  readonly href: string;
}
export type WorkAdjacentLinkDTO = WorkAdjacentLinkDto;

export interface WorkReadingViewDto {
  readonly work: PublicWorkDto;
  readonly colorSchemePolicy: WorkRow["color_scheme_policy"];
  readonly compiledScopedCss: string;
  /** Strictly `null` for unrevealed/non-published works or empty CSS (`04 §3.2`, `D75`). */
  readonly rawCustomCssSource: string | null;
  readonly typography: WorkTypographyConfigDto;
  readonly bylines: PublicWorkBylinesDto;
  readonly publishedDateLabel: string | null;
  readonly updatedStampLabel: string | null;
  readonly toc: readonly WorkTocItemDto[];
  readonly currentChapter: {
    readonly slug: string;
    readonly title: string;
    readonly prevChapterSlug: string | null;
    readonly nextChapterSlug: string | null;
  } | null;
  readonly reading: PublicWorkReadingDto;
  readonly attachments: readonly {
    readonly fileName: string;
    readonly kind: "pdf" | "gallery_image" | "attachment";
    readonly mimeType: string;
    readonly pageCount: number | null;
  }[];
  readonly backlinks: WorkBacklinksDto;
  /** Volume prev/next links (blind phase MUST use deterministic `SHA256(event_id + work_id)` order) + random stroll (`04 §3.2`, `D75`). */
  readonly adjacentNavigation: {
    readonly prevWork: WorkAdjacentLinkDto | null;
    readonly nextWork: WorkAdjacentLinkDto | null;
    readonly randomWorkHref: string | null;
  };
  readonly markSummary: {
    readonly likesCount: number;
    readonly wishCount: number;
    readonly readingCount: number;
    readonly doneCount: number;
    readonly topTags: readonly { readonly tag: string; readonly count: number }[];
    readonly recentMemos: readonly {
      readonly author: PublicAuthorLinkDto;
      readonly mark: PublicWorkMarkDto;
    }[];
  };
  readonly comments: readonly WorkCommentThreadDto[];
}
export type WorkReadingViewDTO = WorkReadingViewDto;

/**
 * Private viewer state from `GET /api/private/work-state/[slug]` (`P0-06`: strictly keyed by `works.slug`).
 */
export interface PrivateWorkViewerStateDto {
  readonly workSlug: string;
  readonly isWorkAuthor: boolean;
  readonly canSelfWithdrawToDraft: boolean;
  readonly blindStageAliasCode: string | null;
  readonly ownAuthors: readonly PublicAuthorLinkDto[];
  readonly myMark: {
    readonly liked: boolean;
    readonly readStatus: WorkMarkRow["read_status"];
    readonly tags: readonly string[];
    readonly shortMemo: string;
    readonly isPublic: boolean;
    readonly authorSlug: string | null;
  } | null;
  readonly bubbles: readonly MarginBubbleViewDto[];
}
export type PrivateWorkViewerStateDTO = PrivateWorkViewerStateDto;

// ---------------------------------------------------------------------------
// 05 · CycleWheel, Continuous Event Volumes & D73 Capability Gate
// ---------------------------------------------------------------------------

export const EVENT_VISIBILITY_MODES = ["public_signed", "stage_anonymous"] as const;
export type EventVisibilityMode = (typeof EVENT_VISIBILITY_MODES)[number];

/**
 * Active V6.0 event capabilities (`05 §3.2`, `deferred/lab-deferred.md §0.1`).
 * All deferred experimental dimensions (online keyword draw, blind-draw pairing, cowrite pairing,
 * BP battle, rule snapshots, parallel/tree/map reading modes, match voting) MUST be rejected on save.
 */
export interface EventCapabilitiesConfigDto {
  readonly visibilityMode: EventVisibilityMode;
  readonly allowOfflineKeywordsDisplay?: boolean | undefined;
  /** Optional `/salon/threads/[id]` Creator Talk summary thread ID (`05 §3.1`, `D75`). */
  readonly talkSummaryThreadId?: string | null | undefined;
  readonly pairingMode?: "none" | undefined;
  readonly credentialMode?: "none" | undefined;
  readonly readingMode?: "standard" | undefined;
  readonly interactionMode?: "none" | undefined;
  readonly ruleSnapshotKind?: null | undefined;
}
export type EventCapabilitiesConfigDTO = EventCapabilitiesConfigDto;

export const eventCapabilitiesConfigSchema = z
  .object({
    visibilityMode: z.enum(EVENT_VISIBILITY_MODES),
    allowOfflineKeywordsDisplay: z.boolean().optional(),
    talkSummaryThreadId: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(/^[a-zA-Z0-9_-]+$/)
      .nullable()
      .optional(),
    pairingMode: z.literal("none").optional(),
    credentialMode: z.literal("none").optional(),
    readingMode: z.literal("standard").optional(),
    interactionMode: z.literal("none").optional(),
    ruleSnapshotKind: z.null().optional(),
  })
  .strict();

export function validateEventCapabilities(
  config: unknown,
): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  if (
    typeof config !== "object" ||
    config === null ||
    Array.isArray(config) ||
    Object.getPrototypeOf(config) !== Object.prototype
  ) {
    return { ok: false, reason: "capabilities config must be a plain JSON object" };
  }
  const parsed = eventCapabilitiesConfigSchema.safeParse(config);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      ok: false,
      reason: first?.message ?? "Deferred or invalid event capability configuration (V6.0 D73)",
    };
  }
  return { ok: true };
}

/**
 * Node in the 7-step sticky vertical `CycleWheel` (`>= 1024px`) and narrow `EditionStrip` (`< 1024px`) (`05 §3.1`, `D71`, `D74`).
 */
export interface CycleWheelItemDto {
  readonly slug: string;
  readonly href: string;
  readonly category: EventCategory;
  /** Main display glyph: `"10"` / `"09"` for PowlShaw editions, or season character `"冬"` / `"夏"` for events. */
  readonly primaryGlyph: string;
  /** Optional two-digit superscript year (`"26"`, `"25"`) for seasonal events. */
  readonly superscriptYear: string | null;
  readonly accessibleLabel: string;
  readonly status: EventStatus;
  readonly isCurrent: boolean;
}
export type CycleWheelItemDTO = CycleWheelItemDto;

export interface EventVolumeSectionDto {
  readonly sectionKey: string;
  readonly roundCode: string | null;
  readonly title: string;
  readonly trackVariant: TrackVariant;
  readonly entries: readonly WorkIndexListEntryDto[];
}
export type EventVolumeSectionDTO = EventVolumeSectionDto;

/**
 * Continuous single-page volume payload for `/powlshaw/[edition]` and `/events/[slug]` (`05 §3.1`).
 */
export interface EventVolumeViewDto {
  readonly event: EventDto;
  readonly wheelItems: readonly CycleWheelItemDto[];
  readonly keywords: readonly string[];
  readonly sections: readonly EventVolumeSectionDto[];
  readonly reviewsHref: string | null;
  readonly reviewCount: number;
  readonly anthologyWorkSlugs: readonly string[];
}
export type EventVolumeViewDTO = EventVolumeViewDto;

// ---------------------------------------------------------------------------
// 06 · Independent First-Class Reviews (/reviews & /reviews/[eventSlug])
// ---------------------------------------------------------------------------

export interface ReviewsIndexItemDto {
  readonly eventSlug: string;
  readonly eventTitle: string;
  readonly category: EventCategory;
  readonly displayCode: string;
  readonly status: EventStatus;
  readonly workCount: number;
  readonly reviewCount: number;
  readonly href: string;
}
export type ReviewsIndexItemDTO = ReviewsIndexItemDto;

/**
 * Overview payload for `/reviews` (`06 §3.1`, `D74`).
 */
export interface ReviewsIndexViewDto {
  readonly mainEvents: readonly ReviewsIndexItemDto[];
  readonly specialEvents: readonly ReviewsIndexItemDto[];
}
export type ReviewsIndexViewDTO = ReviewsIndexViewDto;

export interface ReviewMatrixCellDto {
  readonly reviewRef: string;
  readonly passVote: ReviewPassVote | null;
  readonly excerpt85: string;
}
export type ReviewMatrixCellDTO = ReviewMatrixCellDto;

export interface ReviewMatrixRowDto {
  readonly rowKey: string;
  readonly entry:
    | EventInternalWorkPlaceholderDto
    | {
        readonly kind: "work";
        readonly indexLabel: string;
        readonly workSlug: string;
        readonly withdrawn?: boolean;
        readonly trackVariant: TrackVariant;
        readonly title: string;
        readonly byline: PublicWorkBylinesDto;
      };
  readonly cellsByReviewerKey: Readonly<Record<string, ReviewMatrixCellDto>>;
  readonly voteSummary: {
    readonly passCount: number;
    readonly failCount: number;
    readonly abstainCount: number;
  };
}
export type ReviewMatrixRowDTO = ReviewMatrixRowDto;

/**
 * Single review entry for 2D Silk Canvas and Book Reader modes (`06 §3.1`, `06 §4 R1`).
 * Never exposes `reviewer_user_id`; `judgeAuthorLink` is non-null ONLY when explicitly bound to a public profile.
 */
export interface ReviewEntryViewDto {
  readonly reviewRef: string;
  /** Grouping key for silk trail highlighting (never a user ID!). */
  readonly reviewerTrailKey: string;
  readonly judgeDisplayName: string;
  readonly isBoundJudge: boolean;
  readonly judgeAuthorLink: PublicAuthorLinkDto | null;
  readonly publicProfile?: PublicAccountBadgeDto;
  readonly asSelf?: boolean;
  readonly editSource?: {
    readonly eventSlug?: string;
    readonly version: number;
    readonly markdown: string;
  };
  readonly publishedDateLabel: string;
  readonly bodyHtml: string;
  readonly excerpt60To85: string;
  readonly netWordCount: number;
  readonly canVerticalShort: boolean;
  readonly passVote: ReviewPassVote | null;
  readonly isEditableByViewer: boolean;
  readonly outgoingCitations: readonly {
    readonly citationRef: string;
    readonly targetReviewRef: string | null;
    readonly targetJudgeDisplayName: string | null;
    readonly targetWorkSlug: string | null;
    readonly targetWorkTitle: string | null;
    readonly citation: ReviewCitationDto;
  }[];
  readonly incomingCitations: readonly {
    readonly citationRef: string;
    readonly fromReviewRef: string;
    readonly fromJudgeDisplayName: string;
    readonly fromWorkSlug: string | null;
    readonly fromWorkTitle: string | null;
    readonly quotedExcerpt: string;
    readonly quotePrefix: string;
    readonly quoteSuffix: string;
    readonly targetParagraphIndex: number;
  }[];
  readonly seconds: readonly ReviewSecondDto[];
  readonly postscripts: readonly {
    readonly postscriptRef: string;
    readonly parentPostscriptRef?: string | null;
    readonly replyToDisplayAlias?: string | null;
    readonly postscript: ReviewPostscriptDto;
    readonly createdDateLabel: string;
  }[];
  readonly archivedRemovedReviews: readonly {
    readonly reviewRef: string;
    readonly removedLabel: string;
    readonly postscripts: readonly ReviewPostscriptDto[];
    readonly incomingCitationCount: number;
  }[];
}
export type ReviewEntryViewDTO = ReviewEntryViewDto;

export interface ReviewHotCitedParagraphDto {
  readonly paragraphIndex: number;
  readonly citationCount: number;
  readonly sampleExcerpt: string;
}
export type ReviewHotCitedParagraphDTO = ReviewHotCitedParagraphDto;

export interface ReviewWorkGroupDto {
  readonly groupKey: string;
  readonly work:
    | EventInternalWorkPlaceholderDto
    | {
        readonly kind: "work";
        readonly indexLabel: string;
        readonly workSlug: string;
        readonly withdrawn?: boolean;
        readonly trackVariant: TrackVariant;
        readonly title: string;
        readonly byline: PublicWorkBylinesDto;
        readonly reviewCount: number;
      };
  /** Paragraphs cited by `>= 2` reviewers in this round (`06 §3.1`, `D75`). */
  readonly hotCitedParagraphs: readonly ReviewHotCitedParagraphDto[];
  readonly reviews: readonly ReviewEntryViewDto[];
}
export type ReviewWorkGroupDTO = ReviewWorkGroupDto;

/**
 * Dual-mode composite DTO for `/reviews/[eventSlug]` (`06 §3.1`, `06 §6`, `D71`, `D74`).
 * - Desktop `>= 1024px` defaults to 2D Silk Canvas; `< 1024px` defaults to Magazine Reader;
 * - Write-review CTA is strictly rendered only when `viewerState?.canWriteReview === true` (null for guests);
 * - Anti-conformity folding is active when `isBeforeReviewDeadline` and viewer has not submitted for a given work.
 */
export interface ReviewEventViewDto {
  readonly event: EventDto;
  readonly enablePassTicket: boolean;
  readonly isBeforeReviewDeadline: boolean;
  readonly tracks: readonly {
    readonly slug: string;
    readonly name: string;
    readonly variant: TrackVariant;
    readonly isTeaRoom: boolean;
    readonly workCount: number;
    readonly reviewCount: number;
  }[];
  readonly activeTrackSlug: string;
  readonly reviewerTrails: readonly {
    readonly reviewerTrailKey: string;
    readonly judgeDisplayName: string;
    readonly authorLink: PublicAuthorLinkDto | null;
    readonly reviewCount: number;
  }[];
  readonly matrixRows: readonly ReviewMatrixRowDto[];
  readonly workGroups: readonly ReviewWorkGroupDto[];
  readonly teaRoomReviews: readonly ReviewEntryViewDto[];
  readonly nextCursor: string | null;
  readonly viewerState: {
    readonly canWriteReview: boolean;
    readonly submittedWorkSlugs: readonly string[];
    readonly mySelfWorkSlugs: readonly string[];
    readonly mySecondedReviewRefs: readonly string[];
    readonly myEditableReviewRefs: readonly string[];
    readonly myAuthoredReviewRefs?: readonly string[];
  } | null;
}
export type ReviewEventViewDTO = ReviewEventViewDto;

// ---------------------------------------------------------------------------
// 07 · Dual-Track Co-Reading & Single-Column Overlay Reading Room DTOs
// ---------------------------------------------------------------------------

export interface MarginBubbleViewDto {
  readonly bubbleRef: string;
  readonly publicProfile?: PublicAccountBadgeDto;
  readonly displayName: string;
  readonly authorSlug: string | null;
  readonly isMine: boolean;
  /** True when `anchor.paragraphIndex === CHAPTER_NOTE_PARAGRAPH_INDEX (-1)` (`07 §3.3`, `D75`). */
  readonly isChapterNote: boolean;
  readonly visibility: "co_reading_shared" | "private_self";
  readonly anchor: {
    readonly paragraphIndex: number;
    readonly start: number;
    readonly end: number;
    readonly exact: string;
    readonly prefix: string;
    readonly suffix: string;
  };
  readonly noteText: string;
  readonly isWithdrawnPlaceholder: boolean;
  readonly createdDateLabel: string;
  readonly updatedAt: string;
  readonly reactions: {
    readonly cleverCount: number;
    readonly cleverNames: readonly string[];
    readonly myClever: boolean;
    readonly agreeCount: number;
    readonly agreeNames: readonly string[];
    readonly myAgree: boolean;
  };
  readonly replies: readonly {
    readonly replyRef: string;
    readonly parentReplyRef?: string | null;
    readonly replyToDisplayName?: string | null;
    readonly displayName: string;
    readonly authorSlug: string | null;
    readonly publicProfile?: PublicAccountBadgeDto;
    readonly isMine: boolean;
    readonly contentText: string;
    readonly createdDateLabel: string;
  }[];
}
export type MarginBubbleViewDTO = MarginBubbleViewDto;

/**
 * Public cached overview for `/reading` and `/reading/[slug]` (`07 §3.2`, `07 §6`).
 * Strictly excludes member names and individual progress rows from public cache.
 */
export interface ReadingBookOverviewDto {
  readonly book: PublicReadingBookDto;
  readonly issueLabel: string | null;
  readonly totalChapters: number;
  readonly enrolledMemberCount: number;
  readonly totalSharedBubblesCount: number;
  readonly totalEssaysCount: number;
  readonly essays: readonly {
    readonly essayRef: string;
    readonly author: PublicAuthorLinkDto;
    readonly essay: PublicReadingEssayDto;
    readonly publishedDateLabel: string;
  }[];
}
export type ReadingBookOverviewDTO = ReadingBookOverviewDto;

/**
 * Private `<Suspense>` / `no-store` progress matrix for enrolled members on `/reading/[slug]` (`07 §3.2`).
 */
export interface ReadingProgressMatrixPrivateDto {
  readonly myEnrollment: {
    readonly lastChapterIndex: number;
    readonly lastScrollParagraph: number;
    readonly currentChapterIndex?: number;
    readonly currentScrollParagraph?: number;
    readonly currentScrollRatio?: number;
    readonly lastReadAt?: string;
    readonly readingSeconds?: number;
    readonly completedChapterIndices: readonly number[];
    readonly spoilerLockEnabled: boolean;
  } | null;
  readonly memberProgressRows: readonly {
    readonly displayName: string;
    readonly authorSlug: string | null;
    /** Omitted unless this pen links publicly to an active account. */
    readonly authorProfileSlug?: string;
    /** True strictly for the signed-in viewer's own enrollment row (`P1-16`). */
    readonly isSelf?: boolean;
    readonly completedChapterIndices: readonly number[];
    readonly lastChapterIndex: number;
    readonly readingSeconds?: number;
  }[];
}
export type ReadingProgressMatrixPrivateDTO = ReadingProgressMatrixPrivateDto;

export interface ReadingTocChapterDto {
  readonly chapterIndex: number;
  readonly title: string;
  readonly wordCount: number;
  readonly isCompleted: boolean;
  readonly isLockedBySpoiler: boolean;
  /** Must be `null` whenever `spoilerLockEnabled && chapterIndex > lastChapterIndex` (`07 §3.3`). */
  readonly bubbleDensityCount: number | null;
}
export type ReadingTocChapterDTO = ReadingTocChapterDto;

/**
 * Composite view DTO for `/reading/[slug]/[chapter]` single-column overlay reading room (`07 §3.3`, `D71`).
 */
export interface ReadingWorkbenchDto {
  readonly book: {
    readonly slug: string;
    readonly title: string;
    readonly bookAuthor: string;
    readonly accessMode: ReadingBookRow["access_mode"];
    readonly totalChapters: number;
  };
  readonly viewerEnrollment: {
    readonly isEnrolled: boolean;
    readonly canWriteBubbles: boolean;
    readonly lastChapterIndex: number;
    readonly lastScrollParagraph: number;
    readonly currentChapterIndex?: number;
    readonly currentScrollParagraph?: number;
    readonly currentScrollRatio?: number;
    readonly lastReadAt?: string;
    readonly readingSeconds?: number;
    readonly completedChapterIndices: readonly number[];
    readonly spoilerLockEnabled: boolean;
  };
  readonly tocChapters: readonly ReadingTocChapterDto[];
  readonly currentChapter: {
    readonly chapterIndex: number;
    readonly title: string;
    readonly sanitizedHtml: string;
    readonly wordCount: number;
    readonly prevChapterIndex: number | null;
    readonly nextChapterIndex: number | null;
    readonly isFinalChapter: boolean;
  };
  readonly bubbles: readonly MarginBubbleViewDto[];
  readonly coReaderOptions: readonly {
    readonly displayName: string;
    readonly count: number;
  }[];
}
export type ReadingWorkbenchDTO = ReadingWorkbenchDto;

/**
 * Helper to project TOC chapters while strictly masking future bubble density counts under spoiler lock (`07 §3.3`).
 */
export function maskSpoilerChapterDensity(
  chapters: readonly {
    readonly chapterIndex: number;
    readonly title: string;
    readonly wordCount: number;
    readonly bubbleCount: number;
  }[],
  enrollment: {
    readonly isEnrolled: boolean;
    readonly spoilerLockEnabled: boolean;
    readonly lastChapterIndex: number;
    readonly completedChapterIndices: readonly number[];
  },
): ReadingTocChapterDto[] {
  const completedSet = new Set<number>(enrollment.completedChapterIndices);
  return chapters.map((ch) => {
    const isLockedBySpoiler =
      enrollment.isEnrolled &&
      enrollment.spoilerLockEnabled &&
      ch.chapterIndex > enrollment.lastChapterIndex;
    return {
      chapterIndex: ch.chapterIndex,
      title: ch.title,
      wordCount: ch.wordCount,
      isCompleted: completedSet.has(ch.chapterIndex),
      isLockedBySpoiler,
      bubbleDensityCount: isLockedBySpoiler ? null : ch.bubbleCount,
    };
  });
}

// ---------------------------------------------------------------------------
// 08 · Salon (NOTES / THREADS) & Static Lab Hall (/lab) Composite DTOs
// ---------------------------------------------------------------------------

export const SALON_THREADS_SMART_FILTERS = [
  "all",
  "lists",
  "single_work",
  "anthology",
  "free",
] as const;
export type SalonThreadsSmartFilter = (typeof SALON_THREADS_SMART_FILTERS)[number];

export interface SalonPostListItemDto {
  readonly postRef: string;
  readonly visibility: SalonPostRow["visibility"];
  readonly post: PublicSalonPostDto;
  readonly collapsedReason: string | null;
  readonly canEdit: boolean;
  readonly canDelete: boolean;
  /** True when the viewer (`admin` or `moderation` grant) may pin/unpin this salon post. */
  readonly canPin?: boolean;
  /** True when `referencedWorks.length >= 3` (activates one-click anthology trigger, `08 §3.1`, `D71`). */
  readonly hasAnthologyBundle: boolean;
  readonly replies: readonly {
    readonly floorNumber: number;
    readonly replyRef: string;
    readonly parentReplyRef?: string | null;
    readonly parentFloorNumber?: number | null;
    readonly replyToDisplayName?: string | null;
    readonly reply: PublicSalonReplyDto;
    readonly isOriginalPoster: boolean;
    readonly postedOn: string;
    readonly canDelete: boolean;
  }[];
}
export type SalonPostListItemDTO = SalonPostListItemDto;

/**
 * Dual-cabin portal DTO for `/salon` (`08 §3.1`: 5-col `NOTES` + 7-col `THREADS`).
 */
export interface SalonPortalViewDto {
  readonly latestNotes: readonly SalonPostListItemDto[];
  readonly latestThreads: readonly SalonPostListItemDto[];
}
export type SalonPortalViewDTO = SalonPortalViewDto;

/**
 * Dedicated `/salon/notes` micro-stream DTO with monthly timeline rail (`08 §3.2`).
 */
export interface SalonNotesViewDto {
  readonly activeMonth: string | null;
  readonly monthlyCounts: readonly {
    readonly yearMonth: string;
    readonly count: number;
  }[];
  readonly items: readonly SalonPostListItemDto[];
  readonly nextCursor: string | null;
}
export type SalonNotesViewDTO = SalonNotesViewDto;

/**
 * Dedicated `/salon/threads` catalog DTO (`08 §3.3`).
 */
export interface SalonThreadsViewDto {
  readonly smartFilter: SalonThreadsSmartFilter;
  readonly sort: "activity" | "created";
  readonly items: readonly SalonPostListItemDto[];
  readonly nextCursor: string | null;
}
export type SalonThreadsViewDTO = SalonThreadsViewDto;

/**
 * Thread detail DTO for `/salon/threads/[id]` (`08 §3.3`: `#01/#02` floors, quote-selection, OP-only filter).
 */
export interface SalonThreadDetailViewDto {
  readonly item: SalonPostListItemDto;
  readonly singleWorkCard: SalonWorkMicroCardDto | null;
  readonly anthologyWorks: readonly SalonWorkMicroCardDto[];
}
export type SalonThreadDetailViewDTO = SalonThreadDetailViewDto;

/**
 * Static non-clickable catalog item on `/lab` (`08 §3.4`, `D73`).
 */
export interface LabCatalogItemDto {
  readonly id: LabCatalogId;
  readonly title: string;
  readonly lead: string;
  readonly status: LabCatalogStatus;
  readonly statusLabel: string;
}
export type LabCatalogItemDTO = LabCatalogItemDto;

export interface LabHallViewDto {
  readonly eyebrow: string;
  readonly title: string;
  readonly lead: string;
  readonly items: readonly LabCatalogItemDto[];
}
export type LabHallViewDTO = LabHallViewDto;
