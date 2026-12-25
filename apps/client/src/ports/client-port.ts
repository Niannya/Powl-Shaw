import { useEffect, useRef } from "react";
import type {
  AppLockConfig,
  AppearancePrefs,
  ByosProviderKind,
  ByosStatus,
  CircleFeedEntry,
  CoReadingBookSummary,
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
  ReaderChapter,
  ReaderHighlightMark,
  ReaderTypographyPrefs,
  ReadingStatsSummary,
  SalonPostItem,
  SearchHit,
  ShelfBook,
  ShelfGroup,
  StorageMode,
  StorageUsageBreakdown,
  SystemChromeState,
  UserSession,
  WatchRootItem,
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
  dayPaper: "warm",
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

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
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

export interface ClientPort {
  // System chrome, predictive back & window
  applySystemChrome(state: SystemChromeState): Promise<void>;
  setBackIntercept(enabled: boolean): Promise<void>;
  getAppearancePrefs(): Promise<AppearancePrefs>;
  saveAppearancePrefs(prefs: AppearancePrefs): Promise<void>;
  getTypographyPrefs(): Promise<ReaderTypographyPrefs>;
  saveTypographyPrefs(prefs: ReaderTypographyPrefs): Promise<void>;

  // Bookshelf & local library (ZERO demo books)
  listShelfBooks(): Promise<readonly ShelfBook[]>;
  listShelfGroups(): Promise<readonly ShelfGroup[]>;
  createShelfGroup(name: string): Promise<ShelfGroup>;
  deleteShelfGroup(groupId: string): Promise<void>;
  assignBooksToGroup(bookIds: readonly string[], groupId: string | null): Promise<void>;
  updateBookMetadata(
    bookId: string,
    patch: { title?: string; author?: string; coverUrl?: string | null; bookMemo?: string },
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
  loadBookChapters(bookId: string): Promise<readonly ReaderChapter[]>;
  saveReadingProgress(params: {
    bookId: string;
    chapterIndex: number;
    chapterKey: string;
    chapterTitle: string;
    progressPercent: number;
    completedChapterKey?: string;
    elapsedSeconds?: number;
  }): Promise<void>;
  searchFullText(query: string, bookId?: string): Promise<readonly SearchHit[]>;
  listMarks(bookId?: string): Promise<readonly ReaderHighlightMark[]>;
  upsertMark(
    mark: Omit<ReaderHighlightMark, "createdAt" | "updatedAt"> & {
      createdAt?: string;
      updatedAt?: string;
    },
  ): Promise<ReaderHighlightMark>;
  deleteMark(markId: string): Promise<void>;
  listBookmarks(bookId: string): Promise<readonly ReaderBookmark[]>;
  toggleBookmark(input: {
    bookId: string;
    chapterIndex: number;
    chapterKey: string;
    chapterTitle: string;
    excerpt: string;
  }): Promise<boolean>;
  openSystemDictionary(term: string): Promise<boolean>;

  // Auth, devices & profile (100% native API)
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
  createCoReadingBubble(input: {
    bookId: string;
    chapterIndex: number;
    paragraphIndex: number;
    quoteText: string;
    body: string;
    visibility: "public" | "private_self";
  }): Promise<CoReadingBubbleItem>;
  replyCoReadingBubble(bubbleId: string, body: string): Promise<void>;
  toggleBubbleLike(bubbleId: string): Promise<void>;
  listCoReadingEssays(bookId: string): Promise<readonly CoReadingEssayItem[]>;
  saveCoReadingEssay(input: {
    bookId: string;
    title: string;
    body: string;
    hasSpoilerWarning: boolean;
  }): Promise<CoReadingEssayItem>;

  // Book circle
  listCircleFeed(
    filter: "all" | "coreading" | "excerpt" | "list",
  ): Promise<readonly CircleFeedEntry[]>;
  publishCircleExcerpt(input: {
    bookId?: string;
    bookTitle: string;
    bookAuthor: string;
    quoteText: string;
    commentary: string;
    policyMask: number;
  }): Promise<CircleFeedEntry>;
  publishCircleBookList(input: {
    title: string;
    description: string;
    items: readonly { title: string; author: string; recommendation: string }[];
  }): Promise<CircleFeedEntry>;
  toggleCircleLike(entryId: string): Promise<void>;
  replyCircleEntry(entryId: string, body: string): Promise<void>;

  // PowlShaw independent space (Bulletins + Salon + Read-only Library — NEVER added to bookshelf)
  listBulletins(): Promise<readonly PowlshawBulletinItem[]>;
  listSalonPosts(kind: "folio" | "note" | "thread"): Promise<readonly SalonPostItem[]>;
  publishSalonNote(input: {
    title: string;
    body: string;
    categoryLabel: string;
  }): Promise<SalonPostItem>;
  replySalonPost(postId: string, body: string): Promise<void>;
  listLibraryEditions(): Promise<readonly LibraryEventEdition[]>;
  listLibraryWorks(editionSlug?: string, query?: string): Promise<readonly LibraryWorkSummary[]>;
  loadLibraryWork(workSlug: string): Promise<LibraryWorkContent | null>;

  // Inbox, stats, BYOS, backup, storage & privacy lock
  listInbox(): Promise<readonly InboxMessage[]>;
  markAllInboxRead(): Promise<void>;
  getReadingStats(): Promise<ReadingStatsSummary>;
  getByosStatus(): Promise<ByosStatus>;
  configureByos(input: {
    provider: ByosProviderKind;
    endpointUrl?: string;
    bucket?: string;
    region?: string;
    username?: string;
    secret?: string;
    syncBookFiles: boolean;
  }): Promise<ByosStatus>;
  triggerByosSync(): Promise<ByosStatus>;
  resolveByosConflict(
    conflictId: string,
    resolution: "keep_both" | "keep_local" | "keep_remote",
  ): Promise<ByosStatus>;
  disconnectByos(): Promise<ByosStatus>;
  exportLocalBackup(includeOriginals: boolean): Promise<{ filename: string; bytes: number }>;
  getStorageUsage(): Promise<StorageUsageBreakdown>;
  clearCache(): Promise<StorageUsageBreakdown>;
  getAppLockConfig(): Promise<AppLockConfig>;
  saveAppLockConfig(config: AppLockConfig, newPin?: string): Promise<AppLockConfig>;
  verifyAppLockPin(pin: string): Promise<boolean>;
}

// ============================================================================
// Pure Browser / Zero-Demo Local Adapter (used outside Tauri or as fallback)
// ============================================================================
const LS_PREFIX = "ps_v3_";

function lsGet<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(LS_PREFIX + key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function lsSet(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(LS_PREFIX + key, JSON.stringify(value));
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
      html: paragraphs.map((p) => `<p data-p="${p.index}">${p.text}</p>`).join(""),
      paragraphs,
      wordCount,
    };
  });
}

