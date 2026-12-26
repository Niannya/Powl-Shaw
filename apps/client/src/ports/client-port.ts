import { verifiedSpans } from "@/reader/mark-ranges";
import { useEffect, useRef } from "react";
import type {
  ApiConnectionProbeResult,
  ApiOriginInfo,
  AppLockState,
  BackupPreview,
  CustomReadingFont,
  ListCacheNotice,
  LocalBackupExportResult,
  LocalBackupImportResult,
  LocalBackupRequest,
  NotesExportResult,
  PngSaveResult,
  AppLockConfig,
  AppUpdateInfo,
  AppearancePrefs,
  BookJourneySummary,
  BookTypographyOverride,
  ByosGdriveAuthStart,
  ByosSyncConfigInput,
  ByosStatus,
  ByosConnectionTestResult,
  CircleExcerptInput,
  CircleFeedEntry,
  Timeline,
  TimelineCursor,
  CoReadingBookSummary,
  CoReadingBubbleInput,
  CoReadingBubbleItem,
  CoReadingEssayItem,
  CoReadingMatrixRow,
  DeviceSessionInfo,
  InboxMessage,
  LibraryEventEdition,
  LibraryWorkContent,
  LibraryWorkSummary,
  PowlshawBulletinItem,
  ReaderBookmark,
  ReaderChapterWindow,
  ReadingProgress,
  ReaderChapter,
  ReaderWindowRequest,
  ReaderHighlightMark,
  ReaderTypographyPrefs,
  ReadingStatsSummary,
  ReloadedTxt,
  SalonPostItem,
  SalonSortOption,
  SearchHit,
  ShelfBook,
  ShelfGroup,
  StorageMode,
  StorageUsageBreakdown,
  SystemChromeState,
  TxtEncoding,
  UserSession,
  WatchRootItem,
  WishItem,
} from "./types";

export const DEFAULT_APPEARANCE_PREFS: AppearancePrefs = {
  themePreference: "system",
  interfacePaper: "washi",
  paperMist: true,
  largeText: false,
};

export const DEFAULT_TYPOGRAPHY_PREFS: ReaderTypographyPrefs = {
  fontSizePx: 18,
  lineHeight: 1.85,
  marginPreset: "standard",
  fontKey: "default",
  usePublisherStyles: false,
  dayPaper: "default",
  nightPaper: "obsidian",
  extraDim: 0,
  pageTurnMode: "cover",
  writingDirection: "horizontal",
  twoColumnDesktop: true,
  oneHandNextOnly: false,
  showHeaderFooterMeta: true,
  immersiveHideStatusBar: false,
  volumeKeyTurn: false,
  defaultHighlightStyle: "fill",
};

export function isTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" && ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)
  );
}

export function nativePlatform() {
  if (!isTauriRuntime()) return "browser";
  if ("__PS_DESKTOP_CHROME__" in window) return "desktop";
  return (
    (window as Window & { __PS_MOBILE_OS__?: "ios" | "android" }).__PS_MOBILE_OS__ ?? "unknown"
  );
}

export function supportsSystemLookup(): boolean {
  const platform = nativePlatform();
  return (
    platform === "android" ||
    platform === "ios" ||
    (platform === "desktop" &&
      (window as Window & { __PS_DESKTOP_OS__?: string }).__PS_DESKTOP_OS__ === "macos")
  );
}

function errorNumber(value: unknown): number | undefined {
  if (typeof value === "string" && /^\d+$/.test(value)) value = Number(value);
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function authErrorRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function transportErrorCode(detail: string): string | undefined {
  if (/offline|internet_disconnected|network is unreachable|enetunreach/i.test(detail))
    return "offline";
  if (/timeout|timed[ _-]?out/i.test(detail)) return "timeout";
  if (/tls|ssl|certificate|handshake|cert_/i.test(detail)) return "tls_error";
  if (
    /dns|enotfound|eai_again|name_not_resolved|name resolution|unknown host|getaddrinfo/i.test(
      detail,
    )
  )
    return "dns_error";
  if (/network|failed to fetch|econn/i.test(detail))
    return globalThis.navigator?.onLine === false ? "offline" : "network_error";
  return undefined;
}

function normalizeAuthError(error: unknown, command: string): Error {
  const outer = authErrorRecord(error);
  const nested = authErrorRecord(outer.error);
  const message = [nested.message, outer.message, error].find((v) => typeof v === "string");
  const explicit = nested.code ?? outer.code;
  const raw = (typeof explicit === "string" ? explicit : (message ?? "")).trim();
  const http = /^(?:http[\s_:-]*)?([45]\d\d)\b/i.exec(raw);
  const status = errorNumber(outer.status) ?? errorNumber(nested.status) ?? errorNumber(http?.[1]);
  const limit = /^(?:rate_limited|too_many_requests|(?:http_)?429):\s*(\d+)$/i.exec(raw);
  const retryAfterSec =
    errorNumber(nested.retryAfterSec) ??
    errorNumber(outer.retryAfterSec) ??
    errorNumber(limit?.[1]);
  const publicCode = /^[a-z][a-z0-9_]{0,63}$/i.test(raw) ? raw : undefined;
  let code = publicCode;
  if (status && status >= 500) code = `http_${status}`;
  else if (status === 429 || limit || raw === "too_many_requests") code = "rate_limited";
  else if (status === 408) code = "timeout";
  else if (status === 401 && (!explicit || http))
    code = command === "auth_login" ? "invalid_credentials" : "unauthorized";
  else if (status && status >= 400 && !explicit) code = `http_${status}`;
  else if (
    !code ||
    code === "network_error" ||
    code === "request_failed" ||
    code.startsWith("auth_")
  )
    code = transportErrorCode(message ?? raw) ?? code;
  code ??= "request_failed";
  const publicMessage =
    code === "rate_limited" && retryAfterSec !== undefined ? `rate_limited:${retryAfterSec}` : code;
  return Object.assign(new Error(publicMessage), {
    code: explicit && publicCode && !http ? publicCode : code,
    ...(status !== undefined && { status }),
    ...(retryAfterSec !== undefined && { retryAfterSec }),
  });
}

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  try {
    return await invoke<T>(cmd, args);
  } catch (error) {
    if (cmd.startsWith("auth_") || cmd === "profile_update") throw normalizeAuthError(error, cmd);
    throw error;
  }
}

export interface ImportedBookInput {
  readonly title: string;
  readonly author: string;
  readonly format: ShelfBook["format"];
  readonly coverUrl?: string | null;
  readonly fileSizeBytes: number;
  readonly storageMode: StorageMode;
  readonly chapters: readonly ReaderChapter[];
}

type ListCacheEvent = { kind: string } & ListCacheNotice;

export interface ClientPort {
  // System chrome, predictive back & window
  applySystemChrome(state: SystemChromeState): Promise<void>;
  setSelectionMenuSuppressed(enabled: boolean): Promise<void>;
  savePng(filename: string, base64Png: string): Promise<PngSaveResult>;
  sharePng(
    filename: string,
    base64Png: string,
    bookKey?: string,
    scopeKey?: string,
  ): Promise<{ readonly shared: boolean }>;
  copyPng(
    filename: string,
    base64Png: string,
    bookKey?: string,
    scopeKey?: string,
  ): Promise<{ readonly copied: boolean }>;
  clearShareCacheForBook?(bookKey: string, scopeKey?: string): Promise<void>;
  listCustomFonts(): Promise<readonly CustomReadingFont[]>;
  importCustomFont(filename: string, base64Font: string): Promise<CustomReadingFont>;
  importCustomFontFile(file: File): Promise<CustomReadingFont>;
  importCustomFontFromPath?(path: string): Promise<CustomReadingFont>;
  removeCustomFont(id: string): Promise<void>;
  getApiOrigin(): Promise<ApiOriginInfo>;
  setApiOrigin(origin: string | null): Promise<ApiOriginInfo>;
  probeApiOrigin(origin?: string | null): Promise<ApiConnectionProbeResult>;
  subscribeListCache?(listener: (ev: ListCacheEvent) => void): () => void;
  setVolumeTurn(enabled: boolean): Promise<void>;
  resetPassword(input: {
    username: string;
    resetToken: string;
    newPassword: string;
  }): Promise<UserSession>;
  withdrawCoReadingBubble(bubbleId: string): Promise<void>;
  getCoReadingEssayDetail(essayId: string): Promise<CoReadingEssayItem>;
  setBackIntercept(enabled: boolean): Promise<void>;
  getAppearancePrefs(): Promise<AppearancePrefs>;
  saveAppearancePrefs(prefs: AppearancePrefs): Promise<void>;
  getTypographyPrefs(): Promise<ReaderTypographyPrefs>;
  saveTypographyPrefs(prefs: ReaderTypographyPrefs): Promise<void>;
  getBookTypography(bookId: string): Promise<BookTypographyOverride | null>;
  patchBookTypography(
    bookId: string,
    patch: BookTypographyOverride | null,
  ): Promise<BookTypographyOverride | null>;
  getBookJourney(bookId: string, cursor?: number): Promise<BookJourneySummary>;
  listWishes(): Promise<readonly WishItem[]>;
  setWish(input: { action: "add" | "remove"; item: WishItem }): Promise<readonly WishItem[]>;

  // Bookshelf & local library (ZERO demo books)
  listShelfBooks(): Promise<readonly ShelfBook[]>;
  listShelfGroups(): Promise<readonly ShelfGroup[]>;
  createShelfGroup(name: string): Promise<ShelfGroup>;
  deleteShelfGroup(groupId: string): Promise<void>;
  assignBooksToGroup(bookIds: readonly string[], groupId: string | null): Promise<void>;
  updateBookMetadata(
    bookId: string,
    patch: {
      title?: string;
      author?: string;
      description?: string;
      coverUrl?: string | null;
      bookMemo?: string;
    },
  ): Promise<ShelfBook | null>;
  markBooksFinished(bookIds: readonly string[], finished: boolean): Promise<void>;
  resetBookProgress(bookId: string): Promise<void>;
  removeBooks(bookIds: readonly string[]): Promise<void>;
  setBookHideAnnotations(bookId: string, hide: boolean): Promise<void>;
  importFromNativePicker(mode: StorageMode): Promise<readonly ShelfBook[]>;
  importFromNativeFolder(): Promise<readonly ShelfBook[]>;
  importBrowserFiles(files: readonly File[], mode: StorageMode): Promise<readonly ShelfBook[]>;
  relinkBookFile(bookId: string): Promise<ShelfBook | null>;
  listWatchRoots(): Promise<readonly WatchRootItem[]>;
  addWatchRoot(): Promise<WatchRootItem | null>;
  removeWatchRoot(id: string): Promise<void>;

  // Reader content, FTS5 search, progress, highlights & bookmarks
  loadBookWindow?(bookId: string, request: ReaderWindowRequest): Promise<ReaderChapterWindow>;
  releaseBookWindow?(bookId: string, windowId: string): Promise<void>;
  readerLoadWindow?(bookId: string, request: ReaderWindowRequest): Promise<ReaderChapterWindow>;
  readerReleaseWindow?(bookId: string, windowId: string): Promise<void>;
  loadBookChapters(bookId: string, chapterIndex?: number): Promise<readonly ReaderChapter[]>;
  reloadTxtEncoding(bookId: string, encoding: TxtEncoding): Promise<ReloadedTxt>;
  saveReadingProgress(params: ReadingProgress & { bookId: string }): Promise<ShelfBook | null>;
  searchFullText(query: string, bookId?: string): Promise<readonly SearchHit[]>;
  listMarks(bookId?: string): Promise<readonly ReaderHighlightMark[]>;
  upsertMark(
    mark: Omit<ReaderHighlightMark, "createdAt" | "updatedAt"> & {
      createdAt?: string;
      updatedAt?: string;
    },
  ): Promise<ReaderHighlightMark>;
  deleteMark(markId: string, partition?: "personal" | "account"): Promise<void>;
  listBookmarks(bookId: string): Promise<readonly ReaderBookmark[]>;
  toggleBookmark(input: Omit<ReaderBookmark, "id" | "createdAt">): Promise<boolean>;
  openSystemDictionary(term: string): Promise<boolean>;

  // Auth, devices & profile (100% native API)
  getCachedSession(): Promise<UserSession | null>;
  getSession(): Promise<UserSession | null>;
  loginNative(input: { identifier: string; password: string }): Promise<UserSession>;
  registerNative(input: {
    inviteCode: string;
    username: string;
    password: string;
    displayName: string;
  }): Promise<UserSession>;
  changePassword(input: { currentPassword: string; newPassword: string }): Promise<void>;
  logout(): Promise<void>;
  listDevices(): Promise<readonly DeviceSessionInfo[]>;
  revokeDevice(sessionId: string): Promise<void>;
  updateProfile(patch: {
    displayName?: string;
    bio?: string;
    avatarDataUrl?: string;
  }): Promise<UserSession>;

