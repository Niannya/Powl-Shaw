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
export type StorageMode = "copy" | "link";
export type FileBindingStatus = "ready" | "missing" | "permission_lost" | "changed" | "offline";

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
  readonly coverUrl?: string | null;
  readonly coverAspectRatio?: number;
  readonly groupIds: readonly string[];
  readonly storageMode: StorageMode;
  readonly bindingStatus: FileBindingStatus;
  readonly currentChapterIndex: number;
  readonly currentChapterTitle: string;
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

export interface ReaderChapter {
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

export interface ReaderParagraph {
  readonly index: number;
  readonly id: string;
  readonly text: string;
  readonly hasHeimu?: boolean;
  readonly footnotes?: readonly {
    readonly id: string;
    readonly label: string;
    readonly body: string;
  }[];
  readonly imageUrl?: string;
  readonly imageAlt?: string;
}

export interface ReaderHighlightMark {
  readonly id: string;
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
  readonly bookId: string;
  readonly chapterIndex: number;
  readonly chapterKey: string;
  readonly chapterTitle: string;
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

export interface CoReadingBubbleItem {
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

export interface CircleFeedEntry {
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
    readonly body: string;
    readonly createdAt: string;
  }[];
}

export interface PowlshawBulletinItem {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly body: string;
  readonly pinned: boolean;
  readonly publishedAt: string;
}

export interface SalonPostItem {
  readonly id: string;
  readonly kind: "folio" | "note" | "thread";
  readonly title: string;
  readonly summary: string;
  readonly body: string;
  readonly authorName: string;
  readonly authorAvatarUrl: string | null;
  readonly categoryLabel: string;
  readonly entryCount?: number;
  readonly replyCount: number;
  readonly pinned?: boolean;
  readonly pendingSync?: boolean;
  readonly createdAt: string;
  readonly replies: readonly {
    readonly id: string;
    readonly authorName: string;
    readonly body: string;
    readonly createdAt: string;
  }[];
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
  readonly subtitle?: string;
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

export interface ByosStatus {
  readonly connected: boolean;
  readonly provider: ByosProviderKind | null;
  readonly endpointLabel: string;
  readonly syncBookFiles: boolean;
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

export interface AppLockConfig {
  readonly enabled: boolean;
  readonly hasPin: boolean;
  readonly biometricEnabled: boolean;
  readonly idleLockSeconds: number;
  readonly privacyMaskOnBackground: boolean;
  readonly hideTitleInShortcuts: boolean;
}

export interface SystemChromeState {
  readonly surfaceHex: string;
  readonly isDarkIcons: boolean;
  readonly hideStatusBar: boolean;
  readonly revision: number;
}

export interface WatchRootItem {
  readonly id: string;
  readonly path: string;
  readonly bookCount: number;
  readonly lastScannedAt: string | null;
}