function detectFormatFromName(name: string): ShelfBook["format"] {
  const lower = name.toLowerCase();
  if (lower.endsWith(".epub")) return "EPUB";
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "MD";
  if (lower.endsWith(".cbz")) return "CBZ";
  if (lower.endsWith(".zip")) return "ZIP";
  if (lower.endsWith(".mobi")) return "MOBI";
  if (lower.endsWith(".azw3")) return "AZW3";
  return "TXT";
}

function createZeroDemoWebAdapter(): ClientPort {
  const chaptersStore = new Map<string, readonly ReaderChapter[]>();

  const loadChaptersMap = (bookId: string): readonly ReaderChapter[] => {
    const cached = chaptersStore.get(bookId);
    if (cached) return cached;
    const saved = lsGet<readonly ReaderChapter[]>(`chapters_${bookId}`, []);
    chaptersStore.set(bookId, saved);
    return saved;
  };

  return {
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
      lsSet("appearance", prefs);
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
      lsSet("typography", prefs);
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
      lsSet("groups", [...groups, created]);
      return created;
    },
    async deleteShelfGroup(groupId) {
      const groups = lsGet<ShelfGroup[]>("groups", []).filter((g) => g.id !== groupId);
      lsSet("groups", groups);
      const books = lsGet<ShelfBook[]>("books", []).map((b) => ({
        ...b,
        groupIds: b.groupIds.filter((id) => id !== groupId),
      }));
      lsSet("books", books);
    },
    async assignBooksToGroup(bookIds, groupId) {
      const idSet = new Set(bookIds);
      const books = lsGet<ShelfBook[]>("books", []).map((b) => {
        if (!idSet.has(b.id)) return b;
        if (!groupId) return { ...b, groupIds: [] };
        const next = b.groupIds.includes(groupId) ? b.groupIds : [...b.groupIds, groupId];
        return { ...b, groupIds: next };
      });
      lsSet("books", books);
    },
    async updateBookMetadata(bookId, patch) {
      let updated: ShelfBook | null = null;
      const books = lsGet<ShelfBook[]>("books", []).map((b) => {
        if (b.id !== bookId) return b;
        updated = {
          ...b,
          title: patch.title !== undefined ? patch.title : b.title,
          author: patch.author !== undefined ? patch.author : b.author,
          coverUrl: patch.coverUrl !== undefined ? patch.coverUrl : (b.coverUrl ?? null),
          ...(patch.bookMemo !== undefined
            ? { bookMemo: patch.bookMemo }
            : b.bookMemo !== undefined
              ? { bookMemo: b.bookMemo }
              : {}),
        };
        return updated;
      });
      lsSet("books", books);
      return updated;
    },
    async markBooksFinished(bookIds, finished) {
      const idSet = new Set(bookIds);
      const books = lsGet<ShelfBook[]>("books", []).map((b) =>
        idSet.has(b.id)
          ? { ...b, isFinished: finished, progressPercent: finished ? 100 : b.progressPercent }
          : b,
      );
      lsSet("books", books);
    },
    async resetBookProgress(bookId) {
      const books = lsGet<ShelfBook[]>("books", []).map((b) =>
        b.id === bookId
          ? {
              ...b,
              currentChapterIndex: 0,
              completedChapterKeys: [],
              progressPercent: 0,
              isFinished: false,
            }
          : b,
      );
      lsSet("books", books);
    },
    async removeBooks(bookIds) {
      const idSet = new Set(bookIds);
      // Detach marks first (never lose user notes on book removal)
      const marks = lsGet<ReaderHighlightMark[]>("marks", []).map((m) =>
        m.bookId && idSet.has(m.bookId)
          ? { ...m, bookId: null, anchorState: "detached" as const, originLabel: m.bookTitle }
          : m,
      );
      lsSet("marks", marks);
      const books = lsGet<ShelfBook[]>("books", []).filter((b) => !idSet.has(b.id));
      lsSet("books", books);
    },
    async setBookHideAnnotations(bookId, hide) {
      const books = lsGet<ShelfBook[]>("books", []).map((b) =>
        b.id === bookId ? { ...b, hideAnnotations: hide } : b,
      );
      lsSet("books", books);
    },
    async importFromNativePicker() {
      return [];
    },
    async importFromNativeFolder() {
      return [];
    },
    async importBrowserFiles(files, mode) {
      const existing = lsGet<ShelfBook[]>("books", []);
      const imported: ShelfBook[] = [];
      for (const file of files) {
        const format = detectFormatFromName(file.name);
        const title = file.name.replace(/\.[^.]+$/, "");
        const text =
          format === "TXT" || format === "MD"
            ? await file.text()
            : `已导入 ${format} 书目《${title}》（完整二进制流式解析与真封面提取由 Tauri Rust 原生引擎执行）。`;
        const chapters = splitPlainTextToChapters(title, text);
        const bookId = uid("book");
        const now = new Date().toISOString();
        const book: ShelfBook = {
          id: bookId,
          origin: "local",
          stableIdentity: `local:${file.name}:${file.size}`,
          title,
          author: "未知作者",
          format,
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
        chaptersStore.set(bookId, chapters);
        lsSet(`chapters_${bookId}`, chapters);
        imported.push(book);
      }
      lsSet("books", [...imported, ...existing]);
      return imported;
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
      lsSet(
        "watch_roots",
        lsGet<WatchRootItem[]>("watch_roots", []).filter((r) => r.id !== id),
      );
    },

    async loadBookChapters(bookId) {
      return loadChaptersMap(bookId);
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
          currentChapterTitle: params.chapterTitle,
          completedChapterKeys: completed,
          progressPercent: params.progressPercent,
          isFinished: b.isFinished || (b.totalChapters > 0 && completed.length >= b.totalChapters),
          lastOpenedAt: now,
        };
      });
      lsSet("books", books);

      if (params.elapsedSeconds && params.elapsedSeconds >= 10) {
        const today = now.slice(0, 10);
        const days = lsGet<{ date: string; minutes: number; booksRead: string[] }[]>(
          "stats_days",
          [],
        );
        const bookTitle = books.find((b) => b.id === params.bookId)?.title ?? "";
        const existing = days.find((d) => d.date === today);
        const addMin = Math.max(1, Math.round(params.elapsedSeconds / 60));
        if (existing) {
          existing.minutes += addMin;
          if (bookTitle && !existing.booksRead.includes(bookTitle))
            existing.booksRead.push(bookTitle);
        } else {
          days.push({ date: today, minutes: addMin, booksRead: bookTitle ? [bookTitle] : [] });
        }
        lsSet("stats_days", days);
      }
    },
    async searchFullText(query, bookId) {
      const q = query.trim().toLowerCase();
      if (!q) return [];
      const books = lsGet<ShelfBook[]>("books", []).filter((b) =>
        !bookId ? true : b.id === bookId,
      );
      const hits: SearchHit[] = [];
      for (const book of books) {
        const chapters = loadChaptersMap(book.id);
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
      return bookId ? all.filter((m) => m.bookId === bookId) : all;
    },
    async upsertMark(input) {
      const now = new Date().toISOString();
      const all = lsGet<ReaderHighlightMark[]>("marks", []);
      const idx = all.findIndex((m) => m.id === input.id);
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
      lsSet("marks", all);
      return saved;
    },
    async deleteMark(markId) {
      lsSet(
        "marks",
        lsGet<ReaderHighlightMark[]>("marks", []).filter((m) => m.id !== markId),
      );
    },
    async listBookmarks(bookId) {
      return lsGet<ReaderBookmark[]>("bookmarks", []).filter((b) => b.bookId === bookId);
    },
    async toggleBookmark(input) {
      const all = lsGet<ReaderBookmark[]>("bookmarks", []);
      const existing = all.find(
        (b) => b.bookId === input.bookId && b.chapterIndex === input.chapterIndex,
      );
      if (existing) {
        lsSet(
          "bookmarks",
          all.filter((b) => b.id !== existing.id),
        );
        return false;
      }
      all.unshift({
        id: uid("bm"),
        ...input,
        createdAt: new Date().toISOString(),
      });
      lsSet("bookmarks", all);
      return true;
    },
    async openSystemDictionary() {
      return false;
    },

    async getSession() {
      return lsGet<UserSession | null>("session", null);
    },
    async loginNative(input) {
      throw new Error(
        `请通过原生端或配置破晓服务器后登录（当前离线预览模式：${input.identifier}）`,
      );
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

    async listCircleFeed() {
      return lsGet<CircleFeedEntry[]>("circle_local", []);
    },
    async publishCircleExcerpt(input) {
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
    async listSalonPosts(kind) {
      return lsGet<SalonPostItem[]>("salon_outbox", []).filter((p) => p.kind === kind);
    },
    async publishSalonNote(input) {
      const post: SalonPostItem = {
        id: uid("snote"),
        kind: "note",
        title: input.title,
        summary: input.body.slice(0, 120),
        body: input.body,
        authorName: "我",
        authorAvatarUrl: null,
        categoryLabel: input.categoryLabel || "随笔",
        replyCount: 0,
        pendingSync: true,
        createdAt: new Date().toISOString(),
        replies: [],
      };
      lsSet("salon_outbox", [post, ...lsGet<SalonPostItem[]>("salon_outbox", [])]);
      return post;
    },
    async replySalonPost() {},
    async listLibraryEditions() {
      return [];
    },
    async listLibraryWorks() {
      return [];
    },
    async loadLibraryWork() {
      return null;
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
      return lsGet<ByosStatus>("byos", {
        connected: false,
        provider: null,
        endpointLabel: "",
        syncBookFiles: false,
        lastSyncAt: null,
        pendingOps: 0,
        conflicts: [],
      });
    },
    async configureByos(input) {
      const next: ByosStatus = {
        connected: true,
        provider: input.provider,
        endpointLabel: input.endpointUrl || input.bucket || input.provider.toUpperCase(),
        syncBookFiles: input.syncBookFiles,
        lastSyncAt: new Date().toISOString(),
        pendingOps: 0,
        conflicts: [],
      };
      lsSet("byos", next);
      return next;
    },
    async triggerByosSync() {
      const current = await this.getByosStatus();
      const next = { ...current, lastSyncAt: new Date().toISOString(), pendingOps: 0 };
      lsSet("byos", next);
      return next;
    },
    async resolveByosConflict(conflictId) {
      const current = await this.getByosStatus();
      const next = {
        ...current,
        conflicts: current.conflicts.filter((c) => c.id !== conflictId),
      };
      lsSet("byos", next);
      return next;
    },
    async disconnectByos() {
      const next: ByosStatus = {
        connected: false,
        provider: null,
        endpointLabel: "",
        syncBookFiles: false,
        lastSyncAt: null,
        pendingOps: 0,
        conflicts: [],
      };
      lsSet("byos", next);
      return next;
    },
    async exportLocalBackup() {
      const payload = JSON.stringify({
        version: "v3",
        exportedAt: new Date().toISOString(),
        books: lsGet("books", []),
        groups: lsGet("groups", []),
        marks: lsGet("marks", []),
        bookmarks: lsGet("bookmarks", []),
        statsDays: lsGet("stats_days", []),
      });
      const blob = new Blob([payload], { type: "application/json" });
      const filename = `powlshaw-backup-${new Date().toISOString().slice(0, 10)}.json`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
      return { filename, bytes: blob.size };
    },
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
      return lsGet<AppLockConfig>("applock", {
        enabled: false,
        hasPin: false,
        biometricEnabled: false,
        idleLockSeconds: 300,
        privacyMaskOnBackground: false,
        hideTitleInShortcuts: false,
      });
    },
    async saveAppLockConfig(config, newPin) {
      const next = { ...config, hasPin: newPin ? true : config.hasPin };
      lsSet("applock", next);
      if (newPin) lsSet("applock_pin_hash", String(newPin.length) + ":" + btoa(newPin));
      return next;
    },
    async verifyAppLockPin(pin) {
      const stored = lsGet<string>("applock_pin_hash", "");
      return stored === String(pin.length) + ":" + btoa(pin);
    },
  };
}