  // Co-reading room
  listCoReadingLobby(): Promise<readonly CoReadingBookSummary[]>;
  enrollCoReadingBook(bookId: string): Promise<void>;
  downloadCoReadingOffline(bookId: string): Promise<void>;
  listCoReadingMatrix(bookId: string): Promise<readonly CoReadingMatrixRow[]>;
  listCoReadingBubbles(
    bookId: string,
    chapterIndex: number,
  ): Promise<readonly CoReadingBubbleItem[]>;
  createCoReadingBubble(input: CoReadingBubbleInput): Promise<CoReadingBubbleItem>;
  replyCoReadingBubble(bubbleId: string, body: string): Promise<void>;
  toggleBubbleLike(bubbleId: string): Promise<void>;
  listCoReadingEssays(bookId: string): Promise<readonly CoReadingEssayItem[]>;
  saveCoReadingEssay(input: {
    bookId: string;
    revision?: number;
    title: string;
    body: string;
    hasSpoilerWarning: boolean;
  }): Promise<CoReadingEssayItem>;

  // Book circle
  listCircleFeed(
    filter: "all" | "coreading" | "excerpt" | "list",
    pages?: number,
    sort?: SalonSortOption,
    cursor?: TimelineCursor | null,
  ): Promise<Timeline<CircleFeedEntry>>;
  publishCircleExcerpt(input: CircleExcerptInput): Promise<CircleFeedEntry>;
  publishCircleBookList(input: {
    title: string;
    description: string;
    items: readonly { title: string; author: string; recommendation: string }[];
  }): Promise<CircleFeedEntry>;
  toggleCircleLike(entryId: string): Promise<void>;
  replyCircleEntry(entryId: string, body: string): Promise<void>;

  // PowlShaw independent space (Bulletins + Salon + Read-only Library — NEVER added to bookshelf)
  listBulletins(): Promise<readonly PowlshawBulletinItem[]>;
  listSalonPosts(
    kind: "folio" | "note" | "thread",
    month?: string,
    pages?: number,
    sort?: SalonSortOption,
    cursor?: TimelineCursor | null,
  ): Promise<Timeline<SalonPostItem>>;
  publishSalonNote(input: {
    title: string;
    body: string;
    categoryLabel: string;
    kind?: "note" | "thread";
  }): Promise<SalonPostItem>;
  getSalonPostDetail(postId: string, cursor?: string | TimelineCursor): Promise<SalonPostItem>;
  replySalonPost(postId: string, body: string, parentReplyId?: string): Promise<void>;
  listLibraryEditions(): Promise<readonly LibraryEventEdition[]>;
  listLibraryWorks(editionSlug?: string, query?: string): Promise<readonly LibraryWorkSummary[]>;
  loadLibraryWork(workSlug: string, chapterSlug?: string): Promise<LibraryWorkContent | null>;
  toggleSalonLike(postId: string): Promise<void>;

  // Inbox, stats, BYOS, backup, storage & privacy lock
  listInbox(): Promise<readonly InboxMessage[]>;
  markAllInboxRead(): Promise<void>;
  getReadingStats(): Promise<ReadingStatsSummary>;
  getByosStatus(): Promise<ByosStatus>;
  byosGdriveStartAuth(): Promise<ByosGdriveAuthStart>;
  startGoogleDriveAuth(): Promise<ByosGdriveAuthStart>;
  byosGdriveCancelAuth(nonce: string): Promise<void>;
  byosGdriveTakePendingCallback(): Promise<{ url: string | null }>;
  finishGoogleDriveAuth(input: {
    code: string;
    nonce: string;
    syncBookFiles?: boolean;
    autoSyncOnLaunch?: boolean;
  }): Promise<ByosStatus>;
  takePendingOAuthUrl(): Promise<string | null>;
  configureByos(input: ByosSyncConfigInput & { syncBookFiles: boolean }): Promise<ByosStatus>;
  testByosConnection(input: ByosSyncConfigInput): Promise<ByosConnectionTestResult>;
  triggerByosSync(): Promise<ByosStatus>;
  resolveByosConflict(
    conflictId: string,
    resolution: "keep_both" | "keep_local" | "keep_remote",
  ): Promise<ByosStatus>;
  disconnectByos(): Promise<ByosStatus>;
  importLocalBackup(request: LocalBackupRequest): Promise<LocalBackupImportResult>;
  backupPreviewLocal(): Promise<BackupPreview | { restored: false; cancelled: true }>;
  exportLocalBackup(includeOriginals: boolean): Promise<LocalBackupExportResult>;
  exportNotes(markdown: string): Promise<NotesExportResult>;
  exportNotesMarkdown(markdown: string): Promise<NotesExportResult>;
  getStorageUsage(): Promise<StorageUsageBreakdown>;
  clearCache(): Promise<StorageUsageBreakdown>;
  getAppLockConfig(): Promise<AppLockConfig>;
  saveAppLockConfig(config: AppLockConfig, newPin?: string): Promise<AppLockConfig>;
  verifyAppLockPin(pin: string): Promise<boolean>;
  setAppLockState(state: AppLockState): Promise<boolean>;
  checkForAppUpdate(fresh?: boolean): Promise<AppUpdateInfo>;
  openExternalUrl(url: string): Promise<void>;
}

// ============================================================================
// Local browser adapter used outside Tauri or as a fallback.
// ============================================================================
const LS_PREFIX = "ps_v3_";
const CURRENT_APP_VERSION = "3.0.3";

function browserPlatform(): string {
  if (typeof navigator === "undefined") return "windows";
  const ua = navigator.userAgent.toLowerCase();
  if (ua.includes("android")) return "android";
  if (ua.includes("iphone") || ua.includes("ipad")) return "ios";
  if (ua.includes("mac")) return "macos";
  if (ua.includes("linux")) return "linux";
  return "windows";
}

// Releases use a numeric major.minor.patch. Invalid metadata cannot confirm currency.
function releaseStatus(current: string, latest: string): AppUpdateInfo["status"] {
  const valid = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;
  if (!valid.test(current) || !valid.test(latest)) return "unavailable";
  const previous = current.split(".").map(Number);
  const candidate = latest.split(".").map(Number);
  if (![...previous, ...candidate].every(Number.isSafeInteger)) return "unavailable";
  for (const [i, part] of candidate.entries()) {
    const diff = part - previous[i]!;
    if (diff !== 0) return diff > 0 ? "available" : "current";
  }
  return "current";
}

function emptyAppUpdateInfo(): AppUpdateInfo {
  return {
    status: "unavailable",
    currentVersion: CURRENT_APP_VERSION,
    latestVersion: "",
    hasUpdate: false,
    tagName: "",
    title: "",
    notesSummary: [],
    publishedAt: null,
    downloadUrl: null,
    releaseUrl: null,
  };
}

function isStaticLoopbackPreview(): boolean {
  if (typeof window === "undefined") return false;
  const host = window.location.hostname.toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
}

function isAllowedExternalUrl(url: string): boolean {
  if (!/^https:\/\/[^\s\u0000-\u001f"'<>]+$/u.test(url)) return false;
  return (
    url.startsWith("https://powlshaw.com/") ||
    url.startsWith("https://github.com/Tzimtzum414/PowlShaw/")
  );
}

function lsGet<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(LS_PREFIX + key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function lsSetStrict(key: string, value: unknown): void {
  window.localStorage.setItem(LS_PREFIX + key, JSON.stringify(value));
}

// Keep the previous PIN, marks or group list if the companion write fails.
function lsSetPairStrict(key: string, value: unknown, otherKey: string, otherValue: unknown): void {
  const previous = window.localStorage.getItem(LS_PREFIX + key);
  lsSetStrict(key, value);
  try {
    lsSetStrict(otherKey, otherValue);
  } catch (error) {
    if (previous === null) window.localStorage.removeItem(LS_PREFIX + key);
    else window.localStorage.setItem(LS_PREFIX + key, previous);
    throw error;
  }
}

function lsSet(key: string, value: unknown): void {
  try {
    lsSetStrict(key, value);
  } catch {
    // ignore storage quota
  }
}

function uid(prefix: string): string {
  const rand =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().slice(0, 12)
      : Math.random().toString(36).slice(2, 14);
  return `${prefix}_${rand}`;
}

interface TxtSource {
  bytes: ArrayBuffer;
  lengths: number[];
}

// Store the immutable original once, outside the small shelf metadata quota.
// A decoder change only commits one localStorage item (the shelf) after the
// entire replacement view has been built. Cached chapters are disposable.
async function txtSource(id: string, value?: TxtSource | null): Promise<TxtSource | undefined> {
  if (typeof indexedDB === "undefined") {
    const key = LS_PREFIX + "txt_" + id;
    if (value === null) window.localStorage.removeItem(key);
    else if (value) {
      const bytes = new Uint8Array(value.bytes);
      let binary = "";
      for (let i = 0; i < bytes.length; i += 32768) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
      }
      window.localStorage.setItem(
        key,
        JSON.stringify({ bytes: btoa(binary), lengths: value.lengths }),
      );
    } else {
      const raw = window.localStorage.getItem(key);
      if (!raw) return;
      const saved = JSON.parse(raw) as { bytes: string; lengths: number[] };
      return {
        bytes: Uint8Array.from(atob(saved.bytes), (c) => c.charCodeAt(0)).buffer,
        lengths: saved.lengths,
      };
    }
    return;
  }
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(LS_PREFIX + "txt", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("originals");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      try {
        const tx = db.transaction("originals", value === undefined ? "readonly" : "readwrite");
        const store = tx.objectStore("originals");
        const read = value === undefined ? store.get(id) : null;
        if (value === null) store.delete(id);
        else if (value) store.put(value, id);
        tx.oncomplete = () => resolve(read?.result as TxtSource | undefined);
        tx.onabort = () => reject(tx.error);
      } catch (error) {
        reject(error);
      } finally {
        db.close();
      }
    };
  });
}

function detectTxtEncoding(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return "utf-16le";
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return "utf-16be";
  const first = bytes.findIndex((b) => b > 127 || b === 0);
  if (first < 0) return "utf-8";
  const sample = bytes.subarray(Math.max(0, first - 1), first + 65536);
  const stream = first + 65536 < bytes.length;
  if (first < 2 && sample[first] === 0) return first ? "utf-16le" : "utf-16be";
  let best = "gb18030";
  let score = -Infinity;
  for (const name of ["utf-8", "gb18030", "big5", "shift_jis"]) {
    try {
      const part = new TextDecoder(name, { fatal: true }).decode(sample, { stream });
      if (name === "utf-8") return name;
      const points =
        (part.match(/[。、「」！？，第章節节的了是我你這这個个們们說说ぁ-んァ-ヶ]/gu)?.length ??
          0) - (part.match(/[\ue000-\uf8ff\uff61-\uff9f]/gu)?.length ?? 0);
      if (points > score) {
        score = points;
        best = name;
      }
    } catch {
      // This sample is not valid in the candidate encoding.
    }
  }
  return best;
}

