import type {
  DayReadingPaper,
  ExtraDimLevel,
  HighlightColor,
  HighlightStyle,
  InterfacePaper,
  NightReadingPaper,
  PageTurnMode,
  ThemePreference,
  WritingDirection,
} from "@/lib/v3-tokens";

export type BookFormat =
  "EPUB" | "FIXED_EPUB" | "TXT" | "MD" | "CBZ" | "ZIP" | "MOBI" | "AZW3" | "COREADING";

export type ShelfBookOrigin = "local" | "coreading";
export type TxtEncoding = "auto" | "utf-8" | "gb18030" | "big5" | "shift_jis";
export type StorageMode = "copy" | "link";
export type FileBindingStatus = "ready" | "missing" | "permission_lost" | "changed" | "offline";

export interface TextLocator {
  readonly chapterIndex: number;
  readonly chapterKey?: string;
  readonly paragraphIndex: number;
  readonly offsetUtf16: number;
}

export interface ReadingProgress {
  readonly chapterIndex: number;
  readonly chapterKey: string;
  readonly chapterTitle: string;
  readonly paragraphIndex?: number;
  readonly offsetUtf16?: number;
  readonly progressPercent: number;
  readonly completedChapterKey?: string;
  readonly elapsedSeconds?: number;
}

export interface BookmarkInput {
  readonly chapterIndex: number;
  readonly chapterKey: string;
  readonly chapterTitle: string;
  readonly paragraphIndex?: number;
  readonly offsetUtf16?: number;
  readonly excerpt: string;
  readonly bookmarkId?: string;
}

export interface ShelfBook {
  readonly id: string;
  readonly origin: ShelfBookOrigin;
  readonly stableIdentity: string;
  readonly title: string;
  readonly author: string;
  readonly description?: string;
  readonly publisher?: string;
  readonly isbn?: string;
  readonly language?: string;
  readonly format: BookFormat;
  readonly txtEncoding?: TxtEncoding;
  readonly coverUrl?: string | null;
  readonly coverAspectRatio?: number;
  readonly groupIds: readonly string[];
  readonly storageMode: StorageMode;
  readonly bindingStatus: FileBindingStatus;
  readonly currentChapterIndex: number;
  readonly currentChapterTitle: string;
  readonly currentLocator?: TextLocator | null;
  readonly furthestLocator?: TextLocator | null;
  readonly totalChapters: number;
  readonly completedChapterKeys: readonly string[];
  readonly progressPercent: number;
  readonly isFinished: boolean;
  readonly lastOpenedAt?: string | null;
  readonly importedAt: string;
  readonly fileSizeBytes: number;
  readonly offlineReady: boolean;
  readonly coReadingBookId?: string;
  readonly coReadingSlug?: string;
  readonly coReadingTakenDown?: boolean;
  readonly hideAnnotations?: boolean;
  readonly bookMemo?: string;
}

export interface ShelfGroup {
  readonly id: string;
  readonly name: string;
  readonly sortOrder: number;
  readonly bookCount: number;
}

export type ReaderWindowRequest =
  | { mode: "contents" }
  | { mode: "open"; chapterIndex: number; chapterKey?: string }
  | { mode: "chapter"; chapterIndex: number };

export interface ReaderChapterWindow {
  readonly toc?: readonly Pick<ReaderChapter, "index" | "title" | "key">[];
  readonly chapters?: readonly ReaderChapter[];
  readonly windowId?: string;
}

export type ReaderWindow = ReaderChapterWindow;

export interface ReaderChapter {
  /** Directory entry. Resolve its body before navigating to it. */
  readonly deferred?: true;
  readonly index: number;
  readonly key: string;
  readonly title: string;
  readonly html: string;
  readonly paragraphs: readonly ReaderParagraph[];
  readonly wordCount: number;
  readonly imageUrl?: string;
  readonly imageWidth?: number;
  readonly imageHeight?: number;
}