function createTauriClientAdapter(): ClientPort {
  const fallback = createZeroDemoWebAdapter();
  return {
    ...fallback,
    applySystemChrome: (state) => tauriInvoke("chrome_apply", { state }),
    setBackIntercept: (enabled) => tauriInvoke("back_intercept_set", { enabled }),
    getAppearancePrefs: () => tauriInvoke("prefs_get_appearance"),
    saveAppearancePrefs: (prefs) => tauriInvoke("prefs_save_appearance", { prefs }),
    getTypographyPrefs: () => tauriInvoke("prefs_get_typography"),
    saveTypographyPrefs: (prefs) => tauriInvoke("prefs_save_typography", { prefs }),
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
    importFromNativePicker: (mode) => tauriInvoke("library_import_picker", { mode }),
    importFromNativeFolder: () => tauriInvoke("library_import_folder"),
    relinkBookFile: (bookId) => tauriInvoke("library_relink_file", { bookId }),
    listWatchRoots: () => tauriInvoke("library_list_watch_roots"),
    addWatchRoot: () => tauriInvoke("library_add_watch_root"),
    removeWatchRoot: (id) => tauriInvoke("library_remove_watch_root", { id }),
    loadBookChapters: (bookId) => tauriInvoke("reader_load_chapters", { bookId }),
    saveReadingProgress: (params) => tauriInvoke("reader_save_progress", { params }),
    searchFullText: (query, bookId) => tauriInvoke("reader_search_fts", { query, bookId }),
    listMarks: (bookId) => tauriInvoke("reader_list_marks", { bookId }),
    upsertMark: (mark) => tauriInvoke("reader_upsert_mark", { mark }),
    deleteMark: (markId) => tauriInvoke("reader_delete_mark", { markId }),
    listBookmarks: (bookId) => tauriInvoke("reader_list_bookmarks", { bookId }),
    toggleBookmark: (input) => tauriInvoke("reader_toggle_bookmark", { input }),
    openSystemDictionary: (term) => tauriInvoke("reader_system_lookup", { term }),
    getSession: () => tauriInvoke("auth_get_session"),
    loginNative: (input) => tauriInvoke("auth_login", { input }),
    registerNative: (input) => tauriInvoke("auth_register", { input }),
    changePassword: (input) => tauriInvoke("auth_change_password", { input }),
    logout: () => tauriInvoke("auth_logout"),
    listDevices: () => tauriInvoke("auth_list_devices"),
    revokeDevice: (sessionId) => tauriInvoke("auth_revoke_device", { sessionId }),
    updateProfile: (patch) => tauriInvoke("profile_update", { patch }),
    listCoReadingLobby: () => tauriInvoke("reading_list_lobby"),
    enrollCoReadingBook: (bookId) => tauriInvoke("reading_enroll", { bookId }),
    downloadCoReadingOffline: (bookId) => tauriInvoke("reading_download_offline", { bookId }),
    listCoReadingMatrix: (bookId) => tauriInvoke("reading_list_matrix", { bookId }),
    listCoReadingBubbles: (bookId, chapterIndex) =>
      tauriInvoke("reading_list_bubbles", { bookId, chapterIndex }),
    createCoReadingBubble: (input) => tauriInvoke("reading_create_bubble", { input }),
    replyCoReadingBubble: (bubbleId, body) =>
      tauriInvoke("reading_reply_bubble", { bubbleId, body }),
    toggleBubbleLike: (bubbleId) => tauriInvoke("reading_toggle_bubble_like", { bubbleId }),
    listCoReadingEssays: (bookId) => tauriInvoke("reading_list_essays", { bookId }),
    saveCoReadingEssay: (input) => tauriInvoke("reading_save_essay", { input }),
    listCircleFeed: (filter) => tauriInvoke("circle_list_feed", { filter }),
    publishCircleExcerpt: (input) => tauriInvoke("circle_publish_excerpt", { input }),
    publishCircleBookList: (input) => tauriInvoke("circle_publish_book_list", { input }),
    toggleCircleLike: (entryId) => tauriInvoke("circle_toggle_like", { entryId }),
    replyCircleEntry: (entryId, body) => tauriInvoke("circle_reply_entry", { entryId, body }),
    listBulletins: () => tauriInvoke("powlshaw_list_bulletins"),
    listSalonPosts: (kind) => tauriInvoke("powlshaw_list_salon", { kind }),
    publishSalonNote: (input) => tauriInvoke("powlshaw_publish_salon_note", { input }),
    replySalonPost: (postId, body) => tauriInvoke("powlshaw_reply_salon_post", { postId, body }),
    listLibraryEditions: () => tauriInvoke("powlshaw_list_library_editions"),
    listLibraryWorks: (editionSlug, query) =>
      tauriInvoke("powlshaw_list_library_works", { editionSlug, query }),
    loadLibraryWork: (workSlug) => tauriInvoke("powlshaw_load_library_work", { workSlug }),
    listInbox: () => tauriInvoke("inbox_list"),
    markAllInboxRead: () => tauriInvoke("inbox_mark_all_read"),
    getReadingStats: () => tauriInvoke("stats_get_summary"),
    getByosStatus: () => tauriInvoke("byos_get_status"),
    configureByos: (input) => tauriInvoke("byos_configure", { input }),
    triggerByosSync: () => tauriInvoke("byos_trigger_sync"),
    resolveByosConflict: (conflictId, resolution) =>
      tauriInvoke("byos_resolve_conflict", { conflictId, resolution }),
    disconnectByos: () => tauriInvoke("byos_disconnect"),
    exportLocalBackup: (includeOriginals) =>
      tauriInvoke("backup_export_local", { includeOriginals }),
    getStorageUsage: () => tauriInvoke("storage_get_usage"),
    clearCache: () => tauriInvoke("storage_clear_cache"),
    getAppLockConfig: () => tauriInvoke("applock_get_config"),
    saveAppLockConfig: (config, newPin) => tauriInvoke("applock_save_config", { config, newPin }),
    verifyAppLockPin: (pin) => tauriInvoke("applock_verify_pin", { pin }),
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
let lastInterceptSent: boolean | null = null;

function syncNativeBackIntercept(): void {
  const shouldIntercept = backStack.length > 0;
  if (lastInterceptSent === shouldIntercept) return;
  lastInterceptSent = shouldIntercept;
  void getClientPort()
    .setBackIntercept(shouldIntercept)
    .catch(() => {});
}

export function bindNativeBackBridge(): () => void {
  if (typeof window === "undefined") return () => {};
  if (backBridgeBound) {
    syncNativeBackIntercept();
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
  syncNativeBackIntercept();
  return () => {
    window.removeEventListener("ps-native-back", onNativeBack);
    backBridgeBound = false;
    lastInterceptSent = null;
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
    syncNativeBackIntercept();
    return () => {
      const idx = backStack.findIndex((item) => item.id === entry.id);
      if (idx >= 0) backStack.splice(idx, 1);
      syncNativeBackIntercept();
    };
  }, [active]);
}