function decodeTxt(bytes: ArrayBuffer, encoding: TxtEncoding, layout?: number[]) {
  if (!["auto", "utf-8", "gb18030", "big5", "shift_jis"].includes(encoding)) {
    throw new Error("不支持此文本编码");
  }
  const label = encoding === "auto" ? detectTxtEncoding(new Uint8Array(bytes)) : encoding;
  const text = new TextDecoder(label, { fatal: encoding !== "auto" }).decode(bytes);
  if (!text.trim() || text.includes("\0")) throw new Error("无法读取文本");
  const heading =
    /^(?:第\s*[零〇两兩一二三四五六七八九十百千万萬0-9０-９]+\s*[部卷章节節回篇幕]|chapter\s+(?:\d+|[ivxlcdm]+\b)|序章|楔子|尾[声聲]|番外|#{1,6}\s+\S)/i;
  const groups: string[][] = [];
  let lines: string[] = [];
  let size = 0;
  for (const raw of text.split(/\r\n?|\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const split = layout
      ? lines.length === layout[groups.length]
      : heading.test(line) || size >= 1048576;
    if (lines.length && split) {
      groups.push(lines);
      lines = [];
      size = 0;
    }
    lines.push(line);
    size += line.length;
  }
  if (lines.length) groups.push(lines);
  if (
    layout &&
    (groups.length !== layout.length || groups.some((g, i) => g.length !== layout[i]))
  ) {
    throw new Error("无法保留原来的章节位置");
  }
  return plainChapters(
    groups.map((paras) => ({
      title: Array.from(paras[0]!.replace(/^#+/, "").trim()).slice(0, 100).join(""),
      paras,
    })),
  );
}

function quoteContext(chars: Iterable<string>): string {
  let remaining = 24;
  let result = "";
  for (const char of chars) {
    const units = char.length;
    if (units > remaining) break;
    remaining -= units;
    result += char;
  }
  return result;
}

function refreshTxtAnchor(mark: ReaderHighlightMark, line: string): ReaderHighlightMark | null {
  if (!mark.exact) return null;
  const quote = mark.exact;
  const first = line.indexOf(quote);
  if (first < 0) return null;
  let at = first;
  if (line.lastIndexOf(quote) !== first) {
    const prefix = typeof mark.prefix === "string" ? mark.prefix : "";
    const suffix = typeof mark.suffix === "string" ? mark.suffix : "";
    const context = `${prefix}${quote}${suffix}`;
    const contextAt = line.indexOf(context);
    if (contextAt >= 0 && line.lastIndexOf(context) === contextAt) {
      at = contextAt + prefix.length;
    } else {
      const original = mark.startUtf16;
      const contextStart = original - prefix.length;
      if (
        !Number.isSafeInteger(original) ||
        contextStart < 0 ||
        mark.endUtf16 !== original + quote.length ||
        line.slice(contextStart, contextStart + context.length) !== context
      )
        return null;
      at = original;
    }
  }
  const before = Array.from(line.slice(0, at)).reverse();
  const after = at + quote.length;
  return {
    ...mark,
    prefix: Array.from(quoteContext(before)).reverse().join(""),
    suffix: quoteContext(line.slice(after)),
    startUtf16: at,
    endUtf16: at + quote.length,
  };
}

function txtMark(
  mark: ReaderHighlightMark,
  chapters: readonly ReaderChapter[],
): ReaderHighlightMark {
  if (mark.anchorState === "detached" || !mark.exact) return mark;
  const chapter = chapters[mark.chapterIndex];
  const line = chapter?.paragraphs[mark.paragraphIndex]?.text;
  const relocated = mark.spans
    ? verifiedSpans(mark, new Map(chapter?.paragraphs.map((p) => [p.index, p])))
      ? mark
      : null
    : line
      ? refreshTxtAnchor(mark, line)
      : null;
  if (!chapter || !line || !relocated) {
    return { ...mark, anchorState: "needs_relocation" };
  }
  return {
    ...relocated,
    chapterTitle: chapter.title,
    chapterKey: chapter.key,
    anchorState: "attached",
  };
}

function normalizeBookmark(mark: ReaderBookmark): ReaderBookmark {
  const startUtf16 = mark.startUtf16 ?? mark.offsetUtf16 ?? 0;
  return { ...mark, startUtf16, offsetUtf16: startUtf16 };
}

function txtBookmark(mark: ReaderBookmark, chapters: readonly ReaderChapter[]): ReaderBookmark {
  const chapter = chapters[mark.chapterIndex];
  return chapter ? { ...mark, chapterKey: chapter.key, chapterTitle: chapter.title } : mark;
}

function previewBookmarks(bookId: string): ReaderBookmark[] {
  return lsGet<ReaderBookmark[]>("bookmarks", [])
    .filter((mark) => mark.bookId === bookId)
    .sort((a, b) => a.chapterIndex - b.chapterIndex)
    .map((mark) => {
      const position = /^rb:(\d+):(\d+):.+$/u.exec(mark.id);
      return normalizeBookmark({
        ...mark,
        bookmarkId: mark.id,
        paragraphIndex: mark.paragraphIndex ?? (position ? Number(position[1]) : 0),
        offsetUtf16: mark.offsetUtf16 ?? (position ? Number(position[2]) : 0),
      });
    });
}

function bookmarkCoordinate(value = 0): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("bookmark_invalid_position");
  return value;
}

function splitPlainTextToChapters(title: string, text: string): readonly ReaderChapter[] {
  const normalized = text.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const chapterHeadingRe =
    /^(?:第[一二三四五六七八九十百千万0-9]+[章节回卷部篇]|#{1,3}\s+|Chapter\s+\d+)/i;
  const rawChapters: { title: string; paras: string[] }[] = [];
  let current = { title: title || "正文", paras: [] as string[] };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (chapterHeadingRe.test(line)) {
      const cleanHeading = line.replace(/^#{1,3}\s+/, "");
      if (current.paras.length === 0 && rawChapters.length === 0) {
        current = { title: cleanHeading, paras: [] };
      } else {
        if (current.paras.length > 0) rawChapters.push(current);
        current = { title: cleanHeading, paras: [] };
      }
    } else {
      current.paras.push(line);
    }
  }
  if (current.paras.length > 0 || rawChapters.length === 0) {
    rawChapters.push(current);
  }

  return plainChapters(rawChapters);
}

function plainChapters(
  rawChapters: { title: string; paras: string[] }[],
): readonly ReaderChapter[] {
  return rawChapters.map((ch, idx) => {
    const paragraphs = ch.paras.map((p, pIdx) => ({
      index: pIdx,
      id: `ch-${idx}-p-${pIdx}`,
      text: p,
    }));
    const wordCount = ch.paras.reduce((sum, p) => sum + p.length, 0);
    return {
      index: idx,
      key: `ch-${idx + 1}`,
      title: ch.title,
      html: paragraphs
        .map((p) => {
          const safe = p.text
            .replaceAll("&", "&amp;")
            .replaceAll("<", "&lt;")
            .replaceAll(">", "&gt;");
          return `<p data-p="${p.index}">${safe}</p>`;
        })
        .join(""),
      paragraphs,
      wordCount,
    };
  });
}

export const circlePolicyBits = { title: 1, author: 2, progress: 16 } as const;

export function isProgressPercent(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100;
}

function sharedExcerpt({
  policyMask,
  progressPercent,
  ...input
}: CircleExcerptInput): CircleExcerptInput {
  const bits = circlePolicyBits;
  if (
    !Number.isInteger(policyMask) ||
    policyMask <= 0 ||
    (policyMask & (bits.title | bits.author | bits.progress)) !== policyMask
  ) {
    throw new Error("请至少选择一项公开信息。");
  }
  const shared = {
    ...input,
    policyMask,
    bookTitle: policyMask & bits.title ? input.bookTitle : "",
    bookAuthor: policyMask & bits.author ? input.bookAuthor : "",
  };
  if (!(policyMask & bits.progress)) return shared;
  if (!isProgressPercent(progressPercent)) throw new Error("无法读取这本书的阅读进度。");
  return { ...shared, progressPercent };
}

function browserTextFormat(file: File): "MD" | "TXT" {
  if (/\.(epub|cbz|zip|mobi|azw3)$/i.test(file.name)) throw new Error("native_required");
  if (file.type === "application/pdf" || /^(image|video|audio)\//.test(file.type))
    throw new Error("import_unsupported_format");
  if (/\.(md|markdown)$/i.test(file.name) || file.type === "text/markdown") return "MD";
  return "TXT";
}

async function nativeOnly(): Promise<never> {
  throw new Error("native_required");
}

function isExportCancelled(value: unknown): boolean {
  return (
    value !== null &&
    typeof value === "object" &&
    (("cancelled" in value && value.cancelled === true) ||
      ("status" in value && value.status === "cancelled"))
  );
}

function normalizeLocalBackupExport(value: unknown): LocalBackupExportResult {
  if (isExportCancelled(value)) return { status: "cancelled" };
  const result = value as { filename?: unknown; bytes?: unknown } | null;
  if (typeof result?.filename !== "string" || typeof result.bytes !== "number")
    throw new Error("backup_export_invalid_result");
  return { status: "saved", filename: result.filename, bytes: result.bytes };
}

function normalizeNotesExport(value: unknown): NotesExportResult {
  // Older versions of notes_export_markdown return null when the picker is dismissed.
  if (value === null || isExportCancelled(value)) return { status: "cancelled" };
  const result = value as { filename?: unknown } | undefined;
  if (typeof result?.filename !== "string") throw new Error("notes_export_invalid_result");
  return { status: "saved", filename: result.filename };
}

function previewAccount(): string | null {
  const session = lsGet<UserSession | null>("session", null);
  return session?.authenticated && session.accountScope
    ? JSON.stringify([session.accountScope, session.userId])
    : null;
}

function previewBookKey(book: ShelfBook): string {
  const scope = book.origin === "coreading" ? previewAccount() : "device";
  if (!scope || book.coReadingTakenDown) throw new Error("本书暂时无法查看");
  return JSON.stringify([scope, book.id]);
}

function previewTypography(
  bookId: string,
  patch?: BookTypographyOverride | null,
): BookTypographyOverride | null {
  const book = lsGet<ShelfBook[]>("books", []).find((b) => b.id === bookId);
  if (!book) return null;
  const key = `typography.v1:${previewBookKey(book)}`;
  if (patch === null) {
    window.localStorage.removeItem(LS_PREFIX + key);
    return null;
  }
  const stored = lsGet<BookTypographyOverride | null>(key, null);
  if (patch === undefined) return stored;
  if (typeof patch !== "object" || Array.isArray(patch)) throw new Error("本书排版设置无效");
  const validators: Record<keyof BookTypographyOverride, (v: unknown) => boolean> = {
    fontFamily: (v) =>
      typeof v === "string" &&
      /^(default|genryumin|fangsong|wenkai|system_sans|system_serif)$/.test(v),
    fontSizePx: (v) => typeof v === "number" && Number.isInteger(v) && v >= 13 && v <= 28,
    lineHeight: (v) => typeof v === "number" && v >= 1 && v <= 3,
    marginLevel: (v) => v === "compact" || v === "standard" || v === "wide",
    layoutMode: (v) => v === "horizontal" || v === "vertical-rl",
    pageTurnAnimation: (v) => v === "cover" || v === "slide" || v === "none" || v === "scroll",
    spreadColumns: (v) => v === 1 || v === 2,
    usePublisherStyles: (v) => typeof v === "boolean",
  };
  for (const [field, value] of Object.entries(patch)) {
    if (
      !Object.hasOwn(validators, field) ||
      !validators[field as keyof BookTypographyOverride](value)
    )
      throw new Error("本书排版设置无效");
  }
  const next = { ...stored, ...patch };
  lsSetStrict(key, next);
  return next;
}

type ChapterHeading = Pick<ReaderChapter, "index" | "key" | "title">;
type JourneyTime = Pick<BookJourneySummary, "totalCreditedSeconds" | "recentSessions">;

function rememberHeadings(book: ShelfBook, chapters: readonly ReaderChapter[]) {
  lsSet(
    `headings:${previewBookKey(book)}`,
    chapters.map(({ index, key, title }) => ({ index, key, title })),
  );
}

function previewTime(key: string): JourneyTime {
  return lsGet<JourneyTime>(`journey:${key}`, { totalCreditedSeconds: 0, recentSessions: [] });
}

// Keep exact credits and only the last three display intervals. The old
// day totals are rounded to minutes and cannot be attributed to a title.
function recordPreviewTime(book: ShelfBook, elapsed: number, endedAt: string) {
  const seconds = Math.min(86400, Math.floor(elapsed));
  if (!Number.isFinite(elapsed) || seconds <= 0) return;
  const key = previewBookKey(book);
  const time = previewTime(key);
  const recent = [...time.recentSessions];
  const start = Date.parse(endedAt) - seconds * 1000;
  const last = recent[0];
  if (last && start - Date.parse(last.endedAt) <= 300_000) {
    recent[0] = {
      startedAt: new Date(Math.min(start, Date.parse(last.startedAt))).toISOString(),
      endedAt,
      seconds: last.seconds + seconds,
    };
  } else {
    recent.unshift({ startedAt: new Date(start).toISOString(), endedAt, seconds });
  }
  lsSetStrict(`journey:${key}`, {
    totalCreditedSeconds: time.totalCreditedSeconds + seconds,
    recentSessions: recent.slice(0, 3),
  });
}

function previewJourney(bookId: string, cursor?: number): BookJourneySummary {
  const book = lsGet<ShelfBook[]>("books", []).find((b) => b.id === bookId);
  const key = book ? previewBookKey(book) : null;
  const marks = book
    ? lsGet<ReaderHighlightMark[]>("marks", []).filter((m) => m.bookId === bookId)
    : [];
  const completed = new Set(book?.completedChapterKeys);
  const summary: BookJourneySummary = {
    bookId,
    ...(key ? previewTime(key) : { totalCreditedSeconds: 0, recentSessions: [] }),
    markCount: marks.length,
    noteCount: marks.filter((m) => m.note?.trim()).length,
    chaptersTotal: book?.totalChapters ?? 0,
    chaptersCompleted: completed.size,
  };
  if (cursor === undefined) return summary;
  if (!Number.isSafeInteger(cursor) || cursor < 0) throw new Error("目录位置无效");
  const headings = key ? lsGet<ChapterHeading[]>(`headings:${key}`, []) : [];
  const chapterItems = headings.slice(cursor, cursor + 40).map((heading) => ({
    ...heading,
    completed: completed.has(heading.key),
  }));
  const next = cursor + chapterItems.length;
  return { ...summary, chapterItems, nextCursor: next < headings.length ? next : null };
}

function previewWishes(input?: Parameters<ClientPort["setWish"]>[0]): readonly WishItem[] {
  const scope = previewAccount();
  if (!scope) return [];
  const key = `wishlist.v1:${scope}`;
  const denied = new Set<string>();
  for (const book of lsGet<ShelfBook[]>("books", [])) {
    if (!book.coReadingTakenDown) continue;
    denied.add(book.id);
    if (book.coReadingBookId) denied.add(book.coReadingBookId);
    if (book.coReadingSlug) denied.add(book.coReadingSlug);
  }
  const stored = lsGet<WishItem[]>(key, []);
  const wishes = new Map(stored.map((item) => [item.key, item]));
  if (input?.action === "remove") wishes.delete(input.item.key);
  if (input?.action === "add" && !wishes.has(input.item.key)) {
    const { key, sourceKind, sourceId, title, createdAt, author, bookId, workSlug, postId } =
      input.item;
    if (
      !["coreading", "booklist", "salon_collection", "salon_work"].includes(sourceKind) ||
      !key.trim() ||
      !sourceId.trim() ||
      !title.trim() ||
      !Number.isFinite(Date.parse(createdAt))
    )
      throw new Error("想读条目信息不完整");
    wishes.set(key, {
      key,
      sourceKind,
      sourceId,
      title,
      createdAt,
      ...(author !== undefined && { author }),
      ...(bookId !== undefined && { bookId }),
      ...(workSlug !== undefined && { workSlug }),
      ...(postId !== undefined && { postId }),
    });
  }
  const visible = [...wishes.values()]
    .filter(
      (item) =>
        !(item.bookId && denied.has(item.bookId)) &&
        !(item.sourceKind === "coreading" && denied.has(item.sourceId)),
    )
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  if (input || stored.length !== visible.length)
    window.localStorage.setItem(LS_PREFIX + key, JSON.stringify(visible));
  return visible;
}

function validateLockConfig(config: AppLockConfig): AppLockConfig {
  if (
    !config ||
    typeof config.enabled !== "boolean" ||
    typeof config.hasPin !== "boolean" ||
    (config.enabled && !config.hasPin) ||
    typeof config.privacyMaskOnBackground !== "boolean" ||
    !Number.isSafeInteger(config.idleLockSeconds) ||
    config.idleLockSeconds < 0 ||
    typeof config.hideTitleInShortcuts !== "boolean" ||
    typeof config.biometricEnabled !== "boolean"
  )
    throw new Error("applock_unavailable");
  return config;
}

// Unlike optional preview preferences, a damaged lock must never become a fresh install.
function readPreviewPin(): string | null {
  const raw = window.localStorage.getItem(LS_PREFIX + "applock_pin_hash");
  if (raw === null) return null;
  const value: unknown = JSON.parse(raw);
  if (typeof value === "string") {
    const [kind, data, digest, ...rest] = value.split(":");
    if (data && !rest.length) {
      if (kind === "pbkdf2-v1" && digest && atob(data).length === 16 && atob(digest).length === 32)
        return value;
      if (
        digest === undefined &&
        /^[0-9]{4,32}$/u.test(atob(data)) &&
        String(atob(data).length) === kind
      )
        return value;
    }
  }
  throw new Error("applock_unavailable");
}

async function previewPin(pin: string, priorSalt?: string): Promise<string> {
  const salt = priorSalt
    ? Uint8Array.from(atob(priorSalt), (ch) => ch.charCodeAt(0))
    : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, [
    "deriveBits",
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", iterations: 600000, salt },
    key,
    256,
  );
  return [
    "pbkdf2-v1",
    btoa(String.fromCharCode(...salt)),
    btoa(String.fromCharCode(...new Uint8Array(bits))),
  ].join(":");
}
const MAX_FONT_BYTES = 96 * 1024 * 1024;
const FONT_EXTENSION = /\.(?:ttf|otf|woff2?|ttc)$/i;

function validateFontFile(filename: string, bytes: number) {
  if (!FONT_EXTENSION.test(filename))
    throw new Error("请选择 TTF、OTF、WOFF、WOFF2 或 TTC 字体文件");
  if (!bytes || bytes > MAX_FONT_BYTES) throw new Error("字体文件不能为空或超过 96 MiB");
}

const DEFAULT_API_ORIGIN = "https://powlshaw.com";

function previewOrigin(input: string | null): ApiOriginInfo {
  const value = input?.trim() || DEFAULT_API_ORIGIN;
  if (!/^https:\/\/[^/\\@?#%\s]+\/?$/.test(value)) throw new Error("请输入有效的 HTTPS 服务地址");
  const { origin } = new URL(value);
  return { origin, defaultOrigin: DEFAULT_API_ORIGIN, isCustom: origin !== DEFAULT_API_ORIGIN };
}

function createZeroDemoWebAdapter(): ClientPort {
  let apiOrigin = previewOrigin(null);
  const fonts = new Map<string, CustomReadingFont>();
  async function importCustomFontFile(file: File): Promise<CustomReadingFont> {
    validateFontFile(file.name, file.size);
    const id = crypto.randomUUID();
    const font = {
      id,
      name: file.name.replace(FONT_EXTENSION, ""),
      family: "PowlShawCustom_" + id,
      fileName: file.name,
      url: URL.createObjectURL(file),
      bytes: file.size,
    };
    fonts.set(id, font);
    return font;
  }

  let hiddenAt: number | null = null;
  const pendingTxtReloads = new Map<string, symbol>();
  const chaptersStore = new Map<
    string,
    { encoding: TxtEncoding | undefined; chapters: readonly ReaderChapter[] }
  >();

  const loadChaptersMap = async (bookId: string): Promise<readonly ReaderChapter[]> => {
    const book = lsGet<ShelfBook[]>("books", []).find((item) => item.id === bookId);
    const encoding = book?.txtEncoding;
    const cached = chaptersStore.get(bookId);
    if (cached && cached.encoding === encoding) return cached.chapters;
    let chapters: readonly ReaderChapter[];
    if (encoding) {
      const source = await txtSource(bookId);
      if (!source) throw new Error("找不到原文件");
      chapters = decodeTxt(source.bytes, encoding, source.lengths);
    } else {
      chapters = lsGet<readonly ReaderChapter[]>(`chapters_${bookId}`, []);
    }
    // Backfill pre-existing preview books only when the reader already needs their text.
    if (book?.origin === "local") rememberHeadings(book, chapters);
    chaptersStore.set(bookId, { encoding, chapters });
    return chapters;
  };

  return {
    async setSelectionMenuSuppressed() {},
    async savePng() {
      return { saved: false };
    },
    async sharePng() {
      return { shared: false };
    },
    async copyPng() {
      return { copied: false };
    },
    async listCustomFonts() {
      return [...fonts.values()];
    },
    async importCustomFont(filename, base64Font) {
      validateFontFile(filename, Math.floor((base64Font.length * 3) / 4));
      const binary = atob(base64Font);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
      return importCustomFontFile(new File([bytes], filename));
    },
    importCustomFontFile,
    async importCustomFontFromPath() {
      throw new Error("请在浏览器中选择字体文件");
    },
    async removeCustomFont(id) {
      const font = fonts.get(id);
      if (font) URL.revokeObjectURL(font.url);
      fonts.delete(id);
    },
    async getApiOrigin() {
      return apiOrigin;
    },
    async setApiOrigin(origin) {
      apiOrigin = previewOrigin(origin);
      return apiOrigin;
    },
    async probeApiOrigin(origin) {
      return {
        ok: false,
        baseUrl: previewOrigin(origin ?? apiOrigin.origin).origin,
        latencyMs: 0,
        errorCode: "browser_preview",
        message: "请在客户端中测试服务器连接",
      };
    },
    subscribeListCache: () => () => undefined,
    async setVolumeTurn() {},
    resetPassword: nativeOnly,
    withdrawCoReadingBubble: nativeOnly,
    getCoReadingEssayDetail: nativeOnly,
    async applySystemChrome(state) {
      if (typeof document !== "undefined") {
        let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
        if (!meta) {
          meta = document.createElement("meta");
          meta.name = "theme-color";
          document.head.appendChild(meta);
        }
        meta.content = state.surfaceHex;
      }
    },
    async setBackIntercept() {},
    async getAppearancePrefs() {
      return { ...DEFAULT_APPEARANCE_PREFS, ...lsGet<Partial<AppearancePrefs>>("appearance", {}) };
    },
    async saveAppearancePrefs(prefs) {
      lsSetStrict("appearance", prefs);
      try {
        if (prefs.themePreference === "system") {
          window.localStorage.removeItem("ps_v3_color_scheme");
        } else {
          window.localStorage.setItem("ps_v3_color_scheme", prefs.themePreference);
        }
        window.localStorage.setItem("ps_v3_interface_paper", prefs.interfacePaper);
        window.localStorage.setItem("ps_v3_paper_mist", prefs.paperMist ? "on" : "off");
      } catch {
        // ignore
      }
    },
    async getTypographyPrefs() {
      return {
        ...DEFAULT_TYPOGRAPHY_PREFS,
        ...lsGet<Partial<ReaderTypographyPrefs>>("typography", {}),
      };
    },
    async saveTypographyPrefs(prefs) {
      lsSetStrict("typography", prefs);
    },
    async getBookTypography(bookId) {
      return previewTypography(bookId);
    },
    async patchBookTypography(bookId, patch) {
      return previewTypography(bookId, patch);
    },
    async getBookJourney(bookId, cursor) {
      return previewJourney(bookId, cursor);
    },
    async listWishes() {
      return previewWishes();
    },
    async setWish(input) {
      return previewWishes(input);
    },

    async listShelfBooks() {
      return lsGet<readonly ShelfBook[]>("books", []);
    },
    async listShelfGroups() {
      const books = lsGet<readonly ShelfBook[]>("books", []);
      const groups = lsGet<readonly ShelfGroup[]>("groups", []);
      return groups.map((g) => ({
        ...g,
        bookCount: books.filter((b) => b.groupIds.includes(g.id)).length,
      }));
    },
    async createShelfGroup(name) {
      const trimmed = name.trim();
      const groups = lsGet<ShelfGroup[]>("groups", []);
      const created: ShelfGroup = {
        id: uid("grp"),
        name: trimmed || "未命名分组",
        sortOrder: groups.length,
        bookCount: 0,
      };
      lsSetStrict("groups", [...groups, created]);
      return created;
    },
    async deleteShelfGroup(groupId) {
      const groups = lsGet<ShelfGroup[]>("groups", []).filter((g) => g.id !== groupId);
      const books = lsGet<ShelfBook[]>("books", []).map((b) => ({
        ...b,
        groupIds: b.groupIds.filter((id) => id !== groupId),
      }));
      lsSetPairStrict("groups", groups, "books", books);
    },
    async assignBooksToGroup(bookIds, groupId) {
      const idSet = new Set(bookIds);
      const books = lsGet<ShelfBook[]>("books", []).map((b) => {
        if (!idSet.has(b.id)) return b;
        if (!groupId) return { ...b, groupIds: [] };
        const next = b.groupIds.includes(groupId) ? b.groupIds : [...b.groupIds, groupId];
        return { ...b, groupIds: next };
      });
      lsSetStrict("books", books);
    },
    async updateBookMetadata(bookId, patch) {
      let updated: ShelfBook | null = null;
      const books = lsGet<ShelfBook[]>("books", []).map((b) => {
        if (b.id !== bookId) return b;
        updated = {
          ...b,
          title: patch.title !== undefined ? patch.title : b.title,
          author: patch.author !== undefined ? patch.author : b.author,
          ...(patch.description !== undefined ? { description: patch.description } : {}),
          coverUrl: patch.coverUrl !== undefined ? patch.coverUrl : (b.coverUrl ?? null),
          ...(patch.bookMemo !== undefined
            ? { bookMemo: patch.bookMemo }
            : b.bookMemo !== undefined
              ? { bookMemo: b.bookMemo }
              : {}),
        };
        return updated;
      });
      lsSetStrict("books", books);
      return updated;
    },
    async markBooksFinished(bookIds, finished) {
      const idSet = new Set(bookIds);
      const books = lsGet<ShelfBook[]>("books", []).map((book) => {
        if (!idSet.has(book.id)) return book;
        const headings = lsGet<ChapterHeading[]>(`headings:${previewBookKey(book)}`, []);
        const completedChapterKeys = !finished
          ? []
          : headings.length
            ? headings.map((chapter) => chapter.key)
            : book.completedChapterKeys;
        return {
          ...book,
          isFinished: finished,
          completedChapterKeys,
          progressPercent: finished ? 100 : 0,
        };
      });
      lsSetStrict("books", books);
    },
    async resetBookProgress(bookId) {
      const books = lsGet<ShelfBook[]>("books", []).map((b) =>
        b.id === bookId
          ? {
              ...b,
              currentChapterIndex: 0,
              currentChapterTitle: "",
              completedChapterKeys: [],
              progressPercent: 0,
              isFinished: false,
            }
          : b,
      );
      lsSetStrict("books", books);
    },
    async removeBooks(bookIds) {
      const idSet = new Set(bookIds);
      // Detach marks first (never lose user notes on book removal)
      const marks = lsGet<ReaderHighlightMark[]>("marks", []).map((m) =>
        m.bookId && idSet.has(m.bookId)
          ? { ...m, bookId: null, anchorState: "detached" as const, originLabel: m.bookTitle }
          : m,
      );
      const books = lsGet<ShelfBook[]>("books", []);
      const kept = books.filter((b) => !idSet.has(b.id));
      lsSetPairStrict("marks", marks, "books", kept);
      for (const book of books) {
        if (!idSet.has(book.id)) continue;
        chaptersStore.delete(book.id);
        window.localStorage.removeItem(LS_PREFIX + `chapters_${book.id}`);
        if (book.origin === "local") {
          for (const prefix of ["typography.v1", "headings", "journey"])
            window.localStorage.removeItem(LS_PREFIX + prefix + ":" + previewBookKey(book));
        }
        if (book.txtEncoding) await txtSource(book.id, null);
      }
    },
    async setBookHideAnnotations(bookId, hide) {
      const books = lsGet<ShelfBook[]>("books", []).map((b) =>
        b.id === bookId ? { ...b, hideAnnotations: hide } : b,
      );
      lsSetStrict("books", books);
    },
    async importFromNativePicker() {
      return [];
    },
    async importFromNativeFolder() {
      return [];
    },
    async importBrowserFiles(files, mode) {
      return importIndividually(files, async (file, position) => {
        const format = browserTextFormat(file);
        const title = file.name.replace(/\.(txt|md|markdown)$/i, "") || file.name;
        const bytes = format === "TXT" ? await file.arrayBuffer() : undefined;
        if (bytes) {
          // The browser has no native sniffer for extensionless files.
          const header = String.fromCharCode(...new Uint8Array(bytes).subarray(0, 68));
          if (
            header.startsWith("%PDF-") ||
            header.startsWith("\x89PNG") ||
            header.startsWith("\xff\xd8\xff") ||
            header.startsWith("GIF8")
          )
            throw new Error("import_unsupported_format");
          if (header.startsWith("PK\x03\x04") || header.slice(60) === "BOOKMOBI")
            throw new Error("native_required");
        }
        const chapters = bytes
          ? decodeTxt(bytes, "auto")
          : splitPlainTextToChapters(title, await file.text());
        if (!chapters.some((chapter) => chapter.wordCount > 0))
          throw new Error("import_empty_file");
        const bookId = uid("book");
        const now = new Date().toISOString();
        const book: ShelfBook = {
          id: bookId,
          origin: "local",
          stableIdentity: `local:${file.name}:${file.size}`,
          title,
          author: "",
          format,
          ...(bytes ? { txtEncoding: "auto" as const } : {}),
          coverUrl: null,
          groupIds: [],
          storageMode: mode,
          bindingStatus: "ready",
          currentChapterIndex: 0,
          currentChapterTitle: chapters[0]?.title ?? "正文",
          totalChapters: chapters.length,
          completedChapterKeys: [],
          progressPercent: 0,
          isFinished: false,
          lastOpenedAt: null,
          importedAt: now,
          fileSizeBytes: file.size,
          offlineReady: true,
        };
        if (bytes) {
          await txtSource(bookId, { bytes, lengths: chapters.map((ch) => ch.paragraphs.length) });
        }
        try {
          if (!bytes) lsSetStrict(`chapters_${bookId}`, chapters);
          const existing = lsGet<ShelfBook[]>("books", []);
          existing.splice(position, 0, book);
          lsSetStrict("books", existing);
        } catch (error) {
          if (bytes) await txtSource(bookId, null);
          else window.localStorage.removeItem(LS_PREFIX + `chapters_${bookId}`);
          throw error;
        }
        rememberHeadings(book, chapters);
        chaptersStore.set(bookId, { encoding: book.txtEncoding, chapters });
        return [book];
      });
    },
    async relinkBookFile(bookId) {
      const books = lsGet<ShelfBook[]>("books", []);
      return books.find((b) => b.id === bookId) ?? null;
    },
    async listWatchRoots() {
      return lsGet<WatchRootItem[]>("watch_roots", []);
    },
    async addWatchRoot() {
      return null;
    },
    async removeWatchRoot(id) {
      lsSetStrict(
        "watch_roots",
        lsGet<WatchRootItem[]>("watch_roots", []).filter((r) => r.id !== id),
      );
    },

    async loadBookChapters(bookId) {
      return loadChaptersMap(bookId);
    },
    async reloadTxtEncoding(bookId, encoding) {
      const request = Symbol();
      pendingTxtReloads.set(bookId, request);
      let source: TxtSource | undefined;
      try {
        source = await txtSource(bookId);
        if (pendingTxtReloads.get(bookId) !== request) throw new Error("已选择其他编码");
      } finally {
        if (pendingTxtReloads.get(bookId) === request) pendingTxtReloads.delete(bookId);
      }
      const books = lsGet<ShelfBook[]>("books", []);
      const book = books.find((item) => item.id === bookId);
      if (
        !source ||
        book?.origin !== "local" ||
        book.format !== "TXT" ||
        book.bindingStatus !== "ready" ||
        source.bytes.byteLength !== book.fileSizeBytes
      ) {
        throw new Error("找不到可用的原文件");
      }
      const chapters = decodeTxt(source.bytes, encoding, source.lengths);
      const allMarks = lsGet<ReaderHighlightMark[]>("marks", []);
      const refreshed = allMarks.map((m) => (m.bookId === bookId ? txtMark(m, chapters) : m));
      const marks = refreshed.filter((m) => m.bookId === bookId);
      const bookmarks = previewBookmarks(bookId).map((b) => txtBookmark(b, chapters));
      const updated = {
        ...book,
        txtEncoding: encoding,
        currentChapterTitle: chapters[book.currentChapterIndex]?.title ?? book.currentChapterTitle,
      };
      books[books.indexOf(book)] = updated;
      // Reuse the updated UTF-16 context on the next reload, including after a restart.
      if (marks.length) lsSetPairStrict("marks", refreshed, "books", books);
      else lsSetStrict("books", books);
      rememberHeadings(updated, chapters);
      chaptersStore.set(bookId, { encoding, chapters });
      return { chapters, marks, bookmarks };
    },
    async saveReadingProgress(params) {
      const now = new Date().toISOString();
      const books = lsGet<ShelfBook[]>("books", []).map((b) => {
        if (b.id !== params.bookId) return b;
        const completed = params.completedChapterKey
          ? b.completedChapterKeys.includes(params.completedChapterKey)
            ? b.completedChapterKeys
            : [...b.completedChapterKeys, params.completedChapterKey]
          : b.completedChapterKeys;
        return {
          ...b,
          currentChapterIndex: params.chapterIndex,
          currentLocator: {
            chapterIndex: params.chapterIndex,
            chapterKey: params.chapterKey,
            paragraphIndex: params.paragraphIndex ?? 0,
            offsetUtf16: params.offsetUtf16 ?? 0,
          },
          currentChapterTitle: params.chapterTitle,
          completedChapterKeys: completed,
          progressPercent: params.progressPercent,
          isFinished: b.isFinished || (b.totalChapters > 0 && completed.length >= b.totalChapters),
          lastOpenedAt: now,
        };
      });
      lsSetStrict("books", books);

      const book = books.find((b) => b.id === params.bookId);
      if (book && params.elapsedSeconds) recordPreviewTime(book, params.elapsedSeconds, now);
      if (params.elapsedSeconds && params.elapsedSeconds >= 10) {
        const today = now.slice(0, 10);
        const days = lsGet<{ date: string; minutes: number; booksRead: string[] }[]>(
          "stats_days",
          [],
        );
        const bookTitle = book?.title ?? "";
        const existing = days.find((d) => d.date === today);
        const addMin = Math.max(1, Math.round(params.elapsedSeconds / 60));
        if (existing) {
          existing.minutes += addMin;
          if (bookTitle && !existing.booksRead.includes(bookTitle))
            existing.booksRead.push(bookTitle);
        } else {
          days.push({ date: today, minutes: addMin, booksRead: bookTitle ? [bookTitle] : [] });
        }
        lsSetStrict("stats_days", days);
      }
      return book ?? null;
    },
    async searchFullText(query, bookId) {
      const q = query.trim().toLowerCase();
      if (!q) return [];
      const books = lsGet<ShelfBook[]>("books", []).filter((b) =>
        !bookId ? true : b.id === bookId,
      );
      const hits: SearchHit[] = [];
      for (const book of books) {
        const chapters = await loadChaptersMap(book.id);
        for (const ch of chapters) {
          for (const p of ch.paragraphs) {
            const idx = p.text.toLowerCase().indexOf(q);
            if (idx >= 0) {
              const start = Math.max(0, idx - 24);
              const end = Math.min(p.text.length, idx + q.length + 42);
              hits.push({
                bookId: book.id,
                bookTitle: book.title,
                chapterIndex: ch.index,
                chapterTitle: ch.title,
                paragraphIndex: p.index,
                snippet:
                  (start > 0 ? "…" : "") +
                  p.text.slice(start, end) +
                  (end < p.text.length ? "…" : ""),
                matchTerm: query.trim(),
              });
              if (hits.length >= 80) return hits;
            }
          }
        }
      }
      return hits;
    },
    async listMarks(bookId) {
      const all = lsGet<ReaderHighlightMark[]>("marks", []);
      const marks = bookId ? all.filter((m) => m.bookId === bookId) : all;
      // Derive the displayed range from the original quote on every reopen.
      // Switching back can therefore reattach a mark without rewriting notes.
      const ids = new Set(marks.map((m) => m.bookId));
      const views = new Map<string, readonly ReaderChapter[]>();
      for (const book of lsGet<ShelfBook[]>("books", [])) {
        if (book.txtEncoding && ids.has(book.id)) {
          views.set(book.id, await loadChaptersMap(book.id).catch(() => []));
        }
      }
      return marks.map((m) => {
        const chapters = m.bookId && views.get(m.bookId);
        return chapters ? txtMark(m, chapters) : m;
      });
    },
    async upsertMark(input) {
      const now = new Date().toISOString();
      const all = lsGet<ReaderHighlightMark[]>("marks", []);
      const idx = all.findIndex(
        (m) => m.id === input.id && (m.partition ?? "personal") === (input.partition ?? "personal"),
      );
      const saved: ReaderHighlightMark = {
        ...input,
        createdAt: input.createdAt ?? (idx >= 0 ? all[idx]!.createdAt : now),
        updatedAt: now,
      };
      if (idx >= 0) {
        all[idx] = saved;
      } else {
        all.unshift(saved);
      }
      lsSetStrict("marks", all);
      return saved;
    },
    async deleteMark(markId, partition) {
      const marks = lsGet<ReaderHighlightMark[]>("marks", []);
      const remaining = marks.filter(
        (m) =>
          m.id !== markId || (partition !== undefined && (m.partition ?? "personal") !== partition),
      );
      if (marks.length - remaining.length > 1) throw new Error("无法确定要删除的笔记");
      lsSetStrict("marks", remaining);
    },
    async listBookmarks(bookId) {
      const bookmarks = previewBookmarks(bookId);
      if (
        !bookmarks.length ||
        !lsGet<ShelfBook[]>("books", []).some((b) => b.id === bookId && b.txtEncoding)
      ) {
        return bookmarks;
      }
      const chapters = await loadChaptersMap(bookId);
      return bookmarks.map((mark) => txtBookmark(mark, chapters));
    },
    async toggleBookmark(input) {
      const { bookId, chapterIndex, chapterKey, bookmarkId } = input;
      if (!Number.isSafeInteger(chapterIndex) || chapterIndex < 0)
        throw new Error("bookmark_invalid_chapter");
      const all = lsGet<ReaderBookmark[]>("bookmarks", []);
      const sameChapter = (b: ReaderBookmark) =>
        b.bookId === bookId && b.chapterIndex === chapterIndex && b.chapterKey === chapterKey;
      if (bookmarkId !== undefined) {
        if (!bookmarkId) return false;
        const index = all.findIndex((b) => b.bookId === bookId && b.id === bookmarkId);
        if (index < 0) return false;
        all.splice(index, 1);
        lsSetStrict("bookmarks", all);
        return false;
      }
      const paragraphIndex = bookmarkCoordinate(input.paragraphIndex);
      const offsetUtf16 = bookmarkCoordinate(input.startUtf16 ?? input.offsetUtf16 ?? 0);
      if (
        all.some(
          (b) =>
            sameChapter(b) &&
            (b.paragraphIndex ?? Number(/^rb:(\d+):/u.exec(b.id)?.[1] ?? 0)) === paragraphIndex,
        )
      )
        return true;
      const id = `rb:${paragraphIndex}:${offsetUtf16}:${uid("bm")}`;
      all.push({
        ...input,
        id,
        bookmarkId: id,
        paragraphIndex,
        offsetUtf16,
        startUtf16: offsetUtf16,
        createdAt: new Date().toISOString(),
      });
      lsSetStrict("bookmarks", all);
      return true;
    },
    async openSystemDictionary() {
      return false;
    },

    async getCachedSession() {
      return this.getSession();
    },
    async getSession() {
      return lsGet<UserSession | null>("session", null);
    },
    async loginNative(input) {
      throw new Error(`请先连接破晓服务器，再登录账号（${input.identifier}）`);
    },
    async registerNative() {
      throw new Error("请连接破晓服务器后使用邀请码完成原生注册");
    },
    async changePassword() {
      throw new Error("请先登录破晓账号");
    },
    async logout() {
      lsSet("session", null);
    },
    async listDevices() {
      return [];
    },
    async revokeDevice() {},
    async updateProfile() {
      throw new Error("请先登录破晓账号");
    },

    async listCoReadingLobby() {
      return [];
    },
    async enrollCoReadingBook() {
      throw new Error("请先登录破晓账号以加入共读");
    },
    async downloadCoReadingOffline() {},
    async listCoReadingMatrix() {
      return [];
    },
    async listCoReadingBubbles() {
      return [];
    },
    async createCoReadingBubble() {
      throw new Error("请先登录破晓账号以发表同读批注");
    },
    async replyCoReadingBubble() {},
    async toggleBubbleLike() {},
    async listCoReadingEssays() {
      return [];
    },
    async saveCoReadingEssay() {
      throw new Error("请先登录破晓账号以保存书评");
    },

    async listCircleFeed(filter, _pages, sort = "recent") {
      const kinds = { coreading: "coreading_bubble", excerpt: "local_excerpt", list: "book_list" };
      const at = (entry: CircleFeedEntry) =>
        Date.parse(
          sort === "reply"
            ? (entry.lastReplyAt ?? entry.replies.at(-1)?.createdAt ?? entry.createdAt)
            : entry.createdAt,
        );
      const items = lsGet<CircleFeedEntry[]>("circle_local", [])
        .filter((entry) => filter === "all" || entry.kind === kinds[filter])
        .sort((a, b) => at(b) - at(a));
      return { items, hasMore: false, nextCursor: null };
    },
    async publishCircleExcerpt(submission) {
      const input = sharedExcerpt(submission);
      const entry: CircleFeedEntry = {
        id: uid("cex"),
        kind: "local_excerpt",
        authorName: "我",
        authorAvatarUrl: null,
        createdAt: new Date().toISOString(),
        quoteText: input.quoteText,
        commentary: input.commentary,
        bookTitle: input.bookTitle,
        bookAuthor: input.bookAuthor,
        ...(input.progressPercent !== undefined ? { progressPercent: input.progressPercent } : {}),
        likeCount: 0,
        viewerLiked: false,
        replyCount: 0,
        replies: [],
      };
      const list = lsGet<CircleFeedEntry[]>("circle_local", []);
      lsSet("circle_local", [entry, ...list]);
      return entry;
    },
    async publishCircleBookList(input) {
      const entry: CircleFeedEntry = {
        id: uid("clist"),
        kind: "book_list",
        authorName: "我",
        authorAvatarUrl: null,
        createdAt: new Date().toISOString(),
        commentary: input.description,
        listTitle: input.title,
        listItems: input.items,
        likeCount: 0,
        viewerLiked: false,
        replyCount: 0,
        replies: [],
      };
      const list = lsGet<CircleFeedEntry[]>("circle_local", []);
      lsSet("circle_local", [entry, ...list]);
      return entry;
    },
    async toggleCircleLike(entryId) {
      const list = lsGet<CircleFeedEntry[]>("circle_local", []).map((item) =>
        item.id === entryId
          ? {
              ...item,
              viewerLiked: !item.viewerLiked,
              likeCount: item.likeCount + (item.viewerLiked ? -1 : 1),
            }
          : item,
      );
      lsSet("circle_local", list);
    },
    async replyCircleEntry(entryId, body) {
      const list = lsGet<CircleFeedEntry[]>("circle_local", []).map((item) =>
        item.id === entryId
          ? {
              ...item,
              replyCount: item.replyCount + 1,
              replies: [
                ...item.replies,
                { id: uid("rep"), authorName: "我", body, createdAt: new Date().toISOString() },
              ],
            }
          : item,
      );
      lsSet("circle_local", list);
    },

    async listBulletins() {
      return [];
    },
    async listSalonPosts(kind, month, _pages, sort = "recent") {
      const items = lsGet<SalonPostItem[]>("salon_outbox", [])
        .filter((p) => p.kind === kind && (!month || p.publishedMonth === month))
        .sort((a, b) => {
          const aAt = sort === "reply" ? (a.lastReplyAt ?? a.createdAt) : a.createdAt;
          const bAt = sort === "reply" ? (b.lastReplyAt ?? b.createdAt) : b.createdAt;
          return Date.parse(bAt) - Date.parse(aAt);
        });
      return { items, hasMore: false, nextCursor: null };
    },
    async getSalonPostDetail(postId) {
      const post = lsGet<SalonPostItem[]>("salon_outbox", []).find((item) => item.id === postId);
      if (!post) throw new Error("讨论不存在");
      return post;
    },
    async publishSalonNote(input) {
      const post: SalonPostItem = {
        id: uid("snote"),
        kind: input.kind ?? "note",
        title: input.title,
        summary: input.body.slice(0, 120),
        body: input.body,
        sanitizedHtml: `<p>${input.body}</p>`,
        authorName: "我",
        authorAvatarUrl: null,
        categoryLabel: input.categoryLabel || "随笔",
        replyCount: 0,
        likeCount: 0,
        viewerLiked: false,
        pendingSync: true,
        createdAt: new Date().toISOString(),
        publishedMonth: new Date().toISOString().slice(0, 7),
        replies: [],
      };
      lsSet("salon_outbox", [post, ...lsGet<SalonPostItem[]>("salon_outbox", [])]);
      return post;
    },
    async replySalonPost(postId, body, parentReplyId) {
      const lastReplyAt = new Date().toISOString();
      const list = lsGet<SalonPostItem[]>("salon_outbox", []).map((item) =>
        item.id === postId
          ? {
              ...item,
              replyCount: item.replyCount + 1,
              lastReplyAt,
              replies: [
                ...item.replies,
                {
                  id: uid("sreply"),
                  parentRef: parentReplyId ?? null,
                  authorName: "Member",
                  authorAvatarUrl: null,
                  body,
                  createdAt: new Date().toISOString(),
                },
              ],
            }
          : item,
      );
      lsSet("salon_outbox", list);
    },
    async listLibraryEditions() {
      return [];
    },
    async listLibraryWorks() {
      return [];
    },
    async loadLibraryWork() {
      return null;
    },
    async toggleSalonLike(postId) {
      const list = lsGet<SalonPostItem[]>("salon_outbox", []).map((item) =>
        item.id === postId
          ? {
              ...item,
              viewerLiked: !item.viewerLiked,
              likeCount: item.likeCount + (item.viewerLiked ? -1 : 1),
            }
          : item,
      );
      lsSet("salon_outbox", list);
    },

    async listInbox() {
      return [];
    },
    async markAllInboxRead() {},
    async getReadingStats() {
      const books = lsGet<ShelfBook[]>("books", []);
      const marks = lsGet<ReaderHighlightMark[]>("marks", []);
      const days = lsGet<{ date: string; minutes: number; booksRead: string[] }[]>(
        "stats_days",
        [],
      );
      const monthPrefix = new Date().toISOString().slice(0, 7);
      return {
        totalMinutes: days.reduce((s, d) => s + d.minutes, 0),
        monthActiveDays: days.filter((d) => d.date.startsWith(monthPrefix) && d.minutes > 0).length,
        finishedCount: books.filter((b) => b.isFinished).length,
        notesCount: marks.length,
        days,
      };
    },
    async getByosStatus() {
      return {
        available: false,
        connected: false,
        provider: null,
        endpointLabel: "",
        syncBookFiles: false,
        autoSyncOnLaunch: true,
        lastSyncAt: null,
        pendingOps: 0,
        conflicts: [],
      };
    },
    byosGdriveStartAuth: nativeOnly,
    startGoogleDriveAuth: nativeOnly,
    async byosGdriveCancelAuth() {},
    async byosGdriveTakePendingCallback() {
      return { url: null };
    },
    finishGoogleDriveAuth: nativeOnly,
    async takePendingOAuthUrl() {
      return null;
    },
    configureByos: nativeOnly,
    triggerByosSync: nativeOnly,
    async testByosConnection() {
      return { ok: false, message: "请在客户端中测试云盘连接", latencyMs: 0 };
    },
    resolveByosConflict: nativeOnly,
    disconnectByos: nativeOnly,
    importLocalBackup: nativeOnly,
    backupPreviewLocal: nativeOnly,
    async exportNotes(markdown) {
      const filename = `powlshaw-notes-${new Date().toISOString().slice(0, 10)}.md`;
      const url = URL.createObjectURL(
        new Blob([markdown], { type: "text/markdown;charset=utf-8" }),
      );
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 30000);
      return { status: "saved", filename };
    },
    async exportNotesMarkdown(markdown) {
      return this.exportNotes(markdown);
    },
    exportLocalBackup: nativeOnly,
    async getStorageUsage() {
      const books = lsGet<ShelfBook[]>("books", []);
      const localBooksBytes = books
        .filter((b) => b.origin === "local")
        .reduce((s, b) => s + b.fileSizeBytes, 0);
      return {
        localBooksBytes,
        coReadingCacheBytes: 0,
        coverThumbnailsBytes: 0,
        ftsIndexBytes: 0,
      };
    },
    async clearCache() {
      return this.getStorageUsage();
    },
    async getAppLockConfig() {
      const raw = window.localStorage.getItem(LS_PREFIX + "applock");
      const stored = readPreviewPin();
      if (raw === null && stored === null)
        return {
          enabled: false,
          hasPin: false,
          biometricSupported: false,
          biometricEnabled: false,
          idleLockSeconds: 300,
          privacyMaskOnBackground: false,
          hideTitleInShortcuts: false,
        };
      const config = raw === null ? null : JSON.parse(raw);
      if (!config || config.hasPin !== (stored !== null)) throw new Error("applock_unavailable");
      return { ...validateLockConfig(config), biometricSupported: false, biometricEnabled: false };
    },
    async saveAppLockConfig(config, newPin) {
      const next = {
        ...config,
        hasPin: newPin ? true : config.hasPin,
        biometricSupported: false,
        biometricEnabled: false,
      };
      validateLockConfig(next);
      if (!newPin && next.hasPin !== (readPreviewPin() !== null))
        throw new Error("applock_unavailable");
      if (newPin) {
        if (!/^[0-9]{4,32}$/u.test(newPin)) throw new Error("applock_invalid_pin");
        const pin = await previewPin(newPin);
        lsSetPairStrict("applock_pin_hash", pin, "applock", next);
      } else {
        lsSetStrict("applock", next);
      }
      return next;
    },
    async setAppLockState(state) {
      const config = await this.getAppLockConfig();
      if (state === "hidden") hiddenAt ??= Date.now();
      const elapsed = hiddenAt === null ? 0 : Date.now() - hiddenAt;
      if (state === "visible") hiddenAt = null;
      return (
        config.enabled &&
        (state === "idle" ||
          (config.idleLockSeconds > 0 && elapsed >= config.idleLockSeconds * 1000))
      );
    },
    async verifyAppLockPin(pin) {
      if (!/^[0-9]{4,32}$/.test(pin)) return false;
      const stored = readPreviewPin();
      if (!stored) throw new Error("applock_unavailable");
      if (stored.startsWith("pbkdf2-v1:")) {
        const salt = stored.split(":")[1];
        return !!salt && stored === (await previewPin(pin, salt));
      }
      // Retire legacy reversible preview records only after a successful unlock.
      if (stored !== String(pin.length) + ":" + btoa(pin)) return false;
      if (globalThis.crypto?.subtle) {
        try {
          const upgraded = await previewPin(pin);
          if (lsGet("applock_pin_hash", "") === stored) lsSetStrict("applock_pin_hash", upgraded);
        } catch {
          /* Keep the last usable record on a storage failure. */
        }
      }
      return true;
    },
    async checkForAppUpdate(fresh = false) {
      if (isStaticLoopbackPreview()) return emptyAppUpdateInfo();
      try {
        const query = new URLSearchParams({ platform: browserPlatform() });
        if (fresh) query.set("fresh", "1");
        const response = await fetch(`/api/app/version?${query.toString()}`, {
          cache: fresh ? "no-store" : "default",
        });
        if (!response.ok) return emptyAppUpdateInfo();
        const payload = (await response.json()) as Record<string, unknown>;
        const latestVersion = payload.latestVersion;
        if (typeof latestVersion !== "string" || payload.unavailable === true)
          return emptyAppUpdateInfo();
        const status = releaseStatus(CURRENT_APP_VERSION, latestVersion);
        if (
          status === "unavailable" ||
          payload.status === "unavailable" ||
          (payload.source !== undefined &&
            payload.source !== "github" &&
            payload.source !== "atom") ||
          (payload.tagName !== undefined && payload.tagName !== `app-v${latestVersion}`)
        )
          return emptyAppUpdateInfo();
        const platform = browserPlatform();
        const candidate =
          platform === "android"
            ? (payload.directAndroidApkUrl ?? payload.androidApkUrl)
            : platform === "ios"
              ? (payload.directIosIpaUrl ?? payload.iosIpaUrl)
              : null;
        return {
          currentVersion: CURRENT_APP_VERSION,
          latestVersion,
          status,
          hasUpdate: status === "available",
          tagName: typeof payload.tagName === "string" ? payload.tagName : `app-v${latestVersion}`,
          title: typeof payload.title === "string" ? payload.title : "PowlShaw",
          notesSummary: Array.isArray(payload.notesSummary)
            ? payload.notesSummary.filter((value): value is string => typeof value === "string")
            : [],
          publishedAt: typeof payload.publishedAt === "string" ? payload.publishedAt : null,
          downloadUrl: typeof candidate === "string" ? candidate : null,
          releaseUrl:
            typeof payload.releaseUrl === "string"
              ? payload.releaseUrl
              : emptyAppUpdateInfo().releaseUrl,
        };
      } catch {
        return emptyAppUpdateInfo();
      }
    },
    async openExternalUrl(url) {
      if (!isAllowedExternalUrl(url)) throw new Error("链接地址不受支持");
      window.open(url, "_blank", "noopener,noreferrer");
    },
  };
}

function validateImportFile(file: File) {
  if (!file.size) throw new Error("import_empty_file");
  if (file.size > 512 * 1024 * 1024) throw new Error("import_file_too_large");
  // Keep extensionless names intact for native content detection.
  if (
    /^.+\.[^.]+$/.test(file.name) &&
    !/\.(epub|txt|md|markdown|cbz|zip|mobi|azw3)$/i.test(file.name)
  )
    throw new Error("import_unsupported_format");
}

export interface ImportFailureReport {
  readonly importedCount: number;
  readonly failures: readonly { name: string; reason: string }[];
}

// The shelf callback returns void. Report failures separately so its normal
// success path can refresh the shelf with every book that actually committed.
const importListeners = new Set<(report: ImportFailureReport) => void>();
export function onImportFailures(listener: (report: ImportFailureReport) => void) {
  importListeners.add(listener);
  return () => {
    importListeners.delete(listener);
  };
}

type NativeImport = ShelfBook[] | { books: ShelfBook[]; failures: ImportFailureReport["failures"] };

function unpackImport(result: NativeImport): readonly ShelfBook[] {
  if (Array.isArray(result)) return result;
  const report = { importedCount: result.books.length, failures: result.failures };
  for (const listener of importListeners) listener(report);
  return result.books;
}

async function importIndividually(
  files: readonly File[],
  importFile: (file: File, position: number) => Promise<readonly ShelfBook[]>,
): Promise<readonly ShelfBook[]> {
  const imported: ShelfBook[] = [];
  const failures: { name: string; reason: string }[] = [];
  for (const file of files) {
    try {
      validateImportFile(file);
      const books = await importFile(file, imported.length);
      if (!books.length) throw new Error("import_no_book");
      imported.push(...books);
    } catch (error) {
      failures.push({
        name: file.name,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }
  if (failures.length) {
    for (const listener of importListeners) listener({ importedCount: imported.length, failures });
    if (!imported.length) throw new Error("未能导入书籍，请检查文件后重试。");
  }
  return imported;
}

async function blobBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let start = 0; start < bytes.length; start += 32768) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 32768));
  }
  return btoa(binary);
}

async function importNativeFontFile(file: File): Promise<CustomReadingFont> {
  const { name: filename, size: total } = file;
  validateFontFile(filename, total);
  if (total <= 4 * 1024 * 1024) {
    return tauriInvoke("fonts_import_custom", { filename, base64Font: await blobBase64(file) });
  }
  const transferId = crypto.randomUUID();
  const chunk = 2 * 1024 * 1024;
  for (let offset = 0; offset < total; offset += chunk) {
    const end = Math.min(offset + chunk, total);
    const font = await tauriInvoke<CustomReadingFont | null>("fonts_import_chunk", {
      filename,
      transferId,
      offset,
      total,
      base64: await blobBase64(file.slice(offset, end)),
    });
    if (font && end === total) return font;
  }
  throw new Error("字体导入未完成，请重试");
}

// Older native list responses wrap the notice and use epoch milliseconds.
type NativeListCacheEvent =
  | ListCacheEvent
  | {
      command: string;
      _cache: (Omit<ListCacheNotice, "cachedAt"> & { cachedAt?: number | string }) | null;
    };

function subscribeListCache(listener: (ev: ListCacheEvent) => void) {
  let active = true;
  const subscription = import("@tauri-apps/api/event")
    .then(({ listen }) =>
      listen<NativeListCacheEvent>("ps-list-cache", ({ payload }) => {
        if (!active) return;
        if ("kind" in payload) return listener(payload);
        if (!payload._cache) return;
        const { cachedAt, ...notice } = payload._cache;
        const time = typeof cachedAt === "number" ? new Date(cachedAt).toISOString() : cachedAt;
        listener({
          kind: payload.command,
          ...notice,
          ...(time !== undefined && { cachedAt: time }),
        });
      }),
    )
    .catch(() => undefined);
  return () => {
    if (!active) return;
    active = false;
    void subscription.then((unlisten) => unlisten?.());
  };
}

async function importDroppedFiles(input: readonly File[]): Promise<readonly ShelfBook[]> {
  const chunk = 3 * 1024 * 1024;
  return importIndividually(input, async (file) => {
    const imported: ShelfBook[] = [];
    const transferId = crypto.randomUUID();
    for (let offset = 0; offset < file.size; offset += chunk) {
      const base64 = await blobBase64(file.slice(offset, offset + chunk));
      const files = [{ filename: file.name, transferId, offset, total: file.size, base64 }];
      const books: ShelfBook[] = await tauriInvoke("library_import_bytes", { files });
      imported.push(...books);
    }
    return imported;
  });
}

function createTauriClientAdapter(): ClientPort {
  const fallback = createZeroDemoWebAdapter();
  const byosGdriveStartAuth = (): Promise<ByosGdriveAuthStart> =>
    tauriInvoke("byos_gdrive_start_auth");
  const loadBookWindow = (
    bookId: string,
    request: ReaderWindowRequest,
  ): Promise<ReaderChapterWindow> =>
    tauriInvoke("reader_load_window", { bookId, request }) as Promise<ReaderChapterWindow>;
  const releaseBookWindow = (bookId: string, windowId: string): Promise<void> =>
    tauriInvoke("reader_release_window", { bookId, windowId }) as Promise<void>;
  const importLocalBackup = async (
    request: LocalBackupRequest,
  ): Promise<LocalBackupImportResult> => {
    const result = await tauriInvoke("backup_import_local", { request });
    return result as LocalBackupImportResult;
  };
  const backupPreviewLocal = async (): Promise<
    BackupPreview | { restored: false; cancelled: true }
  > => {
    const result = await importLocalBackup({ action: "preview" });
    return result as BackupPreview | { restored: false; cancelled: true };
  };
  const exportNotes = async (markdown: string): Promise<NotesExportResult> => {
    const result = await tauriInvoke("notes_export_markdown", { markdown });
    return normalizeNotesExport(result);
  };
  const exportLocalBackup = async (includeOriginals: boolean): Promise<LocalBackupExportResult> => {
    const result = await tauriInvoke("backup_export_local", { includeOriginals });
    return normalizeLocalBackupExport(result);
  };
  const byosGdriveTakePendingCallback = async (): Promise<{ url: string | null }> =>
    (await tauriInvoke("byos_gdrive_take_pending_callback")) as { url: string | null };
  let account: string | null = null;
  let authRevision = 0;
  let sessionRequest: Promise<UserSession | null> | null = null;
  let sessionMutation: Promise<void> = Promise.resolve();
  const retries = new Map<string, string>();
  const pendingWrites = new Map<string, Promise<unknown>>();
  const typographyWrites = new Map<string, Promise<BookTypographyOverride | null>>();

  // Native commands run on a blocking pool. Keep edits (including resets)
  // in input order even when the previous write hasn't finished yet.
  const patchBookTypography: ClientPort["patchBookTypography"] = async (bookId, patch) => {
    const owner = account;
    const write = (): Promise<BookTypographyOverride | null> => {
      if (owner !== account) throw new Error("账号已切换");
      return tauriInvoke("prefs_patch_book_typography", { bookId, patch });
    };
    const previous = typographyWrites.get(bookId);
    const pending = previous ? previous.then(write, write) : write();
    typographyWrites.set(bookId, pending);
    try {
      return await pending;
    } finally {
      if (typographyWrites.get(bookId) === pending) typographyWrites.delete(bookId);
    }
  };

  function rememberAccount(session: UserSession | null) {
    account = session?.authenticated
      ? JSON.stringify([session.accountScope, session.userId])
      : null;
  }

  function queueSessionMutation<T extends UserSession | void>(
    operation: () => Promise<T>,
  ): Promise<T> {
    const revision = ++authRevision;
    sessionRequest = null;
    account = null;
    const pending = sessionMutation.then(operation);
    sessionMutation = pending.then(
      (session) => {
        if (revision === authRevision && session) rememberAccount(session);
      },
      () => undefined,
    );
    return pending;
  }

  async function readCurrentSession(): Promise<UserSession | null> {
    const revision = authRevision;
    const checkCurrent = () => {
      if (revision !== authRevision)
        throw normalizeAuthError("session_superseded", "auth_get_session");
    };
    await sessionMutation;
    checkCurrent();
    let session: UserSession | null;
    try {
      session = await tauriInvoke("auth_get_session");
    } catch (error) {
      checkCurrent();
      throw error;
    }
    checkCurrent();
    rememberAccount(session);
    return session;
  }

  function readSession(): Promise<UserSession | null> {
    if (sessionRequest) return sessionRequest;
    const request = readCurrentSession().finally(() => {
      if (sessionRequest === request) sessionRequest = null;
    });
    sessionRequest = request;
    return request;
  }

  async function submit<T>(command: string, args: Record<string, unknown>): Promise<T> {
    if (!account) await readSession();
    const owner = account;
    if (!owner) throw new Error("请先登录破晓账号");
    const payload = JSON.stringify([owner, command, args], (_, value: unknown) =>
      value && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
        : value,
    );
    // Register synchronously, before hashing. Two simultaneous clicks must
    // share one request even when the first native response is immediate.
    const pending = pendingWrites.get(payload);
    if (pending) return pending as Promise<T>;
    const write = invokeSubmission<T>(owner, command, args, payload);
    pendingWrites.set(payload, write);
    try {
      return await write;
    } finally {
      pendingWrites.delete(payload);
    }
  }

  // Keep only a digest and a UUID on disk. A failed POST or follow-up read can
  // be retried after a restart without storing the submitted text or account.
  async function invokeSubmission<T>(
    owner: string,
    command: string,
    args: Record<string, unknown>,
    payload: string,
  ): Promise<T> {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload));
    if (owner !== account) throw new Error("账号已切换，请重新提交。");
    const key =
      "submission_" +
      Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
    const operationId = retries.get(key) ?? lsGet<string | null>(key, null) ?? crypto.randomUUID();
    retries.set(key, operationId);
    lsSet(key, operationId);
    const result = await tauriInvoke<T>(command, { ...args, operationId });
    retries.delete(key);
    try {
      window.localStorage.removeItem(LS_PREFIX + key);
    } catch {
      // Storage can be unavailable. The native write already succeeded.
    }
    return result;
  }

  return {
    ...fallback,
    setSelectionMenuSuppressed: (enabled) => tauriInvoke("selection_menu_set", { enabled }),
    savePng: (filename, base64Png) => tauriInvoke("media_save_png", { filename, base64Png }),
    // The current Rust bridge only accepts filename and base64Png. Until it
    // exposes scoped cache cleanup, let the reader recheck access and use
    // its system fallback. Never downgrade a scoped image to an untagged file.
    async sharePng(filename, base64Png, bookKey, scopeKey) {
      if (bookKey !== undefined || scopeKey !== undefined) return { shared: false };
      return tauriInvoke<{ shared: boolean }>("media_share_png", { filename, base64Png });
    },
    async copyPng(filename, base64Png, bookKey, scopeKey) {
      if (bookKey !== undefined || scopeKey !== undefined) return { copied: false };
      return tauriInvoke<{ copied: boolean }>("media_copy_png", { filename, base64Png });
    },
    listCustomFonts: () => tauriInvoke("fonts_list_custom"),
    importCustomFont: (filename, base64Font) =>
      tauriInvoke("fonts_import_custom", { filename, base64Font }),
    importCustomFontFile: importNativeFontFile,
    importCustomFontFromPath: (path) => tauriInvoke("fonts_import_from_path", { path }),
    removeCustomFont: (id) => tauriInvoke("fonts_remove_custom", { id }),
    getApiOrigin: () => tauriInvoke("api_origin_get"),
    setApiOrigin: (origin) => tauriInvoke("api_origin_set", { origin }),
    probeApiOrigin: (origin) => tauriInvoke("api_origin_probe", { origin: origin ?? null }),
    subscribeListCache,
    setVolumeTurn: (enabled) => tauriInvoke("volume_turn_set", { enabled }),
    resetPassword: (input) =>
      queueSessionMutation(() => tauriInvoke("auth_reset_password", { input })),
    withdrawCoReadingBubble: (bubbleId) => tauriInvoke("reading_withdraw_bubble", { bubbleId }),
    getCoReadingEssayDetail: (essayId) => tauriInvoke("reading_get_essay_detail", { essayId }),
    importBrowserFiles: importDroppedFiles,
    applySystemChrome: (state) => tauriInvoke("chrome_apply", { state }),
    setBackIntercept: (enabled) => tauriInvoke("back_intercept_set", { enabled }),
    getAppearancePrefs: () => tauriInvoke("prefs_get_appearance"),
    saveAppearancePrefs: (prefs) => tauriInvoke("prefs_save_appearance", { prefs }),
    getTypographyPrefs: () => tauriInvoke("prefs_get_typography"),
    saveTypographyPrefs: (prefs) => tauriInvoke("prefs_save_typography", { prefs }),
    async getBookTypography(bookId) {
      const pending = typographyWrites.get(bookId);
      if (pending) await pending.catch(() => null);
      return tauriInvoke("prefs_get_book_typography", { bookId });
    },
    patchBookTypography,
    getBookJourney: (bookId, cursor) => tauriInvoke("library_get_book_journey", { bookId, cursor }),
    listWishes: () => tauriInvoke("wishlist_list"),
    setWish: (input) => tauriInvoke("wishlist_set", { input }),
    listShelfBooks: () => tauriInvoke("library_list_shelf"),
    listShelfGroups: () => tauriInvoke("library_list_groups"),
    createShelfGroup: (name) => tauriInvoke("library_create_group", { name }),
    deleteShelfGroup: (groupId) => tauriInvoke("library_delete_group", { groupId }),
    assignBooksToGroup: (bookIds, groupId) =>
      tauriInvoke("library_assign_group", { bookIds, groupId }),
    updateBookMetadata: (bookId, patch) =>
      tauriInvoke("library_update_metadata", { bookId, patch }),
    markBooksFinished: (bookIds, finished) =>
      tauriInvoke("library_mark_finished", { bookIds, finished }),
    resetBookProgress: (bookId) => tauriInvoke("library_reset_progress", { bookId }),
    removeBooks: (bookIds) => tauriInvoke("library_remove_books", { bookIds }),
    setBookHideAnnotations: (bookId, hide) =>
      tauriInvoke("library_set_hide_annotations", { bookId, hide }),
    importFromNativePicker: async (mode) =>
      unpackImport(await tauriInvoke("library_import_picker", { mode })),
    importFromNativeFolder: async () => unpackImport(await tauriInvoke("library_import_folder")),
    relinkBookFile: (bookId) => tauriInvoke("library_relink_file", { bookId }),
    listWatchRoots: () => tauriInvoke("library_list_watch_roots"),
    addWatchRoot: () => tauriInvoke("library_add_watch_root"),
    removeWatchRoot: (id) => tauriInvoke("library_remove_watch_root", { id }),
    loadBookWindow,
    releaseBookWindow,
    readerLoadWindow: loadBookWindow,
    readerReleaseWindow: releaseBookWindow,
    loadBookChapters: (bookId, chapterIndex) =>
      tauriInvoke("reader_load_chapters", { bookId, chapterIndex }),
    reloadTxtEncoding: async (bookId, encoding) => {
      const result = await tauriInvoke<ReloadedTxt>("reader_reload_txt_encoding", {
        bookId,
        encoding,
      });
      return { ...result, bookmarks: result.bookmarks.map(normalizeBookmark) };
    },
    saveReadingProgress: (params) => tauriInvoke("reader_save_progress", { params }),
    searchFullText: (query, bookId) => tauriInvoke("reader_search_fts", { query, bookId }),
    listMarks: (bookId) => tauriInvoke("reader_list_marks", { bookId }),
    upsertMark: (mark) => tauriInvoke("reader_upsert_mark", { mark }),
    deleteMark: (markId, partition) => tauriInvoke("reader_delete_mark", { markId, partition }),
    listBookmarks: async (bookId) =>
      (await tauriInvoke<ReaderBookmark[]>("reader_list_bookmarks", { bookId })).map(
        normalizeBookmark,
      ),
    toggleBookmark: (input) => tauriInvoke("reader_toggle_bookmark", { input }),
    openSystemDictionary: (term) => tauriInvoke("reader_system_lookup", { term }),
    getCachedSession: () => tauriInvoke("auth_get_cached_session"),
    getSession: readSession,
    loginNative: (input) => queueSessionMutation(() => tauriInvoke("auth_login", { input })),
    registerNative: (input) => queueSessionMutation(() => tauriInvoke("auth_register", { input })),
    changePassword: (input) =>
      queueSessionMutation(() => tauriInvoke("auth_change_password", { input })),
    logout: () => queueSessionMutation(() => tauriInvoke("auth_logout")),
    listDevices: () => tauriInvoke("auth_list_devices"),
    revokeDevice: (sessionId) => tauriInvoke("auth_revoke_device", { sessionId }),
    updateProfile: (patch) => tauriInvoke("profile_update", { patch }),
    listCoReadingLobby: () => tauriInvoke("reading_list_lobby"),
    enrollCoReadingBook: (bookId) => tauriInvoke("reading_enroll", { bookId }),
    downloadCoReadingOffline: (bookId) => tauriInvoke("reading_download_offline", { bookId }),
    listCoReadingMatrix: (bookId) => tauriInvoke("reading_list_matrix", { bookId }),
    listCoReadingBubbles: (bookId, chapterIndex) =>
      tauriInvoke("reading_list_bubbles", { bookId, chapterIndex }),
    createCoReadingBubble: (input) => submit("reading_create_bubble", { input }),
    replyCoReadingBubble: (bubbleId, body) => submit("reading_reply_bubble", { bubbleId, body }),
    toggleBubbleLike: (bubbleId) => submit("reading_toggle_bubble_like", { bubbleId }),
    listCoReadingEssays: (bookId) => tauriInvoke("reading_list_essays", { bookId }),
    saveCoReadingEssay: (input) => {
      const { revision } = input;
      return submit("reading_save_essay", { input, revision });
    },
    listCircleFeed: (filter, pages, sort, cursor) =>
      tauriInvoke("circle_list_feed", { filter, pages, sort, cursor }),
    publishCircleExcerpt: async (submission) => {
      const input = sharedExcerpt(submission);
      return submit("circle_publish_excerpt", { input });
    },
    publishCircleBookList: (input) => submit("circle_publish_book_list", { input }),
    toggleCircleLike: (entryId) => submit("circle_toggle_like", { entryId }),
    replyCircleEntry: (entryId, body) => submit("circle_reply_entry", { entryId, body }),
    listBulletins: () => tauriInvoke("powlshaw_list_bulletins"),
    listSalonPosts: (kind, month, pages, sort, cursor) =>
      tauriInvoke("powlshaw_list_salon", { kind, month, pages, sort, cursor }),
    getSalonPostDetail: (postId, cursor) =>
      tauriInvoke("powlshaw_get_salon_detail", { postId, cursor }),
    publishSalonNote: (input) => submit("powlshaw_publish_salon_note", { input }),
    replySalonPost: (postId, body, parentReplyId) =>
      submit("powlshaw_reply_salon_post", { postId, body, parentReplyId }),
    toggleSalonLike: (postId) => submit("powlshaw_toggle_salon_like", { postId }),
    listLibraryEditions: () => tauriInvoke("powlshaw_list_library_editions"),
    listLibraryWorks: (editionSlug, query) =>
      tauriInvoke("powlshaw_list_library_works", { editionSlug, query }),
    loadLibraryWork: (workSlug, chapterSlug) =>
      tauriInvoke("powlshaw_load_library_work", { workSlug, chapterSlug }),
    listInbox: () => tauriInvoke("inbox_list"),
    markAllInboxRead: () => tauriInvoke("inbox_mark_all_read"),
    getReadingStats: () => tauriInvoke("stats_get_summary"),
    getByosStatus: () => tauriInvoke("byos_get_status"),
    byosGdriveStartAuth,
    startGoogleDriveAuth: byosGdriveStartAuth,
    byosGdriveCancelAuth: (nonce) => tauriInvoke("byos_gdrive_cancel_auth", { nonce }),
    byosGdriveTakePendingCallback,
    finishGoogleDriveAuth: (input) => {
      const code = input.code;
      const nonce = input.nonce;
      const syncBookFiles = Boolean(input.syncBookFiles);
      const autoSyncOnLaunch = input.autoSyncOnLaunch ?? true;
      // prettier-ignore
      return tauriInvoke("byos_gdrive_finish_auth", { code, nonce, syncBookFiles, autoSyncOnLaunch });
    },
    takePendingOAuthUrl: async () => (await byosGdriveTakePendingCallback()).url,
    configureByos: (input) => tauriInvoke("byos_configure", { input }),
    testByosConnection: (input) => tauriInvoke("byos_test_connection", { input }),
    triggerByosSync: () => tauriInvoke("byos_trigger_sync"),
    resolveByosConflict: (conflictId, resolution) =>
      tauriInvoke("byos_resolve_conflict", { conflictId, resolution }),
    disconnectByos: () => tauriInvoke("byos_disconnect"),
    importLocalBackup,
    backupPreviewLocal,
    exportNotes,
    exportNotesMarkdown: exportNotes,
    exportLocalBackup,
    getStorageUsage: () => tauriInvoke("storage_get_usage"),
    clearCache: () => tauriInvoke("storage_clear_cache"),
    getAppLockConfig: async () =>
      validateLockConfig(await tauriInvoke<AppLockConfig>("applock_get_config")),
    saveAppLockConfig: (config, newPin) => tauriInvoke("applock_save_config", { config, newPin }),
    verifyAppLockPin: (pin) => tauriInvoke("applock_verify_pin", { pin }),
    setAppLockState: (state) => tauriInvoke("applock_set_state", { state }),
    async checkForAppUpdate(fresh) {
      try {
        const info = await tauriInvoke<AppUpdateInfo>("app_check_update", { fresh });
        const status =
          info.status === "unavailable"
            ? info.status
            : releaseStatus(info.currentVersion, info.latestVersion);
        return { ...info, status, hasUpdate: status === "available" };
      } catch {
        return emptyAppUpdateInfo();
      }
    },
    openExternalUrl: (url) => tauriInvoke("app_open_external_url", { url }),
  };
}

let cachedPort: ClientPort | null = null;
export function getClientPort(): ClientPort {
  if (!cachedPort) {
    cachedPort = isTauriRuntime() ? createTauriClientAdapter() : createZeroDemoWebAdapter();
  }
  return cachedPort;
}

// ============================================================================
// Single State Machine for Android 16 Predictive Back (`ps-native-back`)
// ============================================================================
interface BackStackEntry {
  readonly id: number;
  handler: () => void;
}

const backStack: BackStackEntry[] = [];
let nextBackId = 1;
let backBridgeBound = false;
let confirmedBackIntercept: boolean | null = null;
let backSyncRunning = false;
let backSyncRequested = false;

async function syncNativeBackIntercept(): Promise<void> {
  // Serialize native calls and recheck the live stack if it changed during an invoke.
  backSyncRequested = true;
  if (backSyncRunning) return;
  backSyncRunning = true;
  while (backSyncRequested) {
    backSyncRequested = false;
    const shouldIntercept = backStack.length > 0;
    if (confirmedBackIntercept === shouldIntercept) continue;
    try {
      await getClientPort().setBackIntercept(shouldIntercept);
      confirmedBackIntercept = shouldIntercept;
    } catch {
      // The next stack change can retry, even if the desired state is unchanged.
    }
  }
  backSyncRunning = false;
}

export function bindNativeBackBridge(): () => void {
  if (typeof window === "undefined") return () => {};
  if (backBridgeBound) {
    void syncNativeBackIntercept();
    return () => {};
  }
  backBridgeBound = true;
  const onNativeBack = () => {
    const top = backStack[backStack.length - 1];
    if (top) {
      top.handler();
    }
  };
  window.addEventListener("ps-native-back", onNativeBack);
  void syncNativeBackIntercept();
  return () => {
    window.removeEventListener("ps-native-back", onNativeBack);
    backBridgeBound = false;
    confirmedBackIntercept = null;
  };
}

/**
 * Registers a LIFO back handler while `active` is true.
 * When the stack becomes empty, Android predictive-back-to-home is re-enabled natively.
 */
export function useBackHandler(active: boolean, handler: () => void): void {
  const handlerRef = useRef(handler);
  handlerRef.current = handler;

  useEffect(() => {
    if (!active) return;
    const entry: BackStackEntry = {
      id: nextBackId++,
      handler: () => handlerRef.current(),
    };
    backStack.push(entry);
    void syncNativeBackIntercept();
    return () => {
      const idx = backStack.findIndex((item) => item.id === entry.id);
      if (idx >= 0) backStack.splice(idx, 1);
      void syncNativeBackIntercept();
    };
  }, [active]);
}