export interface ReloadedTxt {
  readonly chapters: readonly ReaderChapter[];
  readonly marks: readonly ReaderHighlightMark[];
  readonly bookmarks: readonly ReaderBookmark[];
}

export interface ReaderParagraph {
  readonly index: number;
  readonly id: string;
  readonly text: string;
  readonly hasHeimu?: boolean;
  readonly footnotes?: readonly {
    readonly id: string;
    readonly label: string;
    readonly body: string;
    readonly startUtf16?: number;
    readonly endUtf16?: number;
  }[];
  readonly imageUrl?: string;
  readonly imageAlt?: string;
}

export interface MarkSpan {
  readonly paragraphIndex: number;
  readonly startUtf16: number;
  readonly endUtf16: number;
}

export interface ReaderHighlightMark {
  /** A multi-paragraph mark is still one annotation. The first span also fills
   * the legacy position fields. The quotation joins the spans with newlines. */
  readonly spans?: readonly MarkSpan[];
  readonly id: string;
  readonly partition?: "personal" | "account";
  readonly bookId: string | null;
  readonly bookTitle: string;
  readonly bookAuthor: string;
  readonly chapterIndex: number;
  readonly chapterKey: string;
  readonly chapterTitle: string;
  readonly paragraphIndex: number;
  readonly startUtf16: number;
  readonly endUtf16: number;
  readonly exact: string;
  readonly prefix: string;
  readonly suffix: string;
  readonly color: HighlightColor;
  readonly style: HighlightStyle;
  readonly note: string;
  readonly visibility: "private_self" | "public";
  readonly anchorState: "attached" | "needs_relocation" | "detached";
  readonly originLabel?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ReaderBookmark {
  readonly id: string;
  readonly bookmarkId?: string;
  readonly bookId: string;
  readonly chapterIndex: number;
  readonly chapterKey: string;
  readonly chapterTitle: string;
  readonly paragraphIndex?: number;
  readonly offsetUtf16?: number;
  /** Bookmark output uses startUtf16 for the offset supplied as offsetUtf16. */
  readonly startUtf16?: number;
  readonly excerpt: string;
  readonly createdAt: string;
}

export interface ReaderTypographyPrefs {
  readonly fontSizePx: number;
  readonly lineHeight: number;
  readonly marginPreset: "compact" | "standard" | "wide";
  readonly fontKey: string;
  readonly usePublisherStyles: boolean;
  readonly dayPaper: DayReadingPaper;
  readonly nightPaper: NightReadingPaper;
  readonly extraDim: ExtraDimLevel;
  readonly pageTurnMode: PageTurnMode;
  readonly writingDirection: WritingDirection;
  readonly twoColumnDesktop: boolean;
  readonly oneHandNextOnly: boolean;
  readonly showHeaderFooterMeta: boolean;
  readonly immersiveHideStatusBar: boolean;
  readonly volumeKeyTurn: boolean;
  readonly defaultHighlightStyle: HighlightStyle;
}

/** Only explicitly changed fields shadow the global reader preferences. */
export interface BookTypographyOverride {
  readonly fontFamily?: ReaderTypographyPrefs["fontKey"];
  readonly fontSizePx?: number;
  readonly lineHeight?: number;
  readonly marginLevel?: ReaderTypographyPrefs["marginPreset"];
  readonly layoutMode?: WritingDirection;
  readonly pageTurnAnimation?: PageTurnMode;
  readonly spreadColumns?: 1 | 2;
  readonly usePublisherStyles?: boolean;
}

export interface BookJourneySummary {
  readonly bookId: string;
  readonly totalCreditedSeconds: number;
  readonly recentSessions: readonly {
    readonly startedAt: string;
    readonly endedAt: string;
    readonly seconds: number;
  }[];
  readonly markCount: number;
  readonly noteCount: number;
  readonly chaptersTotal: number;
  readonly chaptersCompleted: number;
  readonly chapterItems?: readonly {
    readonly index: number;
    readonly key: string;
    readonly title: string;
    readonly completed: boolean;
  }[];
  readonly nextCursor?: number | null;
}

export interface WishItem {
  readonly key: string;
  readonly sourceKind: "coreading" | "booklist" | "salon_collection" | "salon_work";
  readonly sourceId: string;
  readonly title: string;
  readonly author?: string;
  readonly workSlug?: string;
  readonly postId?: string;
  readonly bookId?: string;
  readonly createdAt: string;
}

export interface AppearancePrefs {
  readonly themePreference: ThemePreference;
  readonly interfacePaper: InterfacePaper;
  readonly paperMist: boolean;
  readonly largeText: boolean;
}

export interface SearchHit {
  readonly bookId: string;
  readonly bookTitle: string;
  readonly chapterIndex: number;
  readonly chapterTitle: string;
  readonly paragraphIndex: number;
  readonly snippet: string;
  readonly matchTerm: string;
}

export interface UserSession {
  readonly authenticated: boolean;
  readonly userId: string;
  readonly accountScope: string;
  readonly username: string;
  readonly displayName: string;
  readonly bio: string;
  readonly avatarUrl: string | null;
  readonly role: string;
  readonly primaryPenName: string;
  readonly authorSlug?: string | null;
}

export interface DeviceSessionInfo {
  readonly id: string;
  readonly deviceLabel: string;
  readonly devicePlatform: string;
  readonly appVersion: string;
  readonly lastSeenAt: string;
  readonly isCurrent: boolean;
}

export interface CoReadingBookSummary {
  readonly id: string;
  readonly slug: string;
  readonly editionNo: string;
  readonly title: string;
  readonly author: string;
  readonly description: string;
  readonly coverUrl: string | null;
  readonly status: "active" | "concluded" | "taken_down";
  readonly enrolled: boolean;
  readonly enrolledCount: number;
  readonly bubbleCount: number;
  readonly essayCount: number;
  readonly totalChapters: number;
  readonly viewerCompletedChapters: number;
  readonly viewerCurrentChapter: number;
  readonly offlineCached: boolean;
  readonly concludedAt?: string | null;
}

interface CoReadingQuoteAnchor {
  readonly charOffsetStart?: number | null;
  readonly charOffsetEnd?: number | null;
  readonly quotePrefix?: string | null;
  readonly quoteSuffix?: string | null;
}

export interface CoReadingBubbleInput extends CoReadingQuoteAnchor {
  readonly bookId: string;
  readonly chapterIndex: number;
  readonly paragraphIndex: number;
  readonly quoteText: string;
  readonly body: string;
  readonly visibility: "public" | "private_self";
}

export type MarginBubble = CoReadingBubbleItem;

export interface CoReadingBubbleItem extends CoReadingQuoteAnchor {
  readonly isMine?: boolean;
  readonly revision?: number;
  readonly isWithdrawnPlaceholder?: boolean;
  readonly id: string;
  readonly bookId: string;
  readonly chapterIndex: number;
  readonly paragraphIndex: number;
  readonly quoteText: string;
  readonly body: string;
  readonly authorName: string;
  readonly authorAvatarUrl: string | null;
  readonly authorFilterKey: string;
  readonly visibility: "public" | "private_self";
  readonly likeCount: number;
  readonly viewerLiked: boolean;
  readonly createdAt: string;
  readonly replies: readonly {
    readonly id: string;
    readonly authorName: string;
    readonly authorAvatarUrl: string | null;
    readonly body: string;
    readonly createdAt: string;
  }[];
}

export interface CoReadingEssayItem {
  readonly revision?: number;
  readonly id: string;
  readonly bookId: string;
  readonly title: string;
  readonly authorName: string;
  readonly authorAvatarUrl: string | null;
  readonly excerpt: string;
  readonly body: string;
  readonly hasSpoilerWarning: boolean;
  readonly quoteCountChars: number;
  readonly updatedAt: string;
}

export interface CoReadingMatrixRow {
  readonly readerFilterKey: string;
  readonly readerName: string;
  readonly avatarUrl: string | null;
  readonly currentChapterIndex: number;
  readonly completedChapterIndices: readonly number[];
  readonly totalMinutes: number;
}

export interface CircleExcerptInput {
  readonly bookId?: string;
  readonly bookTitle: string;
  readonly bookAuthor: string;
  readonly quoteText: string;
  readonly commentary: string;
  readonly policyMask: number;
  /** Percentage points, 0–100. Only sent with the progress policy bit. */
  readonly progressPercent?: number;
}

/** 只含已展开的页；hasMore 表示还有更早的内容。 */
export interface TimelineCursor {
  readonly sortKey: string | number;
  readonly id: string;
}

export interface ListCacheNotice {
  readonly stale: boolean;
  readonly cachedAt?: string;
  readonly reason?: string;
}

export interface Timeline<T> {
  readonly nextCursor?: TimelineCursor | null;
  readonly items: readonly T[];
  readonly hasMore: boolean;
  readonly cache?: ListCacheNotice;
}

export interface CircleFeedEntry {
  readonly lastReplyAt?: string | null;
  readonly visibility?: string;
  readonly revision?: number;
  readonly isWithdrawnPlaceholder?: boolean;
  readonly id: string;
  readonly kind: "coreading_bubble" | "local_excerpt" | "book_list";
  readonly authorName: string;
  readonly authorAvatarUrl: string | null;
  readonly createdAt: string;
  readonly quoteText?: string;
  readonly commentary: string;
  readonly bookTitle?: string;
  readonly bookAuthor?: string;
  readonly bookCoverUrl?: string | null;
  readonly progressPercent?: number | null;
  readonly chapterLabel?: string;
  readonly coReadingSlug?: string;
  readonly listTitle?: string;
  readonly listItems?: readonly {
    readonly title: string;
    readonly author: string;
    readonly coverUrl?: string | null;
    readonly recommendation: string;
  }[];
  readonly likeCount: number;
  readonly viewerLiked: boolean;
  readonly replyCount: number;
  readonly replies: readonly {
    readonly id: string;
    readonly authorName: string;
    readonly authorAvatarUrl?: string | null;
    readonly body: string;
    readonly createdAt: string;
  }[];
}

export type LocalBackupRequest =
  { action: "preview" } | { action: "cancel" | "restore" | "notes" | "undo"; ticket: string };

export interface BackupPreview {
  readonly restored: false;
  readonly ticket: string;
  readonly preview: {
    readonly books: number;
    readonly marks: number;
    readonly groups: number;
    readonly originals: number;
    readonly conflicts: number;
    readonly removed: number;
    readonly invalidBooks: number;
    readonly notes: { matched: number; duplicates: number; unmatched: number };
  };
}

export type LocalBackupPreview = BackupPreview;

export type LocalBackupImportResult =
  | BackupPreview
  | { restored: false; cancelled: true }
  | { restored: false; undone: number; kept: number }
  | ByosRestoreResult;

export interface ByosRestoreResult {
  readonly restored: true;
  readonly booksRestored: number;
  readonly marksRestored: number;
  readonly groupsRestored: number;
  readonly partial?: boolean;
  readonly booksFailed?: number;
  readonly failedBookIds?: string[];
  readonly conflicts?: readonly SyncConflictItem[];
  readonly undoTicket?: string;
}

export interface PowlshawBulletinItem {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly body: string;
  readonly pinned: boolean;
  readonly publishedAt: string;
}

export type SalonSortOption = "recent" | "reply";

export interface SalonPost {
  readonly repliesNextCursor?: string | TimelineCursor | null;
  readonly visibility?: string;
  readonly id: string;
  readonly kind: "folio" | "note" | "thread";
  readonly title: string;
  readonly summary: string;
  readonly body: string;
  readonly sanitizedHtml?: string;
  readonly authorName: string;
  readonly authorAvatarUrl: string | null;
  readonly categoryLabel: string;
  readonly prefixTag?: string | null;
  readonly folioType?: "official_work" | "personal_collection";
  readonly workSlug?: string;
  readonly quoteText?: string;
  readonly sourceWork?: {
    readonly slug: string;
    readonly title: string;
    readonly penName: string;
    readonly chapterSlug?: string;
  } | null;
  readonly linkedWorks?: readonly {
    readonly slug: string;
    readonly title: string;
    readonly penName: string;
    readonly trackLabel?: string;
  }[];
  readonly publishedMonth?: string;
  readonly likeCount: number;
  readonly viewerLiked: boolean;
  readonly entryCount?: number;
  readonly replyCount: number;
  readonly lastReplyAt?: string | null;
  readonly pinned?: boolean;
  readonly pendingSync?: boolean;
  readonly createdAt: string;
  readonly replies: readonly {
    readonly id: string;
    readonly parentRef?: string | null;
    readonly authorName: string;
    readonly authorAvatarUrl?: string | null;
    readonly body: string;
    readonly createdAt: string;
  }[];
}

export type SalonPostItem = SalonPost;

export interface ApiOriginInfo {
  readonly origin: string;
  readonly defaultOrigin: string;
  readonly isCustom: boolean;
}

export interface ApiConnectionProbeResult {
  readonly ok: boolean;
  readonly baseUrl: string;
  readonly latencyMs: number;
  readonly serverVersion?: string;
  readonly errorCode?: string;
  readonly message: string;
}

export interface AppUpdateInfo {
  readonly status: "available" | "current" | "unavailable";
  readonly currentVersion: string;
  readonly latestVersion: string;
  readonly hasUpdate: boolean;
  readonly tagName: string;
  readonly title: string;
  readonly notesSummary: readonly string[];
  readonly publishedAt: string | null;
  readonly downloadUrl: string | null;
  readonly releaseUrl: string | null;
}

export interface ByosConnectionTestResult {
  readonly ok: boolean;
  readonly latencyMs?: number;
  readonly detail?: string;
  readonly errorCode?: string;
  readonly message?: string;
}

export interface LibraryEventEdition {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly editionNumber: string;
  readonly kind: "contest" | "event";
  readonly theme: string;
  readonly workCount: number;
}

export interface LibraryWorkSummary {
  readonly id: string;
  readonly slug: string;
  readonly editionSlug: string;
  readonly ordinal: string;
  readonly title: string;
  readonly penName: string;
  readonly trackLabel: string;
  readonly wordCount: number;
}

export interface LibraryWorkContent extends LibraryWorkSummary {
  readonly allowBookshelf: false;
  readonly chapterSlug?: string | null;
  readonly sanitizedHtml: string;
  readonly subtitle?: string;
  readonly penNames: readonly string[];
  readonly editionTitle?: string;
  readonly updatedStampLabel?: string | null;
  readonly toc: readonly {
    readonly slug: string;
    readonly title: string;
    readonly ordinal: number;
    readonly wordCount?: number;
    readonly isCurrent: boolean;
  }[];
  readonly currentChapter: {
    readonly slug: string;
    readonly title: string;
    readonly ordinal: number;
    readonly prevChapterSlug: string | null;
    readonly nextChapterSlug: string | null;
  } | null;
  readonly sidenotes: readonly {
    readonly id: string;
    readonly anchorText?: string;
    readonly label?: string;
    readonly body: string;
    readonly authorName?: string;
  }[];
  readonly backlinks: readonly {
    readonly id: string;
    readonly kind: "folio" | "event" | "thread" | "note";
    readonly title: string;
    readonly subtitle?: string;
    readonly targetSlug?: string;
    readonly trackSlug?: string;
    readonly postId?: string;
  }[];
  readonly adjacent: {
    readonly prev: {
      readonly slug: string;
      readonly title: string;
      readonly penName: string;
    } | null;
    readonly next: {
      readonly slug: string;
      readonly title: string;
      readonly penName: string;
    } | null;
  };
  readonly comments: readonly {
    readonly id: string;
    readonly authorName: string;
    readonly authorAvatarUrl?: string | null;
    readonly body: string;
    readonly createdAt: string;
  }[];
  readonly paragraphs: readonly ReaderParagraph[];
}

export interface InboxMessage {
  readonly id: string;
  readonly kind: "bubble_reply" | "like" | "salon_reply" | "system";
  readonly title: string;
  readonly preview: string;
  readonly read: boolean;
  readonly createdAt: string;
}

export interface ReadingDayStat {
  readonly date: string;
  readonly minutes: number;
  readonly booksRead: readonly string[];
}

export interface ReadingStatsSummary {
  readonly totalMinutes: number;
  readonly monthActiveDays: number;
  readonly finishedCount: number;
  readonly notesCount: number;
  readonly days: readonly ReadingDayStat[];
}

export type ByosProviderKind = "webdav" | "s3" | "gdrive" | "onedrive";

export interface ByosSyncConfigInput {
  readonly provider: ByosProviderKind;
  readonly endpointUrl?: string;
  readonly bucket?: string;
  readonly region?: string;
  readonly username?: string;
  readonly secret?: string;
  readonly syncBookFiles?: boolean;
  readonly autoSyncOnLaunch?: boolean;
}

export type LocalBackupExportResult =
  | { readonly status: "saved"; readonly filename: string; readonly bytes: number }
  | { readonly status: "cancelled" };

export type NotesExportResult =
  { readonly status: "saved"; readonly filename: string } | { readonly status: "cancelled" };

export interface ByosGdriveAuthStart {
  readonly started: boolean;
  readonly nonce: string;
  readonly expiresAtMs: number;
}

export interface ByosStatus {
  readonly available?: boolean;
  readonly connected: boolean;
  readonly provider: ByosProviderKind | null;
  readonly endpointLabel: string;
  readonly syncBookFiles: boolean;
  readonly autoSyncOnLaunch?: boolean;
  readonly lastSyncAt: string | null;
  readonly pendingOps: number;
  readonly conflicts: readonly SyncConflictItem[];
}

export interface SyncConflictItem {
  readonly id: string;
  readonly entityLabel: string;
  readonly bookTitle: string;
  readonly localText: string;
  readonly remoteText: string;
  readonly localUpdatedAt: string;
  readonly remoteUpdatedAt: string;
}

export interface StorageUsageBreakdown {
  readonly localBooksBytes: number;
  readonly coReadingCacheBytes: number;
  readonly coverThumbnailsBytes: number;
  readonly ftsIndexBytes: number;
}

export type AppLockState = "hidden" | "visible" | "idle";

export interface AppLockConfig {
  readonly enabled: boolean;
  readonly hasPin: boolean;
  readonly biometricSupported?: boolean;
  readonly biometricEnabled: boolean;
  readonly idleLockSeconds: number;
  readonly privacyMaskOnBackground: boolean;
  readonly hideTitleInShortcuts: boolean;
}

export interface SystemChromeState {
  readonly volumeTurnBlocked?: boolean;
  readonly surfaceHex: string;
  readonly isDarkIcons: boolean;
  readonly hideStatusBar: boolean;
  readonly revision: number;
}

export interface WatchRootItem {
  readonly failedCount?: number;
  readonly id: string;
  readonly path: string;
  readonly bookCount: number;
  readonly lastScannedAt: string | null;
}

export interface CustomReadingFont {
  readonly id: string;
  readonly name: string;
  readonly family: string;
  readonly fileName: string;
  readonly url: string;
  readonly bytes: number;
}

export interface PngSaveResult {
  readonly saved: boolean;
  readonly path?: string;
  readonly shared?: boolean;
  readonly copied?: boolean;
}

export interface RevocationEvent {
  readonly bookSlug?: string | null;
  readonly bookId: string;
  readonly bookRef: string;
  readonly status: string;
}
