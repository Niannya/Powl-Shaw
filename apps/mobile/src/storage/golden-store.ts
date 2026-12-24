/**
 * Track 1 Golden Reading Prototype Persistent Store (`personal/library.sqlite` on native Android/iOS,
 * `localStorage` fallback in desktop browser dev mode).
 *
 * P0-1 / P1-5 / P1-6 Safety Invariants:
 * - Single shared SQLite initialization promise (zero duplicate handles under concurrency).
 * - Explicit distinction between empty DB (0 rows -> seed once) vs read failure (`{ ok: false }` ->
 *   blocks writes to prevent overwriting existing user library with bundled defaults!).
 * - Serialized/coalesced write queue with monotonic revision counter outside React state updaters.
 * - Full streaming EPUB/TXT/MD import with zero silent chapter truncation, SHA-256 `stableIdentity`,
 *   and real per-paragraph footnote anchor extraction.
 */
import type { PureFootnoteRun, TextLocator } from "@powlshaw/contracts";
import type { BunkoBookItem } from "@/components/BunkoCover";
import { exportBackup, importBackup, type BackupFormat, type RestoreConflict } from "@/backup";
import {
  ByosEngine,
  entity,
  GoogleDriveClient,
  oauth,
  OneDriveClient,
  tables as PERSONAL_BYOS_TABLES,
  type Key,
  type PersonalTable,
  type Provider,
} from "@/byos";
import {
  createMobileClient,
  syncReadingBook,
  type BookFiles,
  type ReadingSource,
} from "@/co-reading";
import { flushSalonOutbox, queueSalonNote, type SalonDraft } from "@/salon-outbox";
import { openEpub } from "@/formats/epub-loader";
import { openCbz, textPages } from "@/formats/md-cbz-loader";
import { inspectMobi, mobiPages } from "@/formats/mobi-gate";
import { importBook, streamingSha256 } from "@/formats/importer";
import type { ByteSource } from "@/formats/streaming-zip";
import { decodeText } from "@/formats/txt-stream";
import { hasNativeSqlite, PowlShawSqlite, type DatabaseHandle, type Partition } from "@/native";
import {
  context,
  openDualPartitionStore,
  type DualPartitionStore,
  type StoragePartition,
} from "./repository";
import { purgeBook, type PurgePlan } from "./purge";
import type { Input, ScopeKey } from "./schema";
import type { ComicPageItem } from "@/reader/ComicReaderView";
import type { ReadingDayRecord } from "@/stats/ReadingCalendarView";
import {
  type DayReadingPaper,
  type ExtraDimLevel,
  type HighlightColor,
  type HighlightStyle,
  type InterfacePaper,
  type NightReadingPaper,
} from "@/lib/mobile-tokens";

export interface BookFootnote {
  readonly id: string;
  readonly label: string;
  readonly paragraphIndex: number;
  readonly originChapterIndex: number;
  readonly originParagraphIndex: number;
  readonly runs: readonly PureFootnoteRun[];
}

export interface BookChapter {
  readonly id: string;
  readonly ordinalLabel: string;
  readonly title: string;
  readonly epigraph?: string;
  readonly paragraphs: readonly string[];
  readonly footnotes: readonly BookFootnote[];
  readonly canonicalWorkSlug?: string;
  readonly canonicalChapterSlug?: string;
  readonly roundEventSlug?: string;
  readonly trackSlug?: string;
  readonly contentRevision?: number;
  readonly creditedAuthorSlugs?: readonly string[];
}

export interface StoredBook extends BunkoBookItem {
  readonly chapters: readonly BookChapter[];
  readonly lastOpenedAt: number;
  readonly remoteRef?: string;
  readonly canonicalWorkSlug?: string;
  readonly roundEventSlug?: string;
  readonly trackSlug?: string;
  readonly contentRevision?: number;
  readonly creditedAuthorSlugs?: readonly string[];
  readonly comicPages?: readonly ComicPageItem[];
  readonly comicPageCount?: number;
  readonly txtEncoding?: "utf-8" | "gb18030" | "big5" | "utf-16le";
  readonly autoScroll?: boolean;
}

export interface StoredMark {
  readonly id: string;
  readonly bookId: string;
  readonly chapterIndex: number;
  readonly paragraphIndex: number;
  readonly startUtf16: number;
  readonly endUtf16: number;
  readonly quote: string;
  readonly note: string;
  readonly color: HighlightColor;
  readonly style: HighlightStyle;
  readonly anchorState?: "anchored" | "needs_relocation" | "detached";
  readonly createdAt: number;
}

export interface ReaderPrefs {
  readonly interfacePaper: InterfacePaper;
  readonly themePreference: "system" | "light" | "dark";
  readonly dayPaper: DayReadingPaper;
  readonly nightPaper: NightReadingPaper;
  readonly extraDim: ExtraDimLevel;
  readonly appearanceRevision: number;
  readonly baseFontSize: number;
  readonly spacingPreset: "compact" | "normal" | "relaxed";
  readonly marginPreset: "narrow" | "normal" | "wide";
  readonly fontKey: string;
  readonly originalStyle: boolean;
  readonly pageMode: "cover" | "slide" | "scroll";
  readonly writingMode: "horizontal" | "vertical";
  readonly twoColumnEnabled: boolean;
  readonly oneHandMode: boolean;
  readonly hapticsEnabled: boolean;
  readonly volumeKeyTurn: boolean;
  readonly privacyVeilEnabled: boolean;
  /** D93 2026-12-24 revision: per-book manual hide toggle (defaults false -> show bubbles directly). */
  readonly hideSharedBubblesByBook: Readonly<Record<string, boolean>>;
}

export interface BookProgress {
  readonly bookId: string;
  readonly chapterIndex: number;
  readonly locator?: TextLocator;
  readonly progressPct: number;
  readonly bookmarkedChapters: readonly number[];
  readonly updatedAt: number;
}

export interface GoldenStateSnapshot {
  readonly storageBackend: "sqlite-native" | "browser-localstorage";
  readonly revision: number;
  readonly accountScope?: string | null;
  readonly ownedAuthorSlugs?: readonly string[];
  readonly revokedBookIds?: readonly string[];
  readonly tombstonedMarkIds?: readonly string[];
  readonly books: readonly StoredBook[];
  readonly progress: Readonly<Record<string, BookProgress>>;
  readonly marks: readonly StoredMark[];
  readonly memos: Readonly<Record<string, string>>;
  readonly readingDays: Readonly<Record<string, ReadingDayRecord>>;
  readonly prefs: ReaderPrefs;
}

export type LoadGoldenResult =
  | { readonly ok: true; readonly state: GoldenStateSnapshot; readonly seeded: boolean }
  | { readonly ok: false; readonly error: string };

export const DEFAULT_READER_PREFS: ReaderPrefs = {
  interfacePaper: "washi",
  themePreference: "light",
  dayPaper: "warm",
  nightPaper: "obsidian",
  extraDim: 0,
  appearanceRevision: 1,
  baseFontSize: 18,
  spacingPreset: "normal",
  marginPreset: "normal",
  fontKey: "default",
  originalStyle: false,
  pageMode: "cover",
  writingMode: "horizontal",
  twoColumnEnabled: false,
  oneHandMode: false,
  hapticsEnabled: true,
  volumeKeyTurn: true,
  privacyVeilEnabled: false,
  hideSharedBubblesByBook: {},
};

export const BUNDLED_GOLDEN_BOOKS: readonly StoredBook[] = [
  {
    id: "book_glass_tower",
    stableIdentity: "reading:cat-case-2026",
    title: "关于三花猫娘发疯病例之真相",
    author: "林晚",
    sourceKind: "reading_book",
    format: "共读",
    progressPct: 33,
    progressLabel: "第 1 章 · 33%",
    chapterTitle: "第一章 玻璃塔与清晨六点",
    lastOpenedAt: 1798050000000,
    chapters: [
      {
        id: "ch-1",
        ordinalLabel: "CHAPTER 01",
        title: "第一章 玻璃塔与清晨六点",
        epigraph: "“一切尚未命名的清晨，都在旧报摊的油墨气味里醒来。”",
        paragraphs: [
          "清晨六点，他推开朝北的那扇木窗，街角报摊上的油墨味混着冷雾飘了进来。钟楼刚好敲过六下，远处港口的汽笛拉出一条很细的灰线，像折角压过的一页宣纸。",
          "守夜人把那册手抄的病历夹进大衣内袋，沿着东石堤向玻璃塔走去。海面起了一层薄潮，堤岸上的煤气灯还留着昨夜未熄的淡青余光。",
          "他在第三级石阶前停住脚步，看见一只三花猫蹲在旧书摊的帆布篷顶上，盯着钟楼发呆。病历第一页的边注写着：凡是听见六点钟声后仍回头的人，都会记得东石堤的雾。",
        ],
        footnotes: [
          {
            id: "fn-1",
            label: "注 ①",
            paragraphIndex: 1,
            originChapterIndex: 0,
            originParagraphIndex: 2,
            runs: [
              { type: "text", text: "东石堤旧称“海港防波堤”，见于 " },
              { type: "em", text: "1928 年港口测绘图" },
              { type: "text", text: " 卷二附注。" },
            ],
          },
          {
            id: "fn-1b",
            label: "注 ②",
            paragraphIndex: 1,
            originChapterIndex: 1,
            originParagraphIndex: 0,
            runs: [{ type: "text", text: "煤气灯于次年冬夜改接电铃线路，详参第二章阅览室记事。" }],
          },
        ],
      },
      {
        id: "ch-2",
        ordinalLabel: "CHAPTER 02",
        title: "第二章 东石堤的回声",
        paragraphs: [
          "推开玻璃塔二楼的阅览室，长桌上摊着四份不同年份的病例摘要。守夜人摘下沾满雾气的眼镜，在空白处记下第一条线索：钟楼的摆锤曾在去冬停过三分钟。",
          "窗外传来的渡轮汽笛打断了他的笔尖。三花猫从窗台跳上案头，踩过那张画满等高线的港湾草图，留下一枚极淡的湿印。",
          "“如果每座塔都只保存一种声音，”医生在信末写道，“那么东石堤的玻璃塔一定保存着六点整的钟声与潮水。”",
        ],
        footnotes: [
          {
            id: "fn-2",
            label: "注 ①",
            paragraphIndex: 0,
            originChapterIndex: 0,
            originParagraphIndex: 0,
            runs: [{ type: "text", text: "参看第一章清晨六点钟楼停摆与港口汽笛记录。" }],
          },
        ],
      },
      {
        id: "ch-3",
        ordinalLabel: "CHAPTER 03",
        title: "第三章 合卷时的渡口（终章）",
        paragraphs: [
          "当最后一份病历核对完毕，晨雾正好在玻璃塔外彻底散开。天光沿着书页折角铺满长桌，守夜人合上抄本，把一枚朱砂书签留在终页。",
          "东石堤的石阶已经干透，报摊老板开始整理今日份的季刊。远处的渡轮鸣过第三声汽笛，三花猫伸了个懒腰，跳进晒暖的纸箱里睡去。",
          "一切归于安静。风吹过翻开的目录页，只剩下纸张本身极轻的沙沙声。",
        ],
        footnotes: [],
      },
    ],
  },
  {
    id: "book_anthology_10",
    stableIdentity: "event:powlshaw-10",
    remoteRef: "event:powlshaw-10",
    canonicalWorkSlug: "archivist-shadow",
    roundEventSlug: "powlshaw-10",
    trackSlug: "literature",
    contentRevision: 1,
    creditedAuthorSlugs: ["lin-wan"],
    title: "第十届破晓杯入围全集",
    author: "破晓编委会",
    sourceKind: "site_anthology",
    format: "合订卷",
    progressPct: 68,
    progressLabel: "共 32 篇",
    chapterTitle: "文学赛道 · 记录员的阴影",
    zoneAccent: "core",
    lastOpenedAt: 1798040000000,
    chapters: [
      {
        id: "anth-1",
        ordinalLabel: "文学赛道 · 01",
        title: "记录员的阴影",
        canonicalWorkSlug: "archivist-shadow",
        roundEventSlug: "powlshaw-10",
        trackSlug: "literature",
        contentRevision: 1,
        creditedAuthorSlugs: ["lin-wan"],
        paragraphs: [
          "档案室的吊扇转得很慢，像一枚卡在半空的钟摆。记录员翻开第十册目录，在页脚写下今天的日期。",
          "走廊尽头的窗户正对操场，黄昏的光斜着切进柜架之间，把旧书脊照出深浅不一的纸阶。",
        ],
        footnotes: [],
      },
    ],
  },
  {
    id: "book_proces_verbal",
    stableIdentity: "sha256:le-clezio-proces-verbal",
    title: "诉讼笔录",
    author: "J.-M. G. Le Clézio",
    sourceKind: "local",
    format: "EPUB",
    progressPct: 15,
    progressLabel: "第 1 章 · 15%",
    chapterTitle: "第一章 港口与白昼",
    lastOpenedAt: 1798030000000,
    chapters: [
      {
        id: "pv-1",
        ordinalLabel: "PART I",
        title: "第一章 港口与白昼",
        paragraphs: [
          "人往往在最平静的午后决定离开一座居住了十年的城。阳光白得刺眼，街道像一张尚未印字的铜版纸。",
          "他把门钥匙放在窗台外沿，沿着斜坡一路走到防波堤尽头，听海浪一遍遍拍打堤石。",
        ],
        footnotes: [],
      },
    ],
  },
];

const BROWSER_STORAGE_KEY = "powlshaw_v2_golden_state_v1";

// Single shared initialization promise (prevents concurrent duplicate native handles)
let initDbPromise: Promise<DatabaseHandle | null> | null = null;

function ensureNativeDb(): Promise<DatabaseHandle | null> {
  if (!hasNativeSqlite()) return Promise.resolve(null);
  if (initDbPromise) return initDbPromise;
  initDbPromise = (async () => {
    const handle = await PowlShawSqlite.openPartition({ partition: "personal" });
    await PowlShawSqlite.execute({
      handle: handle.handle,
      sql: `CREATE TABLE IF NOT EXISTS golden_kv (
        key TEXT PRIMARY KEY NOT NULL,
        value_json TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1,
        updated_at INTEGER NOT NULL
      )`,
    });
    // Idempotent schema migration for databases created before `revision` column existed
    const cols = await PowlShawSqlite.query({
      handle: handle.handle,
      sql: "PRAGMA table_info(golden_kv)",
    });
    const hasRevision = cols.rows.some((r) => r["name"] === "revision");
    if (!hasRevision) {
      await PowlShawSqlite.execute({
        handle: handle.handle,
        sql: "ALTER TABLE golden_kv ADD COLUMN revision INTEGER NOT NULL DEFAULT 1",
      });
    }
    return handle;
  })().catch((err) => {
    initDbPromise = null;
    throw err;
  });
  return initDbPromise;
}

// Live synchronous revocation listeners (`P0-3`: immediately close active reader on taken_down / D22 / D79)
export type BookRevocationEvent = {
  readonly scope: string;
  readonly kind: "purge_book" | "purge_work_ref";
  readonly rootRef: string;
  readonly reason: "D79" | "D22" | "taken_down";
};

const revocationListeners = new Set<(event: BookRevocationEvent) => void>();

export function subscribeBookRevocation(
  listener: (event: BookRevocationEvent) => void,
): () => void {
  revocationListeners.add(listener);
  return () => {
    revocationListeners.delete(listener);
  };
}

function notifyRevocation(event: BookRevocationEvent): void {
  for (const listener of revocationListeners) {
    try {
      listener(event);
    } catch {
      // Never let a UI subscriber abort storage revocation
    }
  }
}

export function isPersonalBook(book: Pick<StoredBook, "sourceKind">): boolean {
  return book.sourceKind === "local" || book.sourceKind === "personal_cloud";
}

/**
 * Canonical filesystem directory for a physical partition scope (`P0-1`):
 * strips the internal SQLite `acct:` prefix so writes, install cleanup, and physical purges
 * always target the exact same `accounts/<scope>` or `personal` directory.
 */
export function scopeDir(scope: string): string {
  return scope === "device" ? "personal" : `accounts/${scope.replace(/^acct:/, "")}`;
}

function partitionDescriptor(scope: string): Partition {
  return scope === "device"
    ? { partition: "personal" }
    : { partition: "account", scope: scope.replace(/^acct:/, "") };
}

/**
 * Deletes every file referenced by a purge plan directly inside the native SQLite/ReaderHost
 * partition root (`noBackupFilesDir` on Android / `Application Support` on iOS), including
 * recursively purging `books/<bookId>` (catching all staged `ch_*.html`) when `book.destroy` is true!
 */
async function deleteNativePartitionFiles(plan: PurgePlan): Promise<void> {
  const part = partitionDescriptor(plan.scope);
  const paths = new Set<string>();
  for (const book of plan.affectedBooks) {
    for (const rel of book.paths) paths.add(rel);
    if (book.destroy) {
      paths.add(`books/${book.id}`);
    }
  }
  for (const fts of plan.ftsFiles) {
    paths.add(fts);
    paths.add(`${fts}-wal`);
    paths.add(`${fts}-shm`);
  }
  for (const path of paths) {
    await PowlShawSqlite.deletePartitionFile({ ...part, path });
  }
}

async function removeNativeInstallationFile(scope: ScopeKey, path: string): Promise<void> {
  await PowlShawSqlite.deletePartitionFile({ ...partitionDescriptor(scope), path });
}

// Dual-partition 20-table repository initialized alongside legacy KV for seamless V2 native upgrade
let dualStorePromise: Promise<DualPartitionStore | null> | null = null;

export function ensureDualStore(): Promise<DualPartitionStore | null> {
  if (!hasNativeSqlite()) return Promise.resolve(null);
  if (dualStorePromise) return dualStorePromise;
  dualStorePromise = openDualPartitionStore(
    PowlShawSqlite,
    {
      revoke: (target) => {
        notifyRevocation(target);
      },
      quarantineDelete: async (plan) => {
        await deleteNativePartitionFiles(plan);
      },
    },
    removeNativeInstallationFile,
  ).catch(() => {
    dualStorePromise = null;
    return null;
  });
  return dualStorePromise;
}

const SALON_OUTBOX_KEY_PREFIX = "powlshaw_v2_salon_outbox_v1:";

export interface PersistedSalonOutboxEntry {
  readonly id: string;
  readonly draft: SalonDraft;
  readonly createdAt: number;
}

function salonOutboxKey(accountScope: string): string {
  return `${SALON_OUTBOX_KEY_PREFIX}${accountScope}`;
}

export function loadLocalSalonOutbox(
  accountScope?: string | null,
): readonly PersistedSalonOutboxEntry[] {
  if (!accountScope || hasNativeSqlite()) return [];
  try {
    const raw = window.localStorage.getItem(salonOutboxKey(accountScope));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as PersistedSalonOutboxEntry[]) : [];
  } catch {
    return [];
  }
}

function saveLocalSalonOutbox(
  accountScope: string,
  entries: readonly PersistedSalonOutboxEntry[],
): void {
  if (hasNativeSqlite()) return;
  try {
    window.localStorage.setItem(salonOutboxKey(accountScope), JSON.stringify(entries));
  } catch {
    // Ignore browser quota restrictions
  }
}

/**
 * Loads durable Salon outbox strictly scoped to `accountScope`.
 * On native SQLite, reads exclusively from `accounts/<scope>/account.sqlite` (ZERO localStorage);
 * in browser dev fallback, reads strictly from the account-scoped localStorage key.
 */
export async function loadAccountSalonOutbox(
  accountScope: string | null,
): Promise<readonly PersistedSalonOutboxEntry[]> {
  if (!accountScope) return [];
  const dual = await ensureDualStore();
  if (hasNativeSqlite()) {
    if (!dual) throw new Error("本地账号数据库未就绪，无法读取随笔队列");
    const accountStore = await dual.account(accountScope);
    const pending = await accountStore.list("sync_outbox", {
      channel: "powlshaw",
      op: "salon_note",
      state: "pending",
    });
    const drafts = await accountStore.list("drafts", { kind: "salon_note" });
    const draftById = new Map(drafts.map((d) => [d.id, d]));
    const out: PersistedSalonOutboxEntry[] = [];
    for (const row of pending) {
      const draftRow = draftById.get(row.entity_ref);
      if (!draftRow) continue;
      try {
        out.push({
          id: row.operation_id,
          draft: JSON.parse(draftRow.body_json) as SalonDraft,
          createdAt: draftRow.updated_at,
        });
      } catch {
        // Ignore malformed draft row
      }
    }
    return out;
  }
  return loadLocalSalonOutbox(accountScope);
}

/**
 * Durable Salon outbox enqueue (`P1-7` + `Reg-3`): strictly requires an authenticated `accountScope`.
 * On native devices, persists EXCLUSIVELY inside the account SQLite partition and throws explicitly
 * if SQLite initialization fails (zero silent draft loss!).
 */
export async function enqueueDurableSalonNote(
  accountScope: string | null,
  draft: SalonDraft,
): Promise<PersistedSalonOutboxEntry> {
  if (!accountScope) {
    throw new Error("请先登录破晓账号后再发布展厅随笔");
  }
  const dual = await ensureDualStore();
  if (hasNativeSqlite()) {
    if (!dual) throw new Error("本地账号数据库未就绪，展厅随笔未能保存");
    const accountStore = await dual.account(accountScope);
    const id = await queueSalonNote(accountStore, draft);
    return { id, draft, createdAt: Date.now() };
  }
  const entry: PersistedSalonOutboxEntry = {
    id: crypto.randomUUID(),
    draft,
    createdAt: Date.now(),
  };
  const next = [...loadLocalSalonOutbox(accountScope), entry];
  saveLocalSalonOutbox(accountScope, next);
  return entry;
}

export async function flushDurableSalonOutbox(
  accountScope: string | null,
  deviceToken: string | null,
): Promise<readonly PersistedSalonOutboxEntry[]> {
  if (!accountScope || !deviceToken) return loadAccountSalonOutbox(accountScope);
  const dual = await ensureDualStore();
  if (hasNativeSqlite()) {
    if (!dual) throw new Error("本地账号数据库未就绪，无法发送随笔队列");
    const accountStore = await dual.account(accountScope);
    const client = createMobileClient(deviceToken);
    await flushSalonOutbox(accountStore, client);
    return loadAccountSalonOutbox(accountScope);
  }
  return loadLocalSalonOutbox(accountScope);
}

/**
 * Personal-only backup export (`P0-1`): strictly isolates `personal/` data (local & personal_cloud)
 * so copyrighted co-reading books, quotes, marks, memos, and preferences NEVER enter JSON, MD, or ZIP.
 */
export async function exportPersonalPartitionBackup(
  state: GoldenStateSnapshot,
  format: BackupFormat,
): Promise<Uint8Array> {
  const dual = await ensureDualStore();
  if (dual) {
    // Scrub any legacy per-device BYOS writer ID from `preferences` and `sync_outbox` before export (`P1-B`)
    const legacyDeviceRef = entity("preferences", {
      scope_key: "device",
      target_kind: "global",
      target_id: "byos",
      key: "device_id",
    });
    await context(dual.personal).run((ctx) =>
      ctx.db.transaction(async () => {
        await ctx.db.exec(
          "DELETE FROM preferences WHERE target_kind='global' AND target_id='byos' AND key='device_id'",
        );
        await ctx.db.exec(
          "DELETE FROM sync_outbox WHERE channel='byos' AND entity_ref=?",
          legacyDeviceRef,
        );
      }),
    );
    return exportBackup(dual.personal, format);
  }
  // Browser dev fallback: strictly filter every entity by personal book ownership (ZERO reading_book leakage!)
  const personalBooks = state.books.filter(
    (b) => b.sourceKind === "local" || b.sourceKind === "personal_cloud",
  );
  const personalBookIds = new Set(personalBooks.map((b) => b.id));
  const personalMarks = state.marks.filter((m) => personalBookIds.has(m.bookId));
  const personalMemos = Object.fromEntries(
    Object.entries(state.memos).filter(([bookId]) => personalBookIds.has(bookId)),
  );
  const personalHidePrefs = Object.fromEntries(
    Object.entries(state.prefs.hideSharedBubblesByBook).filter(([bookId]) =>
      personalBookIds.has(bookId),
    ),
  );
  const payload = {
    version: 1 as const,
    exportedAt: new Date().toISOString(),
    personalBooks,
    marks: personalMarks,
    memos: personalMemos,
    prefs: { ...state.prefs, hideSharedBubblesByBook: personalHidePrefs },
  };
  const jsonText = JSON.stringify(payload, null, 2);
  const mdLines = ["# 破晓个人阅读笔记备份"];
  for (const m of personalMarks) {
    const title = personalBooks.find((b) => b.id === m.bookId)?.title ?? "未分类";
    mdLines.push(`## 《${title}》\n\n> ${m.quote}\n\n${m.note || ""}`);
  }
  const mdBody = mdLines.join("\n\n");
  const enc = new TextEncoder();
  if (format === "json") return enc.encode(jsonText);
  if (format === "md") return enc.encode(`${mdBody}\n\n~~~powlshaw-json\n${jsonText}\n~~~\n`);
  const { ZipWriter, Uint8ArrayWriter, TextReader } = await import("@zip.js/zip.js");
  const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false, level: 0 });
  await writer.add("library.json", new TextReader(jsonText));
  await writer.add("notes.md", new TextReader(mdBody));
  return writer.close();
}

export interface BackupImportConflict {
  readonly id: string;
  readonly entityKind: "mark" | "memo" | "other";
  readonly entityRef: string;
  readonly rawEntityRef?: string;
  readonly incomingRowJson?: string;
  readonly bookTitle: string;
  readonly localText: string;
  readonly localUpdatedAt: string;
  readonly remoteText: string;
  readonly remoteUpdatedAt: string;
}

export interface BackupImportOutcome {
  readonly inserted: number;
  readonly conflicts: readonly BackupImportConflict[];
  readonly mergedState?: GoldenStateSnapshot;
}

export function parsePersonalEntityRef(rawRef: string): {
  readonly entityKind: "mark" | "memo" | "other";
  readonly entityRef: string;
} {
  try {
    const parsed = JSON.parse(rawRef) as unknown;
    if (Array.isArray(parsed) && parsed.length === 2) {
      const [table, key] = parsed as [string, Record<string, unknown>];
      if (table === "marks" && typeof key?.["id"] === "string") {
        const markId = key["id"];
        if (markId.startsWith("memo:")) {
          return { entityKind: "memo", entityRef: markId.slice(5) };
        }
        return { entityKind: "mark", entityRef: markId };
      }
      return { entityKind: "other", entityRef: rawRef };
    }
  } catch {
    // Fall back to legacy colon format if encountered
  }
  if (rawRef.startsWith("marks:")) {
    const markId = rawRef.slice(6);
    return markId.startsWith("memo:")
      ? { entityKind: "memo", entityRef: markId.slice(5) }
      : { entityKind: "mark", entityRef: markId };
  }
  return { entityKind: "other", entityRef: rawRef };
}

export async function mergePersonalPartitionIntoState(
  personalStore: StoragePartition,
  currentState: GoldenStateSnapshot,
  preferPartition = false,
): Promise<GoldenStateSnapshot> {
  const [booksRows, progressRows, marksRows, prefsRows, tombstoneRows] = await Promise.all([
    personalStore.list("local_books"),
    personalStore.list("reading_progress"),
    personalStore.list("marks"),
    personalStore.list("preferences"),
    personalStore.list("byos_tombstones"),
  ]);
  const tombstonedRefs = new Set(tombstoneRows.map((t) => t.entity_ref));
  const prevPersonalBookIds = new Set(currentState.books.filter(isPersonalBook).map((b) => b.id));
  const partitionPersonalBookIds = new Set(
    booksRows
      .filter(
        (r) =>
          (r.source_kind === "local" || r.source_kind === "personal_cloud") &&
          !tombstonedRefs.has(entity("local_books", { id: r.id })),
      )
      .map((r) => r.id),
  );
  // Honor deletion tombstones & authoritative partition removals so remotely deleted personal books
  // can never be resurrected from `currentState` (`P0-A`).
  const nextBooks = currentState.books.filter((b) => {
    if (!isPersonalBook(b)) return true;
    if (tombstonedRefs.has(entity("local_books", { id: b.id }))) return false;
    if (preferPartition && !partitionPersonalBookIds.has(b.id)) return false;
    return true;
  });
  const validTxtEncodings = new Set(["utf-8", "gb18030", "big5", "utf-16le"]);
  for (const row of booksRows) {
    if (row.source_kind !== "local" && row.source_kind !== "personal_cloud") continue;
    if (tombstonedRefs.has(entity("local_books", { id: row.id }))) continue;
    const rowEncoding =
      row.txt_encoding && validTxtEncodings.has(row.txt_encoding)
        ? (row.txt_encoding as StoredBook["txtEncoding"])
        : undefined;
    const existingIdx = nextBooks.findIndex((b) => b.id === row.id);
    if (existingIdx < 0) {
      nextBooks.push({
        id: row.id,
        stableIdentity: row.stable_identity,
        title: row.title,
        author: row.author ?? "本地导入",
        sourceKind: row.source_kind,
        format: (row.format as StoredBook["format"]) || "EPUB",
        ...(rowEncoding ? { txtEncoding: rowEncoding } : {}),
        progressPct: 0,
        progressLabel: "未读",
        chapterTitle: "正文",
        lastOpenedAt: row.last_opened_at ?? row.created_at,
        chapters: [
          {
            id: "restored-ch-0",
            ordinalLabel: "CHAPTER 01",
            title: row.title,
            paragraphs: ["（已从个人备份恢复书目记录，可重新导入原文或从个人云盘下载正文）"],
            footnotes: [],
          },
        ],
      });
    } else if (preferPartition) {
      const prior = nextBooks[existingIdx]!;
      const nextBook: StoredBook = {
        ...prior,
        title: row.title,
        author: row.author ?? prior.author,
        contentRevision: row.content_revision,
        lastOpenedAt: row.last_opened_at ?? prior.lastOpenedAt,
        ...(rowEncoding ? { txtEncoding: rowEncoding } : {}),
      };
      nextBooks[existingIdx] = nextBook;
    }
  }
  const personalBookIds = new Set(nextBooks.filter(isPersonalBook).map((b) => b.id));
  const nextProgress: Record<string, BookProgress> = Object.fromEntries(
    Object.entries(currentState.progress).filter(([id]) => {
      if (!prevPersonalBookIds.has(id)) return true;
      if (preferPartition) return false;
      return (
        personalBookIds.has(id) && !tombstonedRefs.has(entity("reading_progress", { book_id: id }))
      );
    }),
  );
  for (const row of progressRows) {
    if (!personalBookIds.has(row.book_id) || !row.current_locator) continue;
    if (tombstonedRefs.has(entity("reading_progress", { book_id: row.book_id }))) continue;
    try {
      const parsed = JSON.parse(row.current_locator) as Partial<BookProgress>;
      const existing = nextProgress[row.book_id];
      if (preferPartition || !existing || row.updated_at >= existing.updatedAt) {
        nextProgress[row.book_id] = {
          bookId: row.book_id,
          chapterIndex: Number(parsed.chapterIndex ?? existing?.chapterIndex ?? 0),
          ...(parsed.locator ? { locator: parsed.locator } : {}),
          progressPct: Number(parsed.progressPct ?? existing?.progressPct ?? 0),
          bookmarkedChapters: Array.isArray(parsed.bookmarkedChapters)
            ? parsed.bookmarkedChapters
            : (existing?.bookmarkedChapters ?? []),
          updatedAt: row.updated_at,
        };
      }
    } catch {
      // Ignore non-JSON legacy locator strings
    }
  }
  const nonPersonalMarks = currentState.marks.filter(
    (m) => !prevPersonalBookIds.has(m.bookId) && !personalBookIds.has(m.bookId),
  );
  const restoredPersonalMarks: StoredMark[] = [];
  const nextMemos: Record<string, string> = Object.fromEntries(
    Object.entries(currentState.memos).filter(([id]) => {
      if (!prevPersonalBookIds.has(id)) return true;
      if (preferPartition) return false;
      return personalBookIds.has(id) && !tombstonedRefs.has(entity("marks", { id: `memo:${id}` }));
    }),
  );
  for (const row of marksRows) {
    if (!row.book_id || !personalBookIds.has(row.book_id)) continue;
    if (tombstonedRefs.has(entity("marks", { id: row.id }))) continue;
    if (row.kind === "book_note" || row.id.startsWith("memo:")) {
      const targetBookId = row.id.startsWith("memo:") ? row.id.slice(5) : row.book_id;
      if (personalBookIds.has(targetBookId) && typeof row.note === "string") {
        nextMemos[targetBookId] = row.note;
      }
      continue;
    }
    if (row.kind === "bookmark") continue;
    let loc: {
      chapterIndex?: number;
      paragraphIndex?: number;
      startUtf16?: number;
      endUtf16?: number;
    } = {};
    if (row.locator_json) {
      try {
        loc = JSON.parse(row.locator_json);
      } catch {
        loc = {};
      }
    }
    restoredPersonalMarks.push({
      id: row.id,
      bookId: row.book_id,
      chapterIndex: Number(loc.chapterIndex ?? 0),
      paragraphIndex: Number(loc.paragraphIndex ?? 0),
      startUtf16: Number(loc.startUtf16 ?? 0),
      endUtf16: Number(loc.endUtf16 ?? 0),
      quote: row.quote ?? "",
      note: row.note ?? "",
      color: (row.color as HighlightColor) || "red",
      style: (row.style as HighlightStyle) || "fill",
      anchorState: row.anchor_state,
      createdAt: row.updated_at,
    });
  }
  let mergedPrefs: ReaderPrefs = currentState.prefs;
  const nextHidePrefs: Record<string, boolean> = Object.fromEntries(
    Object.entries(currentState.prefs.hideSharedBubblesByBook).filter(([id]) => {
      if (!prevPersonalBookIds.has(id)) return true;
      if (preferPartition) return false;
      return (
        personalBookIds.has(id) &&
        !tombstonedRefs.has(
          entity("preferences", {
            scope_key: "device",
            target_kind: "book",
            target_id: id,
            key: "hide_shared_bubbles",
          }),
        )
      );
    }),
  );
  for (const pref of prefsRows) {
    if (tombstonedRefs.has(entity("preferences", pref))) continue;
    if (
      preferPartition &&
      pref.target_kind === "global" &&
      pref.target_id === "reader" &&
      pref.key === "golden_prefs"
    ) {
      try {
        const parsedPrefs = JSON.parse(pref.value_json) as Partial<ReaderPrefs>;
        mergedPrefs = {
          ...DEFAULT_READER_PREFS,
          ...mergedPrefs,
          ...parsedPrefs,
        };
      } catch {
        // Ignore malformed global prefs
      }
    } else if (
      pref.target_kind === "book" &&
      pref.key === "hide_shared_bubbles" &&
      personalBookIds.has(pref.target_id)
    ) {
      nextHidePrefs[pref.target_id] = pref.value_json === "true";
    }
  }
  return {
    ...currentState,
    books: nextBooks,
    progress: nextProgress,
    marks: [...nonPersonalMarks, ...restoredPersonalMarks],
    memos: nextMemos,
    prefs: { ...mergedPrefs, hideSharedBubblesByBook: nextHidePrefs },
  };
}

/**
 * Format-aware personal backup restore (`P1-4`): handles `.json`, `.md`, and `.zip`, delegates to
 * `importBackup(dual.personal, ...)` on native SQLite (honoring `byos_tombstones`), reloads restored
 * rows into `mergedState`, and parses exact `[table, key]` `entity_ref` tuples for conflict UI.
 */
export async function importPersonalPartitionBackup(
  fileName: string,
  bytes: Uint8Array,
  currentState: GoldenStateSnapshot,
): Promise<BackupImportOutcome> {
  const lower = fileName.toLowerCase();
  const format: BackupFormat = lower.endsWith(".zip")
    ? "zip"
    : lower.endsWith(".md")
      ? "md"
      : "json";
  const dual = await ensureDualStore();
  if (dual) {
    const res: { inserted: number; conflicts: RestoreConflict[] } = await importBackup(
      dual.personal,
      format,
      bytes,
    );
    const mergedState = await mergePersonalPartitionIntoState(dual.personal, currentState);
    return {
      inserted: res.inserted,
      mergedState,
      conflicts: res.conflicts.map((c, idx) => {
        const localObj = (c.local ?? {}) as Record<string, unknown>;
        const incomingObj = c.incoming as Record<string, unknown>;
        const parsedRef = parsePersonalEntityRef(c.entity_ref);
        const targetBookId =
          typeof incomingObj["book_id"] === "string"
            ? incomingObj["book_id"]
            : parsedRef.entityKind === "memo"
              ? parsedRef.entityRef
              : "";
        return {
          id: `cf_${idx}_${parsedRef.entityRef}`,
          entityKind: parsedRef.entityKind,
          entityRef: parsedRef.entityRef,
          rawEntityRef: c.entity_ref,
          incomingRowJson: JSON.stringify(c.incoming),
          bookTitle: mergedState.books.find((b) => b.id === targetBookId)?.title ?? "个人书架记录",
          localText: String(localObj["note"] ?? localObj["quote"] ?? JSON.stringify(localObj)),
          localUpdatedAt: "本机版本",
          remoteText: String(
            incomingObj["note"] ?? incomingObj["quote"] ?? JSON.stringify(incomingObj),
          ),
          remoteUpdatedAt: "备份版本",
        };
      }),
    };
  }

  let jsonText = "";
  const dec = new TextDecoder();
  if (format === "json") {
    jsonText = dec.decode(bytes);
  } else if (format === "md") {
    const md = dec.decode(bytes).replaceAll("\r\n", "\n");
    const marker = "\n\n~~~powlshaw-json\n";
    const pos = md.lastIndexOf(marker);
    if (pos < 0 || !md.endsWith("\n~~~\n")) throw new Error("Markdown 备份缺少可校验的恢复区块");
    jsonText = md.slice(pos + marker.length, -5);
  } else {
    const { ZipReader, Uint8ArrayReader, TextWriter } = await import("@zip.js/zip.js");
    const reader = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false });
    try {
      for await (const entry of reader.getEntriesGenerator()) {
        if (!entry.directory && entry.filename === "library.json") {
          jsonText = await entry.getData(new TextWriter());
          break;
        }
      }
    } finally {
      await reader.close();
    }
    if (!jsonText) throw new Error("ZIP 备份缺少 library.json");
  }

  const parsed = JSON.parse(jsonText) as {
    personalBooks?: StoredBook[];
    marks?: StoredMark[];
    memos?: Record<string, string>;
    prefs?: Partial<ReaderPrefs>;
  };
  if (!Array.isArray(parsed.marks)) throw new Error("备份格式无效");

  const tombstoned = new Set(currentState.tombstonedMarkIds ?? []);
  const personalBookIds = new Set(
    [...currentState.books, ...(parsed.personalBooks ?? [])]
      .filter((b) => b.sourceKind === "local" || b.sourceKind === "personal_cloud")
      .map((b) => b.id),
  );
  const nextBooks = [...currentState.books];
  for (const incomingBook of parsed.personalBooks ?? []) {
    if (
      (incomingBook.sourceKind === "local" || incomingBook.sourceKind === "personal_cloud") &&
      !nextBooks.some((b) => b.id === incomingBook.id)
    ) {
      nextBooks.push(incomingBook);
    }
  }
  const conflicts: BackupImportConflict[] = [];
  const nextMarks = [...currentState.marks];
  let inserted = 0;
  for (const m of parsed.marks) {
    if (!personalBookIds.has(m.bookId) || tombstoned.has(m.id)) continue;
    const local = nextMarks.find((x) => x.id === m.id);
    if (!local) {
      nextMarks.push(m);
      inserted += 1;
    } else if (local.note !== m.note) {
      conflicts.push({
        id: `cf_mark_${m.id}`,
        entityKind: "mark",
        entityRef: m.id,
        bookTitle: nextBooks.find((b) => b.id === m.bookId)?.title ?? "未知书目",
        localText: local.note || local.quote,
        localUpdatedAt: new Date(local.createdAt).toLocaleString(),
        remoteText: m.note || m.quote,
        remoteUpdatedAt: new Date(m.createdAt).toLocaleString(),
      });
    }
  }
  const nextMemos = { ...currentState.memos };
  for (const [bookId, incomingMemo] of Object.entries(parsed.memos ?? {})) {
    if (!personalBookIds.has(bookId) || typeof incomingMemo !== "string") continue;
    const localMemo = nextMemos[bookId];
    if (!localMemo) {
      nextMemos[bookId] = incomingMemo;
      inserted += 1;
    } else if (localMemo !== incomingMemo) {
      conflicts.push({
        id: `cf_memo_${bookId}`,
        entityKind: "memo",
        entityRef: bookId,
        bookTitle: nextBooks.find((b) => b.id === bookId)?.title ?? "未知书目",
        localText: localMemo,
        localUpdatedAt: "本机备忘",
        remoteText: incomingMemo,
        remoteUpdatedAt: "备份备忘",
      });
    }
  }
  const nextHidePrefs = {
    ...(parsed.prefs?.hideSharedBubblesByBook ?? {}),
    ...currentState.prefs.hideSharedBubblesByBook,
  };
  return {
    inserted,
    conflicts,
    mergedState: {
      ...currentState,
      books: nextBooks,
      marks: nextMarks,
      memos: nextMemos,
      prefs: { ...currentState.prefs, hideSharedBubblesByBook: nextHidePrefs },
    },
  };
}

function createNativeBookFiles(scope: string): BookFiles {
  const part = partitionDescriptor(scope);
  return {
    async write(path, html) {
      await PowlShawSqlite.writePartitionFile({ ...part, path, text: html });
    },
    async read(path) {
      const res = await PowlShawSqlite.readPartitionFile({ ...part, path });
      return res.text;
    },
    async remove(path) {
      await PowlShawSqlite.deletePartitionFile({ ...part, path });
    },
  };
}

/**
 * Production co-reading sync & physical revocation bridge (`P0-3`): executes real `syncReadingBook`
 * against the authenticated account partition and triggers immediate `purgeBook` + reader revocation
 * when the server reports `taken_down`.
 */
export async function runCoReadingBookSync(options: {
  readonly accountScope: string;
  readonly deviceToken: string;
  readonly bookId: string;
  readonly bookSlug: string;
  readonly source: ReadingSource;
}): Promise<{ readonly status: "synced" | "purged" | "no_native_store" }> {
  const dual = await ensureDualStore();
  if (!dual) return { status: "no_native_store" };
  const accountStore = await dual.account(options.accountScope);
  const client = createMobileClient(options.deviceToken);
  const files = createNativeBookFiles(options.accountScope);
  await syncReadingBook(
    accountStore,
    client,
    files,
    { bookId: options.bookId, bookSlug: options.bookSlug },
    options.source,
  );
  const remaining = await accountStore.list("local_books", { id: options.bookId });
  if (remaining.length === 0) {
    notifyRevocation({
      scope: options.accountScope,
      kind: "purge_book",
      rootRef: options.bookId,
      reason: "taken_down",
    });
    return { status: "purged" };
  }
  return { status: "synced" };
}

/**
 * Production caller for `runCoReadingBookSync` (`P0-3` + `P1-1`): discovers enrolled co-reading books
 * from `POST /api/mobile/reading/book` when the local account partition has none yet (fresh login),
 * downloads authorized chapters via `/api/mobile/reading/book`, triggers real physical purge on
 * `taken_down` / 410, and returns hydrated account books!
 */
export async function syncAccountCoReadingBooks(
  state: GoldenStateSnapshot,
  accountScope: string,
  deviceToken: string,
  targetBookId?: string,
): Promise<{
  readonly synced: number;
  readonly purged: number;
  readonly hydratedBooks?: readonly StoredBook[];
}> {
  const client = createMobileClient(deviceToken);
  let targets: { id: string; slug: string }[] = state.books
    .filter((b) => b.sourceKind === "reading_book" && (!targetBookId || b.id === targetBookId))
    .map((b) => ({
      id: b.id,
      slug: (b.remoteRef ?? b.stableIdentity).replace(/^reading:/, ""),
    }));

  // Freshly logged-in account has no local co-reading rows yet: discover enrolled books from server!
  if (targets.length === 0) {
    const listRes = await client.post("reading/book", {});
    if (listRes.ok) {
      const payload = (await listRes.json()) as {
        books?: { id: string; slug: string }[];
      };
      const discovered = Array.isArray(payload.books) ? payload.books : [];
      targets = discovered
        .filter(
          (b) => !targetBookId || b.id === targetBookId || `reading:${b.slug}` === targetBookId,
        )
        .map((b) => ({ id: b.id, slug: b.slug }));
    }
  }

  let synced = 0;
  let purged = 0;
  for (const target of targets) {
    const bookSlug = target.slug;
    const source: ReadingSource = {
      async manifest() {
        const res = await client.post("reading/book", { bookSlug });
        if (res.status === 410) throw res;
        if (!res.ok) throw new Error(`Co-reading manifest fetch failed (${res.status})`);
        return (await res.json()) as {
          title: string;
          chapters: { ref: string; title: string; version: number }[];
        };
      },
      async chapter(ref) {
        const chapterIndex = Number.parseInt(ref, 10);
        if (!Number.isSafeInteger(chapterIndex) || chapterIndex < 1) {
          throw new Error("Invalid co-reading chapter ref");
        }
        const res = await client.post("reading/book", { bookSlug, chapterIndex });
        if (res.status === 410) throw res;
        if (!res.ok) throw new Error(`Co-reading chapter fetch failed (${res.status})`);
        return (await res.json()) as { html: string; version?: number };
      },
    };
    const outcome = await runCoReadingBookSync({
      accountScope,
      deviceToken,
      bookId: target.id,
      bookSlug,
      source,
    });
    if (outcome.status === "synced") synced += 1;
    if (outcome.status === "purged") purged += 1;
  }
  const hydratedBooks =
    synced > 0 || purged > 0
      ? await hydrateAccountBooksFromPartition(accountScope, state.books)
      : undefined;
  return { synced, purged, ...(hydratedBooks ? { hydratedBooks } : {}) };
}

function htmlToParagraphs(html: string): string[] {
  if (typeof DOMParser !== "undefined") {
    try {
      const doc = new DOMParser().parseFromString(html, "text/html");
      const nodes = Array.from(doc.body.querySelectorAll("p, blockquote, li, h1, h2, h3"));
      const paras = nodes.map((n) => n.textContent?.trim() ?? "").filter(Boolean);
      if (paras.length > 0) return paras;
      const bodyText = doc.body.textContent?.trim();
      return bodyText ? [bodyText] : [];
    } catch {
      // Fall back to plain tag stripping
    }
  }
  const stripped = html
    .replace(/<[^>]+>/g, "\n")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  return stripped;
}

/**
 * Hydrates account-scoped books and real `spine_items` metadata (`canonical_work_slug`,
 * `canonical_chapter_slug`, `round_event_slug`, `track_slug`, `content_revision`) from SQLite (`P1-8`).
 * Matches chapters strictly by stable identity (`href` / `canonical_chapter_slug` / `id`), NEVER by
 * array position, and reads cached HTML from the account partition directory when present.
 */
export async function hydrateAccountBooksFromPartition(
  accountScope: string,
  existingBooks: readonly StoredBook[],
): Promise<readonly StoredBook[]> {
  const dual = await ensureDualStore();
  if (!dual) return existingBooks;
  const accountStore = await dual.account(accountScope);
  const [booksRows, spineRows, assetRows] = await Promise.all([
    accountStore.list("local_books"),
    accountStore.list("spine_items"),
    accountStore.list("assets", { kind: "chapter_html" }),
  ]);
  const spineByBook = new Map<string, typeof spineRows>();
  for (const s of spineRows) {
    const list = spineByBook.get(s.book_id) ?? [];
    list.push(s);
    spineByBook.set(s.book_id, list);
  }
  const assetById = new Map(assetRows.map((a) => [a.id, a]));
  const files = createNativeBookFiles(accountScope);

  const buildChapters = async (
    items: typeof spineRows,
    priorChapters: readonly BookChapter[],
  ): Promise<BookChapter[]> => {
    // Key strictly by exact `href` OR composite `work:<workSlug>#ch:<chapterSlug>` (NEVER bare chapterSlug!)
    const priorByKey = new Map<string, BookChapter>();
    for (const ch of priorChapters) {
      priorByKey.set(ch.id, ch);
      if (ch.canonicalWorkSlug && ch.canonicalChapterSlug) {
        priorByKey.set(`work:${ch.canonicalWorkSlug}#ch:${ch.canonicalChapterSlug}`, ch);
      } else if (ch.canonicalWorkSlug && !ch.canonicalChapterSlug) {
        priorByKey.set(`work:${ch.canonicalWorkSlug}`, ch);
      }
    }
    const chapters: BookChapter[] = [];
    for (const [idx, s] of items.entries()) {
      const matchedPrior =
        priorByKey.get(s.href) ??
        (s.canonical_work_slug && s.canonical_chapter_slug
          ? priorByKey.get(`work:${s.canonical_work_slug}#ch:${s.canonical_chapter_slug}`)
          : undefined) ??
        (s.canonical_work_slug && !s.canonical_chapter_slug
          ? priorByKey.get(`work:${s.canonical_work_slug}`)
          : undefined);
      let paragraphs: readonly string[] = matchedPrior?.paragraphs ?? [];
      const asset = s.asset_id ? assetById.get(s.asset_id) : undefined;
      if (asset?.relative_path) {
        const rawHtml = await files.read(asset.relative_path).catch(() => null);
        if (typeof rawHtml === "string" && rawHtml.trim()) {
          paragraphs = htmlToParagraphs(rawHtml);
        }
      }
      chapters.push({
        id: s.href,
        ordinalLabel: matchedPrior?.ordinalLabel ?? `CHAPTER ${String(idx + 1).padStart(2, "0")}`,
        title: s.title ?? matchedPrior?.title ?? `第 ${idx + 1} 章`,
        ...(matchedPrior?.epigraph ? { epigraph: matchedPrior.epigraph } : {}),
        paragraphs,
        footnotes: matchedPrior?.footnotes ?? [],
        ...(s.canonical_work_slug ? { canonicalWorkSlug: s.canonical_work_slug } : {}),
        ...(s.canonical_chapter_slug ? { canonicalChapterSlug: s.canonical_chapter_slug } : {}),
        ...(s.round_event_slug ? { roundEventSlug: s.round_event_slug } : {}),
        ...(s.track_slug ? { trackSlug: s.track_slug } : {}),
        contentRevision: s.content_revision,
        ...(matchedPrior?.creditedAuthorSlugs
          ? { creditedAuthorSlugs: matchedPrior.creditedAuthorSlugs }
          : {}),
      });
    }
    return chapters;
  };

  const existingById = new Map(existingBooks.map((b) => [b.id, b]));
  const updated: StoredBook[] = [];
  for (const b of existingBooks) {
    if (isPersonalBook(b)) {
      updated.push(b);
      continue;
    }
    const row = booksRows.find((r) => r.id === b.id);
    // Strict P0-B: `dual.account(accountScope)` is authoritative for account books!
    // If a book was purged from `local_books`, DROP it so it can NEVER reappear on next save.
    if (!row) continue;
    const items = (spineByBook.get(b.id) ?? []).slice().sort((a, x) => a.ordinal - x.ordinal);
    const first = items[0];
    const chapters = items.length > 0 ? await buildChapters(items, b.chapters) : [...b.chapters];
    updated.push({
      ...b,
      ...(row.remote_ref ? { remoteRef: row.remote_ref } : {}),
      ...(first?.canonical_work_slug ? { canonicalWorkSlug: first.canonical_work_slug } : {}),
      ...(first?.round_event_slug ? { roundEventSlug: first.round_event_slug } : {}),
      ...(first?.track_slug ? { trackSlug: first.track_slug } : {}),
      contentRevision: row.content_revision,
      chapters,
    });
  }
  for (const row of booksRows) {
    if (
      existingById.has(row.id) ||
      row.source_kind === "local" ||
      row.source_kind === "personal_cloud"
    )
      continue;
    const items = (spineByBook.get(row.id) ?? []).slice().sort((a, x) => a.ordinal - x.ordinal);
    const first = items[0];
    const chapters = await buildChapters(items, []);
    updated.push({
      id: row.id,
      stableIdentity: row.stable_identity,
      ...(row.remote_ref ? { remoteRef: row.remote_ref } : {}),
      ...(first?.canonical_work_slug ? { canonicalWorkSlug: first.canonical_work_slug } : {}),
      ...(first?.round_event_slug ? { roundEventSlug: first.round_event_slug } : {}),
      ...(first?.track_slug ? { trackSlug: first.track_slug } : {}),
      contentRevision: row.content_revision,
      title: row.title,
      author: row.author ?? "破晓站内",
      sourceKind: row.source_kind,
      format:
        row.source_kind === "reading_book"
          ? "共读"
          : row.source_kind === "site_anthology"
            ? "合订卷"
            : "EPUB",
      progressPct: 0,
      progressLabel: "未读",
      chapterTitle: first?.title ?? row.title,
      lastOpenedAt: row.last_opened_at ?? row.created_at,
      chapters,
    });
  }
  return updated;
}

const BYOS_VAULT_ID = "powlshaw-personal";

/**
 * Local-only per-device BYOS writer identity stored in `golden_kv` (NOT in `preferences`, which is
 * exported/synced across devices!), preventing backup restores from cloning a device ID (`P1-2`).
 */
async function getOrCreateByosDeviceId(): Promise<string> {
  const db = await ensureNativeDb();
  if (db) {
    const res = await PowlShawSqlite.query({
      handle: db.handle,
      sql: "SELECT value_json FROM golden_kv WHERE key = ?",
      params: ["byos_device_id"],
    });
    const raw = res.rows[0]?.["value_json"];
    if (typeof raw === "string") {
      try {
        const parsed = JSON.parse(raw);
        if (typeof parsed === "string" && /^[a-zA-Z0-9_-]{1,160}$/.test(parsed)) return parsed;
      } catch {
        // Regenerate below
      }
    }
    const generated = `dev_${crypto.randomUUID().replaceAll("-", "")}`;
    await PowlShawSqlite.execute({
      handle: db.handle,
      sql: "INSERT OR REPLACE INTO golden_kv(key, value_json, revision, updated_at) VALUES(?, ?, 1, ?)",
      params: ["byos_device_id", JSON.stringify(generated), Date.now()],
    });
    return generated;
  }
  return `dev_${crypto.randomUUID().replaceAll("-", "")}`;
}

/**
 * Records a personal mark deletion directly through `ByosEngine.remove` on native SQLite so
 * `byos_tombstones` AND `sync_outbox` delete operations are durably queued for both offline restore
 * and cloud `.ndjson` propagation (`P1-2`).
 */
export async function recordPersonalMarkDeletion(markId: string): Promise<void> {
  const dual = await ensureDualStore();
  if (!dual) return;
  const deviceId = await getOrCreateByosDeviceId();
  const offlineTransport = {
    list: async () => [],
    read: async () => null,
    write: async () => {},
    begin: async () => {
      throw new Error("Offline deletion queue");
    },
  };
  const engine = new ByosEngine(dual.personal, offlineTransport, BYOS_VAULT_ID, deviceId);
  await engine.remove("marks", { id: markId });
}

/**
 * Real BYOS personal-partition sync runner (`P1-3` + `P1-1` + `P1-2`):
 * - Uses standard `fetch` for third-party Google Drive / OneDrive OAuth & REST endpoints
 * - Uses a unique local-only per-device ID stored outside synced/backed-up tables
 * - Propagates both new AND legacy/unpropagated tombstones via `engine.remove`
 * - Never swallows real staging errors
 */
export async function runByosCloudSync(
  provider: Provider,
  refreshToken: string,
  currentState: GoldenStateSnapshot,
): Promise<{
  readonly pendingOpsCount: number;
  readonly conflicts: readonly BackupImportConflict[];
  readonly lastSyncAt: string;
  readonly mergedState: GoldenStateSnapshot;
  readonly rotatedRefreshToken?: string;
}> {
  const dual = await ensureDualStore();
  if (!dual) throw new Error("个人云盘同步需要在原生 SQLite 环境下执行");
  const adapter = oauth(provider);
  if (!adapter.ok) throw new Error(`尚未配置 ${adapter.envKey}`);
  const tokens = await adapter.refresh(refreshToken);
  await mirrorPersonalPartition(dual.personal, currentState);
  const accessToken = async () => tokens.access_token;
  const cloud =
    provider === "gdrive"
      ? new GoogleDriveClient(accessToken, dual.personal, BYOS_VAULT_ID)
      : new OneDriveClient(accessToken);
  const deviceId = await getOrCreateByosDeviceId();
  const engine = new ByosEngine(dual.personal, cloud, BYOS_VAULT_ID, deviceId);
  await engine.pull();

  // Propagate both new personal mark deletions AND any legacy tombstones whose operation_id was
  // never recorded in `applied_operations` (so remote clouds never retain deleted marks!).
  const [tombstoneRows, appliedOpRows] = await Promise.all([
    dual.personal.list("byos_tombstones", { vault_id: BYOS_VAULT_ID }),
    dual.personal.list("applied_operations", { channel: "byos" }),
  ]);
  const appliedOpIds = new Set(appliedOpRows.map((op) => op.operation_id));
  const propagatedRefs = new Set<string>();
  const existingTombstones = new Set<string>();
  for (const t of tombstoneRows) {
    existingTombstones.add(t.entity_ref);
    if (appliedOpIds.has(t.operation_id)) {
      propagatedRefs.add(t.entity_ref);
    }
  }
  for (const t of tombstoneRows) {
    if (propagatedRefs.has(t.entity_ref)) continue;
    let parsed: [PersonalTable, Key] | null = null;
    try {
      const raw = JSON.parse(t.entity_ref) as unknown;
      if (
        Array.isArray(raw) &&
        raw.length === 2 &&
        PERSONAL_BYOS_TABLES.includes(raw[0] as PersonalTable) &&
        raw[1] &&
        typeof raw[1] === "object"
      ) {
        parsed = [raw[0] as PersonalTable, raw[1] as Key];
      }
    } catch {
      parsed = null;
    }
    if (parsed) {
      // Never swallow real `engine.remove` staging failures (`P1-B`)!
      await engine.remove(parsed[0], parsed[1]);
      propagatedRefs.add(t.entity_ref);
    }
  }
  for (const markId of currentState.tombstonedMarkIds ?? []) {
    const ref = entity("marks", { id: markId });
    if (!propagatedRefs.has(ref)) {
      await engine.remove("marks", { id: markId });
      existingTombstones.add(ref);
      propagatedRefs.add(ref);
    }
  }

  // Stage local personal rows modified since the last BYOS publish into immutable .ndjson outbox
  const [writerRow] = await dual.personal.list("byos_devices", {
    vault_id: BYOS_VAULT_ID,
    device_id: deviceId,
  });
  const lastSeenAt = writerRow?.last_seen_at ?? 0;
  const [booksRows, progressRows, marksRows, prefsRows] = await Promise.all([
    dual.personal.list("local_books"),
    dual.personal.list("reading_progress"),
    dual.personal.list("marks"),
    dual.personal.list("preferences"),
  ]);
  const liveBookIds = new Set(
    booksRows
      .filter((row) => !existingTombstones.has(entity("local_books", row)))
      .map((row) => row.id),
  );
  for (const row of booksRows) {
    if (!liveBookIds.has(row.id)) continue;
    if ((row.last_opened_at ?? row.created_at) > lastSeenAt) {
      await engine.save("local_books", row);
    }
  }
  for (const row of progressRows) {
    if (
      !liveBookIds.has(row.book_id) ||
      existingTombstones.has(entity("reading_progress", row)) ||
      existingTombstones.has(entity("local_books", { id: row.book_id }))
    )
      continue;
    if (row.updated_at > lastSeenAt) {
      await engine.save("reading_progress", row);
    }
  }
  for (const row of marksRows) {
    const targetBookId = row.book_id ?? (row.id.startsWith("memo:") ? row.id.slice(5) : null);
    if (
      !row.book_id ||
      !liveBookIds.has(row.book_id) ||
      existingTombstones.has(entity("marks", row)) ||
      (targetBookId && existingTombstones.has(entity("local_books", { id: targetBookId })))
    )
      continue;
    if (row.updated_at > lastSeenAt) {
      await engine.save("marks", row);
    }
  }
  for (const row of prefsRows) {
    if (row.target_kind === "global" && row.target_id === "byos" && row.key === "device_id") {
      continue;
    }
    if (
      existingTombstones.has(entity("preferences", row)) ||
      (row.target_kind === "book" &&
        (!liveBookIds.has(row.target_id) ||
          existingTombstones.has(entity("local_books", { id: row.target_id }))))
    )
      continue;
    if (lastSeenAt === 0 || row.key === "hide_shared_bubbles") {
      await engine.save("preferences", row);
    }
  }
  await engine.push();

  const [pending, openConflicts, mergedState] = await Promise.all([
    dual.personal.list("sync_outbox", { channel: "byos", state: "pending" }),
    dual.personal.list("sync_conflicts", { state: "open" }),
    mergePersonalPartitionIntoState(dual.personal, currentState, true),
  ]);
  const conflicts: BackupImportConflict[] = openConflicts.map((c) => {
    const parsedRef = parsePersonalEntityRef(c.entity_ref);
    const localObj = JSON.parse(c.local_version_json) as Record<string, unknown>;
    const remoteObj = JSON.parse(c.remote_version_json) as Record<string, unknown>;
    const bookId = typeof localObj["book_id"] === "string" ? localObj["book_id"] : "";
    return {
      id: c.id,
      entityKind: parsedRef.entityKind,
      entityRef: parsedRef.entityRef,
      rawEntityRef: c.entity_ref,
      incomingRowJson: c.remote_version_json,
      bookTitle: mergedState.books.find((b) => b.id === bookId)?.title ?? "个人书架记录",
      localText: String(localObj["note"] ?? localObj["quote"] ?? ""),
      localUpdatedAt: "本机版本",
      remoteText: String(remoteObj["note"] ?? remoteObj["quote"] ?? ""),
      remoteUpdatedAt: "云端版本",
    };
  });
  return {
    pendingOpsCount: pending.length,
    conflicts,
    lastSyncAt: new Date().toLocaleTimeString(),
    mergedState,
    ...(tokens.refresh_token ? { rotatedRefreshToken: tokens.refresh_token } : {}),
  };
}

/**
 * Persists a user's conflict merge decision into native `personal/` SQLite (`P1-4`),
 * including applying incoming non-mark rows (`reading_progress`, `preferences`, `local_books`, etc.)
 * and returning reloaded `mergedState` when non-mark records change.
 */
export async function resolveNativePersonalConflict(options: {
  readonly conflictId: string;
  readonly entityKind: "mark" | "memo" | "other";
  readonly entityRef: string;
  readonly rawEntityRef?: string;
  readonly incomingRowJson?: string;
  readonly remoteText: string;
  readonly resolution: "keep_both" | "keep_local" | "keep_cloud";
  readonly currentState?: GoldenStateSnapshot;
}): Promise<{ readonly mergedState?: GoldenStateSnapshot }> {
  const dual = await ensureDualStore();
  if (!dual) {
    if (hasNativeSqlite()) throw new Error("本地个人数据库未就绪，冲突合并未能保存");
    return {};
  }
  if (options.conflictId.startsWith(`byos:${BYOS_VAULT_ID}:`)) {
    const deviceId = await getOrCreateByosDeviceId();
    const offlineTransport = {
      list: async () => [],
      read: async () => null,
      write: async () => {},
      begin: async () => {
        throw new Error("Offline resolution");
      },
    };
    const engine = new ByosEngine(dual.personal, offlineTransport, BYOS_VAULT_ID, deviceId);
    try {
      await engine.resolve(options.conflictId, options.resolution);
      if (
        options.entityKind === "other" &&
        options.resolution === "keep_cloud" &&
        options.currentState
      ) {
        return {
          mergedState: await mergePersonalPartitionIntoState(
            dual.personal,
            options.currentState,
            true,
          ),
        };
      }
      return {};
    } catch {
      // Fall through to direct SQLite reconciliation if local row was edited since conflict capture
    }
  }
  if (options.entityKind === "other") {
    await context(dual.personal).run((ctx) =>
      ctx.db.transaction(async () => {
        if (options.conflictId.startsWith(`byos:${BYOS_VAULT_ID}:`)) {
          await ctx.db.exec(
            "UPDATE sync_conflicts SET state=? WHERE id=?",
            options.resolution,
            options.conflictId,
          );
        }
        if (
          options.resolution === "keep_cloud" &&
          options.rawEntityRef &&
          options.incomingRowJson
        ) {
          const parsedRef = JSON.parse(options.rawEntityRef) as [PersonalTable, Key];
          const incomingRow = JSON.parse(options.incomingRowJson) as Record<string, unknown>;
          if (
            Array.isArray(parsedRef) &&
            parsedRef.length === 2 &&
            PERSONAL_BYOS_TABLES.includes(parsedRef[0]) &&
            incomingRow &&
            typeof incomingRow === "object"
          ) {
            const table = parsedRef[0];
            await ctx.put(table, incomingRow as Input<typeof table>);
          }
        }
      }),
    );
    if (options.resolution === "keep_cloud" && options.currentState) {
      return {
        mergedState: await mergePersonalPartitionIntoState(
          dual.personal,
          options.currentState,
          true,
        ),
      };
    }
    return {};
  }
  const markId = options.entityKind === "memo" ? `memo:${options.entityRef}` : options.entityRef;
  await context(dual.personal).run((ctx) =>
    ctx.db.transaction(async () => {
      if (options.conflictId.startsWith(`byos:${BYOS_VAULT_ID}:`)) {
        await ctx.db.exec(
          "UPDATE sync_conflicts SET state=? WHERE id=?",
          options.resolution,
          options.conflictId,
        );
      }
      const [existing] = await ctx.db.query<{
        id: string;
        book_id: string | null;
        kind: "highlight" | "note" | "bookmark" | "book_note" | "draft_quote";
        quote: string | null;
        note: string | null;
        color: string | null;
        style: string | null;
        locator_json: string | null;
        revision: number;
      }>("SELECT * FROM marks WHERE id=?", markId);
      if (!existing) return;
      if (options.resolution === "keep_cloud") {
        await ctx.db.exec(
          "UPDATE marks SET note=?,revision=revision+1,updated_at=? WHERE id=?",
          options.remoteText,
          Date.now(),
          markId,
        );
      } else if (options.resolution === "keep_both") {
        if (options.entityKind === "memo") {
          const merged = `${existing.note ?? ""}\n\n---\n${options.remoteText}`;
          await ctx.db.exec(
            "UPDATE marks SET note=?,revision=revision+1,updated_at=? WHERE id=?",
            merged,
            Date.now(),
            markId,
          );
        } else {
          await ctx.put(
            "marks",
            {
              id: `${existing.id}_cloud_${Date.now().toString(36)}`,
              book_id: existing.book_id,
              canonical_work_slug: null,
              canonical_chapter_slug: null,
              kind: existing.kind,
              quote: existing.quote,
              note: options.remoteText,
              color: existing.color,
              style: existing.style,
              locator_json: existing.locator_json,
              updated_at: Date.now(),
            },
            true,
          );
        }
      }
    }),
  );
  return {};
}

/**
 * Unconditionally mirrors personal books, marks, memos, and personal preferences into
 * `dual.personal` (even when `accountScope === null`, fixing `Reg-1`) with ZERO co-reading leakage.
 */
async function mirrorPersonalPartition(
  personalStore: StoragePartition,
  state: GoldenStateSnapshot,
): Promise<void> {
  const personalBooks = state.books.filter(isPersonalBook);
  await context(personalStore).run((ctx) =>
    ctx.db.transaction(async () => {
      // Remove any legacy per-device BYOS writer ID from synced/exported `preferences` and `sync_outbox` (`P1-B`)
      const legacyDeviceRef = entity("preferences", {
        scope_key: "device",
        target_kind: "global",
        target_id: "byos",
        key: "device_id",
      });
      await ctx.db.exec(
        "DELETE FROM preferences WHERE target_kind='global' AND target_id='byos' AND key='device_id'",
      );
      await ctx.db.exec(
        "DELETE FROM sync_outbox WHERE channel='byos' AND entity_ref=?",
        legacyDeviceRef,
      );
      const tombstoneRows = await ctx.db.query<{ entity_ref: string }>(
        "SELECT entity_ref FROM byos_tombstones",
      );
      const tombstonedRefs = new Set(tombstoneRows.map((t) => t.entity_ref));
      const mirroredPersonalBookIds = new Set<string>();
      for (const b of personalBooks) {
        if (tombstonedRefs.has(entity("local_books", { id: b.id }))) continue;
        mirroredPersonalBookIds.add(b.id);
        await ctx.put("local_books", {
          id: b.id,
          source_kind: b.sourceKind,
          remote_ref: null,
          stable_identity: b.stableIdentity,
          title: b.title,
          author: b.author,
          format: b.format,
          txt_encoding: b.txtEncoding ?? null,
          content_revision: b.contentRevision ?? 1,
          created_at: b.lastOpenedAt,
          last_opened_at: b.lastOpenedAt,
        });
        const prog = state.progress[b.id];
        if (prog && !tombstonedRefs.has(entity("reading_progress", { book_id: b.id }))) {
          await ctx.put("reading_progress", {
            book_id: b.id,
            current_locator: JSON.stringify(prog),
            updated_at: prog.updatedAt,
          });
        }
      }
      for (const m of state.marks) {
        if (
          !mirroredPersonalBookIds.has(m.bookId) ||
          tombstonedRefs.has(entity("marks", { id: m.id }))
        )
          continue;
        await ctx.put("marks", {
          id: m.id,
          book_id: m.bookId,
          canonical_work_slug: null,
          canonical_chapter_slug: null,
          kind: m.note ? "note" : "highlight",
          anchor_state: m.anchorState ?? "anchored",
          quote: m.quote,
          note: m.note,
          color: m.color,
          style: m.style,
          locator_json: JSON.stringify({
            chapterIndex: m.chapterIndex,
            paragraphIndex: m.paragraphIndex,
            startUtf16: m.startUtf16,
            endUtf16: m.endUtf16,
          }),
          updated_at: m.createdAt,
        });
      }
      for (const markId of state.tombstonedMarkIds ?? []) {
        await ctx.db.exec("DELETE FROM marks WHERE id=?", markId);
      }
      for (const [bookId, memo] of Object.entries(state.memos)) {
        if (
          !mirroredPersonalBookIds.has(bookId) ||
          tombstonedRefs.has(entity("marks", { id: `memo:${bookId}` }))
        )
          continue;
        await ctx.put("marks", {
          id: `memo:${bookId}`,
          book_id: bookId,
          canonical_work_slug: null,
          canonical_chapter_slug: null,
          kind: "book_note",
          note: memo,
          updated_at: Date.now(),
        });
      }
      const personalHidePrefs = Object.fromEntries(
        Object.entries(state.prefs.hideSharedBubblesByBook).filter(
          ([bookId]) =>
            mirroredPersonalBookIds.has(bookId) &&
            !tombstonedRefs.has(
              entity("preferences", {
                scope_key: "device",
                target_kind: "book",
                target_id: bookId,
                key: "hide_shared_bubbles",
              }),
            ),
        ),
      );
      await ctx.put("preferences", {
        target_kind: "global",
        target_id: "reader",
        key: "golden_prefs",
        value_json: JSON.stringify({
          ...state.prefs,
          hideSharedBubblesByBook: personalHidePrefs,
        }),
      });
      for (const [bookId, hidden] of Object.entries(personalHidePrefs)) {
        await ctx.put("preferences", {
          target_kind: "book",
          target_id: bookId,
          key: "hide_shared_bubbles",
          value_json: JSON.stringify(hidden),
        });
      }
    }),
  );
}

function filterReadingDays(
  readingDays: Readonly<Record<string, ReadingDayRecord>>,
  allowedBookIds: ReadonlySet<string>,
): Record<string, ReadingDayRecord> {
  const out: Record<string, ReadingDayRecord> = {};
  for (const [dateKey, rec] of Object.entries(readingDays)) {
    const books = rec.books.filter((b) => allowedBookIds.has(b.bookId));
    if (books.length === 0) continue;
    const seconds = books.reduce((sum, b) => sum + b.seconds, 0);
    out[dateKey] = { dateKey, seconds, books };
  }
  return out;
}

function mergeReadingDays(
  a: Readonly<Record<string, ReadingDayRecord>>,
  b: Readonly<Record<string, ReadingDayRecord>>,
): Record<string, ReadingDayRecord> {
  const out: Record<string, ReadingDayRecord> = {};
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const dateKey of keys) {
    const combined = new Map<string, { bookId: string; title: string; seconds: number }>();
    for (const src of [a[dateKey], b[dateKey]]) {
      if (!src) continue;
      for (const entry of src.books) {
        const cur = combined.get(entry.bookId);
        if (cur) {
          combined.set(entry.bookId, {
            bookId: entry.bookId,
            title: entry.title,
            seconds: cur.seconds + entry.seconds,
          });
        } else {
          combined.set(entry.bookId, { ...entry });
        }
      }
    }
    const books = [...combined.values()];
    if (books.length > 0) {
      out[dateKey] = {
        dateKey,
        seconds: books.reduce((sum, entry) => sum + entry.seconds, 0),
        books,
      };
    }
  }
  return out;
}

async function mirrorAccountPartition(
  accountStore: StoragePartition,
  state: GoldenStateSnapshot,
): Promise<void> {
  const personalBookIds = new Set(state.books.filter(isPersonalBook).map((b) => b.id));
  const accountBooks = state.books.filter((b) => !isPersonalBook(b));
  const accountBookIds = new Set(accountBooks.map((b) => b.id));
  const accountReadingDays = filterReadingDays(state.readingDays, accountBookIds);
  await context(accountStore).run((ctx) =>
    ctx.db.transaction(async () => {
      for (const b of accountBooks) {
        await ctx.put("local_books", {
          id: b.id,
          source_kind: b.sourceKind,
          remote_ref: b.remoteRef ?? b.stableIdentity,
          stable_identity: b.stableIdentity,
          title: b.title,
          author: b.author,
          format: b.format,
          content_revision: b.contentRevision ?? 1,
          created_at: b.lastOpenedAt,
          last_opened_at: b.lastOpenedAt,
        });
        const prog = state.progress[b.id];
        if (prog) {
          await ctx.put("reading_progress", {
            book_id: b.id,
            current_locator: JSON.stringify(prog),
            updated_at: prog.updatedAt,
          });
        }
      }
      for (const m of state.marks) {
        if (personalBookIds.has(m.bookId)) continue;
        const isLiveBook = accountBookIds.has(m.bookId);
        // Preserve detached user-authored notes of revoked/purged books with NULL book_id & quote (`P0-A`).
        if (!isLiveBook && !m.note.trim()) continue;
        await ctx.put("marks", {
          id: m.id,
          book_id: isLiveBook ? m.bookId : null,
          kind: m.note ? "note" : "highlight",
          anchor_state: isLiveBook ? (m.anchorState ?? "anchored") : "detached",
          quote: isLiveBook ? m.quote : null,
          note: m.note,
          color: m.color,
          style: m.style,
          locator_json: isLiveBook
            ? JSON.stringify({
                chapterIndex: m.chapterIndex,
                paragraphIndex: m.paragraphIndex,
                startUtf16: m.startUtf16,
                endUtf16: m.endUtf16,
              })
            : null,
          updated_at: m.createdAt,
        });
      }
      for (const [bookId, memo] of Object.entries(state.memos)) {
        if (personalBookIds.has(bookId)) continue;
        const isLiveBook = accountBookIds.has(bookId);
        if (!isLiveBook && !memo.trim()) continue;
        await ctx.put("marks", {
          id: `memo:${bookId}`,
          book_id: isLiveBook ? bookId : null,
          kind: "book_note",
          anchor_state: isLiveBook ? "anchored" : "detached",
          note: memo,
          updated_at: Date.now(),
        });
      }
      for (const [bookId, hidden] of Object.entries(state.prefs.hideSharedBubblesByBook)) {
        if (!accountBookIds.has(bookId)) continue;
        await ctx.put("preferences", {
          target_kind: "book",
          target_id: bookId,
          key: "hide_shared_bubbles",
          value_json: JSON.stringify(hidden),
        });
      }
      await ctx.put("preferences", {
        target_kind: "global",
        target_id: "account",
        key: "account_meta",
        value_json: JSON.stringify({
          revokedBookIds: state.revokedBookIds ?? [],
          ownedAuthorSlugs: state.ownedAuthorSlugs ?? [],
          readingDays: accountReadingDays,
        }),
      });
    }),
  );
}

export interface AccountPartitionState {
  readonly books: readonly StoredBook[];
  readonly progress: Readonly<Record<string, BookProgress>>;
  readonly marks: readonly StoredMark[];
  readonly memos: Readonly<Record<string, string>>;
  readonly readingDays: Readonly<Record<string, ReadingDayRecord>>;
  readonly hideSharedBubblesByBook: Readonly<Record<string, boolean>>;
  readonly revokedBookIds: readonly string[];
  readonly ownedAuthorSlugs: readonly string[];
}

const ACCOUNT_BROWSER_STATE_PREFIX = "powlshaw_v2_account_state_v1:";

/**
 * Loads strictly account-scoped state (`reading_book`, `site_work`, `site_anthology`, account marks,
 * memos, progress, `revokedBookIds`, `ownedAuthorSlugs`, per-book D93 prefs) exclusively from
 * `accounts/<scope>/account.sqlite` (or account-scoped browser fallback), guaranteeing zero
 * cross-account leakage (`P0-2`).
 */
export async function loadAccountPartitionState(
  accountScope: string,
): Promise<AccountPartitionState> {
  const dual = await ensureDualStore();
  if (dual) {
    const accountStore = await dual.account(accountScope);
    const [hydratedBooks, progressRows, marksRows, prefsRows] = await Promise.all([
      hydrateAccountBooksFromPartition(accountScope, []),
      accountStore.list("reading_progress"),
      accountStore.list("marks"),
      accountStore.list("preferences"),
    ]);
    const accountBookIds = new Set(hydratedBooks.map((b) => b.id));
    const progress: Record<string, BookProgress> = {};
    for (const row of progressRows) {
      if (!row.current_locator) continue;
      try {
        const parsed = JSON.parse(row.current_locator) as Partial<BookProgress>;
        progress[row.book_id] = {
          bookId: row.book_id,
          chapterIndex: Number(parsed.chapterIndex ?? 0),
          ...(parsed.locator ? { locator: parsed.locator } : {}),
          progressPct: Number(parsed.progressPct ?? 0),
          bookmarkedChapters: Array.isArray(parsed.bookmarkedChapters)
            ? parsed.bookmarkedChapters
            : [],
          updatedAt: row.updated_at,
        };
      } catch {
        // Ignore legacy locator
      }
    }
    const marks: StoredMark[] = [];
    const memos: Record<string, string> = {};
    for (const row of marksRows) {
      if (row.kind === "book_note" || row.id.startsWith("memo:")) {
        const bookId = row.id.startsWith("memo:") ? row.id.slice(5) : (row.book_id ?? "");
        if (bookId && typeof row.note === "string") memos[bookId] = row.note;
        continue;
      }
      if (row.kind === "bookmark") continue;
      let loc: {
        chapterIndex?: number;
        paragraphIndex?: number;
        startUtf16?: number;
        endUtf16?: number;
      } = {};
      if (row.locator_json) {
        try {
          loc = JSON.parse(row.locator_json);
        } catch {
          loc = {};
        }
      }
      marks.push({
        id: row.id,
        bookId: row.book_id ?? "",
        chapterIndex: Number(loc.chapterIndex ?? 0),
        paragraphIndex: Number(loc.paragraphIndex ?? 0),
        startUtf16: Number(loc.startUtf16 ?? 0),
        endUtf16: Number(loc.endUtf16 ?? 0),
        quote: row.quote ?? "",
        note: row.note ?? "",
        color: (row.color as HighlightColor) || "red",
        style: (row.style as HighlightStyle) || "fill",
        anchorState: row.anchor_state,
        createdAt: row.updated_at,
      });
    }
    const hideSharedBubblesByBook: Record<string, boolean> = {};
    let revokedBookIds: string[] = [];
    let ownedAuthorSlugs: string[] = [];
    let readingDays: Record<string, ReadingDayRecord> = {};
    for (const pref of prefsRows) {
      if (
        pref.target_kind === "book" &&
        pref.key === "hide_shared_bubbles" &&
        accountBookIds.has(pref.target_id)
      ) {
        hideSharedBubblesByBook[pref.target_id] = pref.value_json === "true";
      } else if (
        pref.target_kind === "global" &&
        pref.target_id === "account" &&
        pref.key === "account_meta"
      ) {
        try {
          const meta = JSON.parse(pref.value_json) as {
            revokedBookIds?: unknown;
            ownedAuthorSlugs?: unknown;
            readingDays?: Record<string, ReadingDayRecord>;
          };
          if (Array.isArray(meta.revokedBookIds)) {
            revokedBookIds = meta.revokedBookIds.filter((x): x is string => typeof x === "string");
          }
          if (Array.isArray(meta.ownedAuthorSlugs)) {
            ownedAuthorSlugs = meta.ownedAuthorSlugs.filter(
              (x): x is string => typeof x === "string",
            );
          }
          if (meta.readingDays && typeof meta.readingDays === "object") {
            readingDays = filterReadingDays(meta.readingDays, accountBookIds);
          }
        } catch {
          // Ignore malformed meta
        }
      }
    }
    return {
      books: hydratedBooks,
      progress,
      marks,
      memos,
      readingDays,
      hideSharedBubblesByBook,
      revokedBookIds,
      ownedAuthorSlugs,
    };
  }
  try {
    const raw = window.localStorage.getItem(`${ACCOUNT_BROWSER_STATE_PREFIX}${accountScope}`);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AccountPartitionState>;
      const books = Array.isArray(parsed.books) ? parsed.books : [];
      const bookIds = new Set(books.map((b) => b.id));
      return {
        books,
        progress: parsed.progress ?? {},
        marks: Array.isArray(parsed.marks) ? parsed.marks : [],
        memos: parsed.memos ?? {},
        readingDays: parsed.readingDays ? filterReadingDays(parsed.readingDays, bookIds) : {},
        hideSharedBubblesByBook: parsed.hideSharedBubblesByBook ?? {},
        revokedBookIds: Array.isArray(parsed.revokedBookIds) ? parsed.revokedBookIds : [],
        ownedAuthorSlugs: Array.isArray(parsed.ownedAuthorSlugs) ? parsed.ownedAuthorSlugs : [],
      };
    }
  } catch {
    // Ignore browser parse failure
  }
  return {
    books: [],
    progress: {},
    marks: [],
    memos: {},
    readingDays: {},
    hideSharedBubblesByBook: {},
    revokedBookIds: [],
    ownedAuthorSlugs: [],
  };
}

/**
 * Merges ONLY the personal partition slice from an async BYOS / backup / conflict result onto the
 * LIVE snapshot (`prev`), guaranteeing that overlapping personal operations can NEVER resurrect a
 * purged account book or clobber an account switch (`P0-A`).
 */
export function applyPersonalSliceToSnapshot(
  prev: GoldenStateSnapshot,
  personalMerged: GoldenStateSnapshot,
): GoldenStateSnapshot {
  const prevPersonalIds = new Set(prev.books.filter(isPersonalBook).map((b) => b.id));
  const nextPersonalBooks = personalMerged.books.filter(isPersonalBook);
  const nextPersonalIds = new Set(nextPersonalBooks.map((b) => b.id));
  const isPersonalId = (id: string): boolean => prevPersonalIds.has(id) || nextPersonalIds.has(id);
  const liveAccountBooks = prev.books.filter((b) => !isPersonalBook(b));
  const liveAccountIds = new Set(liveAccountBooks.map((b) => b.id));

  const nextPersonalProgress = Object.fromEntries(
    Object.entries(personalMerged.progress).filter(([id]) => nextPersonalIds.has(id)),
  );
  const liveAccountProgress = Object.fromEntries(
    Object.entries(prev.progress).filter(([id]) => liveAccountIds.has(id)),
  );

  // Retain both live account book marks/memos AND detached user notes/memos whose co-reading book
  // was revoked/purged (`bookId` no longer in `prev.books`, or `""` after SQLite `ON DELETE SET NULL`),
  // while replacing all personal marks/memos strictly from `personalMerged` (`P0-A`).
  const nextPersonalMarks = personalMerged.marks.filter((m) => nextPersonalIds.has(m.bookId));
  const liveAccountMarks = prev.marks.filter((m) => !isPersonalId(m.bookId));

  const nextPersonalMemos = Object.fromEntries(
    Object.entries(personalMerged.memos).filter(([id]) => nextPersonalIds.has(id)),
  );
  const liveAccountMemos = Object.fromEntries(
    Object.entries(prev.memos).filter(([id]) => !isPersonalId(id)),
  );

  const nextPersonalHidePrefs = Object.fromEntries(
    Object.entries(personalMerged.prefs.hideSharedBubblesByBook).filter(([id]) =>
      nextPersonalIds.has(id),
    ),
  );
  const liveAccountHidePrefs = Object.fromEntries(
    Object.entries(prev.prefs.hideSharedBubblesByBook).filter(([id]) => !isPersonalId(id)),
  );

  return {
    ...prev,
    books: [...nextPersonalBooks, ...liveAccountBooks],
    progress: { ...nextPersonalProgress, ...liveAccountProgress },
    marks: [...nextPersonalMarks, ...liveAccountMarks],
    memos: { ...nextPersonalMemos, ...liveAccountMemos },
    prefs: {
      ...personalMerged.prefs,
      hideSharedBubblesByBook: { ...nextPersonalHidePrefs, ...liveAccountHidePrefs },
    },
  };
}

/**
 * Strips all previous account-scoped books, marks, memos, progress, `readingDays`, and metadata
 * from a snapshot before binding a new authenticated `accountScope` (`P0-1` + `P0-2`).
 */
export function stripAccountDataFromSnapshot(
  prev: GoldenStateSnapshot,
  nextAccountScope: string | null,
  nextAccountState?: AccountPartitionState,
): GoldenStateSnapshot {
  const personalBooks = prev.books.filter(isPersonalBook);
  const personalBookIds = new Set(personalBooks.map((b) => b.id));
  const personalProgress = Object.fromEntries(
    Object.entries(prev.progress).filter(([id]) => personalBookIds.has(id)),
  );
  const personalMarks = prev.marks.filter((m) => personalBookIds.has(m.bookId));
  const personalMemos = Object.fromEntries(
    Object.entries(prev.memos).filter(([id]) => personalBookIds.has(id)),
  );
  const personalReadingDays = filterReadingDays(prev.readingDays, personalBookIds);
  const personalHidePrefs = Object.fromEntries(
    Object.entries(prev.prefs.hideSharedBubblesByBook).filter(([id]) => personalBookIds.has(id)),
  );
  const acct = nextAccountState;
  return {
    ...prev,
    accountScope: nextAccountScope,
    revokedBookIds: acct ? acct.revokedBookIds : [],
    ownedAuthorSlugs: acct ? acct.ownedAuthorSlugs : [],
    books: acct ? [...personalBooks, ...acct.books] : personalBooks,
    progress: acct ? { ...personalProgress, ...acct.progress } : personalProgress,
    marks: acct ? [...personalMarks, ...acct.marks] : personalMarks,
    memos: acct ? { ...personalMemos, ...acct.memos } : personalMemos,
    readingDays: acct
      ? mergeReadingDays(personalReadingDays, acct.readingDays)
      : personalReadingDays,
    prefs: {
      ...prev.prefs,
      hideSharedBubblesByBook: acct
        ? { ...personalHidePrefs, ...acct.hideSharedBubblesByBook }
        : personalHidePrefs,
    },
  };
}

export async function triggerImmediateBookPurge(
  accountScope: string | null,
  bookId: string,
): Promise<void> {
  const scope = accountScope ?? "unauthenticated";
  notifyRevocation({ scope, kind: "purge_book", rootRef: bookId, reason: "taken_down" });
  const dual = await ensureDualStore();
  if (dual && accountScope) {
    const accountStore = await dual.account(accountScope);
    await purgeBook(accountStore, bookId);
  }
}

function buildSeedState(): GoldenStateSnapshot {
  const defaultProgress: Record<string, BookProgress> = {};
  for (const b of BUNDLED_GOLDEN_BOOKS) {
    defaultProgress[b.id] = {
      bookId: b.id,
      chapterIndex: 0,
      progressPct: b.progressPct,
      bookmarkedChapters: [0],
      updatedAt: b.lastOpenedAt,
    };
  }
  return {
    storageBackend: hasNativeSqlite() ? "sqlite-native" : "browser-localstorage",
    revision: 1,
    books: BUNDLED_GOLDEN_BOOKS,
    progress: defaultProgress,
    marks: [],
    memos: {
      book_glass_tower: "人物线索：守夜人与第一章东石堤旧书摊有关。",
    },
    // Zero fabricated reading-time data: populated purely from foreground reading sessions
    readingDays: {},
    prefs: DEFAULT_READER_PREFS,
  };
}

async function readNativePersonalTombstoneRefs(db: DatabaseHandle): Promise<Set<string>> {
  try {
    const res = await PowlShawSqlite.query({
      handle: db.handle,
      sql: "SELECT entity_ref FROM byos_tombstones",
    });
    const out = new Set<string>();
    for (const row of res.rows) {
      if (typeof row["entity_ref"] === "string") out.add(row["entity_ref"]);
    }
    return out;
  } catch {
    // Table may not exist yet on a fresh install before `ensureDualStore()` runs migrations
    return new Set<string>();
  }
}

function filterPersonalSliceByTombstones(
  books: readonly StoredBook[],
  progress: Readonly<Record<string, BookProgress>>,
  marks: readonly StoredMark[],
  memos: Readonly<Record<string, string>>,
  hideSharedBubblesByBook: Readonly<Record<string, boolean>>,
  readingDays: Readonly<Record<string, ReadingDayRecord>>,
  tombstonedRefs: ReadonlySet<string>,
): {
  readonly personalBooks: StoredBook[];
  readonly personalBookIds: Set<string>;
  readonly personalProgress: Record<string, BookProgress>;
  readonly personalMarks: StoredMark[];
  readonly personalMemos: Record<string, string>;
  readonly personalHidePrefs: Record<string, boolean>;
  readonly personalReadingDays: Record<string, ReadingDayRecord>;
} {
  const personalBooks = books.filter(
    (b) => isPersonalBook(b) && !tombstonedRefs.has(entity("local_books", { id: b.id })),
  );
  const personalBookIds = new Set(personalBooks.map((b) => b.id));
  const personalProgress = Object.fromEntries(
    Object.entries(progress).filter(
      ([id]) =>
        personalBookIds.has(id) && !tombstonedRefs.has(entity("reading_progress", { book_id: id })),
    ),
  );
  const personalMarks = marks.filter(
    (m) => personalBookIds.has(m.bookId) && !tombstonedRefs.has(entity("marks", { id: m.id })),
  );
  const personalMemos = Object.fromEntries(
    Object.entries(memos).filter(
      ([id]) =>
        personalBookIds.has(id) && !tombstonedRefs.has(entity("marks", { id: `memo:${id}` })),
    ),
  );
  const personalHidePrefs = Object.fromEntries(
    Object.entries(hideSharedBubblesByBook).filter(
      ([id]) =>
        personalBookIds.has(id) &&
        !tombstonedRefs.has(
          entity("preferences", {
            scope_key: "device",
            target_kind: "book",
            target_id: id,
            key: "hide_shared_bubbles",
          }),
        ),
    ),
  );
  const personalReadingDays = filterReadingDays(readingDays, personalBookIds);
  return {
    personalBooks,
    personalBookIds,
    personalProgress,
    personalMarks,
    personalMemos,
    personalHidePrefs,
    personalReadingDays,
  };
}

/**
 * Hydrates persisted state.
 * STRICTLY separates empty storage (0 rows -> seeds once) from read/parse failure
 * (`{ ok: false, error }` -> caller MUST NOT overwrite user library!).
 */
export async function loadGoldenState(): Promise<LoadGoldenResult> {
  try {
    const db = await ensureNativeDb();
    if (db) {
      const res = await PowlShawSqlite.query({
        handle: db.handle,
        sql: "SELECT value_json FROM golden_kv WHERE key = ?",
        params: ["state_v1"],
      });
      if (res.rows.length === 0) {
        const seeded = buildSeedState();
        await writeSnapshotAtomic(seeded);
        return { ok: true, state: seeded, seeded: true };
      }
      const raw = res.rows[0]?.["value_json"];
      if (typeof raw !== "string") {
        return { ok: false, error: "SQLite 记录格式异常，已暂停写入以保护本地书库" };
      }
      const parsed = JSON.parse(raw) as Partial<GoldenStateSnapshot>;
      const seed = buildSeedState();
      const personalSeedBooks = seed.books.filter(isPersonalBook);
      const tombstonedRefs = await readNativePersonalTombstoneRefs(db);
      const filtered = filterPersonalSliceByTombstones(
        parsed.books ?? personalSeedBooks,
        parsed.progress ?? {},
        parsed.marks ?? [],
        parsed.memos ?? {},
        parsed.prefs?.hideSharedBubblesByBook ?? {},
        parsed.readingDays ?? seed.readingDays,
        tombstonedRefs,
      );
      const basePersonal: GoldenStateSnapshot = {
        storageBackend: "sqlite-native",
        revision: typeof parsed.revision === "number" ? parsed.revision : 1,
        accountScope: parsed.accountScope ?? null,
        revokedBookIds: [],
        ownedAuthorSlugs: [],
        tombstonedMarkIds: parsed.tombstonedMarkIds ?? [],
        books: filtered.personalBooks,
        progress: filtered.personalProgress,
        marks: filtered.personalMarks,
        memos: filtered.personalMemos,
        readingDays: filtered.personalReadingDays,
        prefs: {
          ...DEFAULT_READER_PREFS,
          ...(parsed.prefs ?? {}),
          hideSharedBubblesByBook: filtered.personalHidePrefs,
        },
      };
      if (basePersonal.accountScope) {
        const acct = await loadAccountPartitionState(basePersonal.accountScope);
        return {
          ok: true,
          seeded: false,
          state: stripAccountDataFromSnapshot(basePersonal, basePersonal.accountScope, acct),
        };
      }
      return { ok: true, seeded: false, state: basePersonal };
    }

    const raw = window.localStorage.getItem(BROWSER_STORAGE_KEY);
    if (raw === null) {
      const seeded = buildSeedState();
      return { ok: true, state: seeded, seeded: true };
    }
    const parsed = JSON.parse(raw) as Partial<GoldenStateSnapshot>;
    const seed = buildSeedState();
    const personalBooks = (parsed.books ?? seed.books).filter(isPersonalBook);
    const personalBookIds = new Set(personalBooks.map((b) => b.id));
    const basePersonal: GoldenStateSnapshot = {
      storageBackend: "browser-localstorage",
      revision: typeof parsed.revision === "number" ? parsed.revision : 1,
      accountScope: parsed.accountScope ?? null,
      revokedBookIds: [],
      ownedAuthorSlugs: [],
      tombstonedMarkIds: parsed.tombstonedMarkIds ?? [],
      books: parsed.accountScope ? personalBooks : (parsed.books ?? seed.books),
      progress: parsed.accountScope
        ? Object.fromEntries(
            Object.entries(parsed.progress ?? {}).filter(([id]) => personalBookIds.has(id)),
          )
        : (parsed.progress ?? seed.progress),
      marks: parsed.accountScope
        ? (parsed.marks ?? []).filter((m) => personalBookIds.has(m.bookId))
        : (parsed.marks ?? []),
      memos: parsed.accountScope
        ? Object.fromEntries(
            Object.entries(parsed.memos ?? {}).filter(([id]) => personalBookIds.has(id)),
          )
        : (parsed.memos ?? seed.memos),
      readingDays: parsed.accountScope
        ? filterReadingDays(parsed.readingDays ?? seed.readingDays, personalBookIds)
        : (parsed.readingDays ?? seed.readingDays),
      prefs: {
        ...DEFAULT_READER_PREFS,
        ...(parsed.prefs ?? {}),
        hideSharedBubblesByBook: parsed.accountScope
          ? Object.fromEntries(
              Object.entries(parsed.prefs?.hideSharedBubblesByBook ?? {}).filter(([id]) =>
                personalBookIds.has(id),
              ),
            )
          : (parsed.prefs?.hideSharedBubblesByBook ?? {}),
      },
    };
    if (basePersonal.accountScope) {
      const acct = await loadAccountPartitionState(basePersonal.accountScope);
      return {
        ok: true,
        seeded: false,
        state: stripAccountDataFromSnapshot(basePersonal, basePersonal.accountScope, acct),
      };
    }
    return { ok: true, seeded: false, state: basePersonal };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "读取本地书库失败，已暂停写入以防覆盖数据",
    };
  }
}

async function writeSnapshotAtomic(state: GoldenStateSnapshot): Promise<void> {
  const stripEphemeralComicUrls = (books: readonly StoredBook[]): StoredBook[] =>
    books.map((b) =>
      b.comicPages
        ? {
            ...b,
            comicPages: b.comicPages.map((p) =>
              p.src.startsWith("blob:") ? { ...p, src: "" } : p,
            ),
          }
        : b,
    );
  const db = await ensureNativeDb();
  // Strict physical partition isolation (`P0-2`) + tombstone filtering (`P0-A`): `personal/library.sqlite`
  // (`golden_kv`) NEVER stores account data AND NEVER resurrects tombstoned personal rows if a
  // preference save happens after pull succeeded and push failed!
  const tombstonedRefs = db ? await readNativePersonalTombstoneRefs(db) : new Set<string>();
  const filtered = filterPersonalSliceByTombstones(
    stripEphemeralComicUrls(state.books),
    state.progress,
    state.marks,
    state.memos,
    state.prefs.hideSharedBubblesByBook,
    state.readingDays,
    tombstonedRefs,
  );
  const personalBookIds = new Set(state.books.filter(isPersonalBook).map((b) => b.id));
  const personalPayload = JSON.stringify({
    revision: state.revision,
    accountScope: state.accountScope ?? null,
    tombstonedMarkIds: state.tombstonedMarkIds ?? [],
    books: filtered.personalBooks,
    progress: filtered.personalProgress,
    marks: filtered.personalMarks,
    memos: filtered.personalMemos,
    readingDays: filtered.personalReadingDays,
    prefs: {
      ...state.prefs,
      hideSharedBubblesByBook: filtered.personalHidePrefs,
    },
  });
  if (db) {
    await PowlShawSqlite.execute({
      handle: db.handle,
      sql: `INSERT INTO golden_kv(key, value_json, revision, updated_at)
            VALUES(?, ?, ?, ?)
            ON CONFLICT(key) DO UPDATE SET
              value_json = excluded.value_json,
              revision = excluded.revision,
              updated_at = excluded.updated_at
            WHERE excluded.revision >= golden_kv.revision`,
      params: ["state_v1", personalPayload, state.revision, Date.now()],
    });
    // Mirror into V2 dual-partition 20-table repository:
    // - Personal partition ALWAYS mirrors even when unauthenticated (`Reg-1`) with ZERO co-reading data
    // - Account partition mirrors strictly into `accounts/<scope>/account.sqlite` when authenticated
    const dual = await ensureDualStore();
    if (dual) {
      await mirrorPersonalPartition(dual.personal, state).catch(() => {});
      const scope = state.accountScope ?? null;
      if (scope) {
        const accountStore = await dual.account(scope);
        await mirrorAccountPartition(accountStore, state).catch(() => {});
      }
    }
    return;
  }
  const scope = state.accountScope ?? null;
  if (scope) {
    window.localStorage.setItem(BROWSER_STORAGE_KEY, personalPayload);
    const accountBooks = stripEphemeralComicUrls(state.books.filter((b) => !isPersonalBook(b)));
    const accountBookIds = new Set(accountBooks.map((b) => b.id));
    const accountPayload: AccountPartitionState = {
      books: accountBooks,
      progress: Object.fromEntries(
        Object.entries(state.progress).filter(([id]) => accountBookIds.has(id)),
      ),
      marks: state.marks.filter((m) => !personalBookIds.has(m.bookId)),
      memos: Object.fromEntries(
        Object.entries(state.memos).filter(([id]) => !personalBookIds.has(id)),
      ),
      readingDays: filterReadingDays(state.readingDays, accountBookIds),
      hideSharedBubblesByBook: Object.fromEntries(
        Object.entries(state.prefs.hideSharedBubblesByBook).filter(
          ([id]) => !personalBookIds.has(id),
        ),
      ),
      revokedBookIds: state.revokedBookIds ?? [],
      ownedAuthorSlugs: state.ownedAuthorSlugs ?? [],
    };
    window.localStorage.setItem(
      `${ACCOUNT_BROWSER_STATE_PREFIX}${scope}`,
      JSON.stringify(accountPayload),
    );
    return;
  }
  // Unauthenticated browser dev preview fallback (keeps bundled preview books locally)
  const devPayload = JSON.stringify({
    revision: state.revision,
    accountScope: null,
    tombstonedMarkIds: state.tombstonedMarkIds ?? [],
    books: stripEphemeralComicUrls(state.books),
    progress: state.progress,
    marks: state.marks,
    memos: state.memos,
    readingDays: state.readingDays,
    prefs: state.prefs,
  });
  window.localStorage.setItem(BROWSER_STORAGE_KEY, devPayload);
}

// Serialized, coalescing background writer (never runs parallel out-of-order SQLite writes)
let pendingSnapshot: GoldenStateSnapshot | null = null;
let writeLoopActive = false;

export function enqueueSaveGoldenState(
  state: GoldenStateSnapshot,
  onError?: (message: string) => void,
): void {
  if (!pendingSnapshot || state.revision >= pendingSnapshot.revision) {
    pendingSnapshot = state;
  }
  if (writeLoopActive) return;
  writeLoopActive = true;
  void (async () => {
    let inFlight: GoldenStateSnapshot | null = null;
    try {
      while (pendingSnapshot) {
        inFlight = pendingSnapshot;
        pendingSnapshot = null;
        await writeSnapshotAtomic(inFlight);
        inFlight = null;
      }
    } catch (err) {
      // Preserve failed snapshot so a transient error never strands latest user edits
      if (inFlight && (!pendingSnapshot || inFlight.revision > pendingSnapshot.revision)) {
        pendingSnapshot = inFlight;
      }
      onError?.(err instanceof Error ? err.message : "本地写入失败");
    } finally {
      writeLoopActive = false;
    }
  })();
}

function fileToByteSource(file: File): ByteSource {
  return {
    size: file.size,
    async read(offset: number, length: number) {
      const slice = file.slice(offset, offset + length);
      return new Uint8Array(await slice.arrayBuffer());
    },
  };
}

async function computeFileStableDigest(file: File): Promise<string> {
  const source = fileToByteSource(file);
  const digest = await streamingSha256(source);
  return `sha256:${digest}`;
}

/**
 * Full streaming local file import (`.epub` via patched foliate-js `openEpub`, `.txt` via chunked
 * `decodeText`, `.md` via `textPages`, `.cbz/.zip` via `openCbz`, `.mobi/.azw3` via `mobi-gate`).
 * Explicitly rejects PDF and RAR/CBR with plain-language `"此文件暂不支持"`.
 */
export async function importLocalBookFile(
  file: File,
  onProgress?: (percent: number) => void,
): Promise<StoredBook> {
  onProgress?.(6);
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "pdf" || ext === "rar" || ext === "cbr") {
    throw new Error("此文件暂不支持");
  }
  const head = new Uint8Array(await file.slice(0, Math.min(8, file.size)).arrayBuffer());
  const headMagic = String.fromCharCode(...head.subarray(0, 5));
  if (headMagic.startsWith("%PDF-") || headMagic.startsWith("Rar!")) {
    throw new Error("此文件暂不支持");
  }
  if (!["epub", "txt", "md", "markdown", "cbz", "zip", "mobi", "azw3"].includes(ext)) {
    throw new Error("此文件暂不支持");
  }
  const cleanTitle = file.name.replace(/\.[^.]+$/, "").trim() || "未命名书籍";
  const stableIdentity = await computeFileStableDigest(file);
  const bookId = `local_${Date.now().toString(36)}`;
  onProgress?.(18);

  if (ext === "cbz" || ext === "zip") {
    const source = fileToByteSource(file);
    const comic = await openCbz(source);
    try {
      const pageItems: ComicPageItem[] = [];
      const ratios: number[] = [];
      const total = comic.pages.length;
      for (let i = 0; i < total; i += 1) {
        onProgress?.(20 + Math.round(((i + 1) / Math.max(1, total)) * 78));
        const p = await comic.page(i);
        // Never persist ephemeral `blob:` URLs into SQLite; retain metadata and lazily bind URLs at view time.
        const url = URL.createObjectURL(p.blob);
        pageItems.push({
          assetId: `page-${i}`,
          sourceOrdinal: p.sourceOrdinal,
          label: `第 ${i + 1} 页`,
          src: url,
          width: p.width,
          height: p.height,
        });
        if (i > 0 || total === 1) ratios.push(p.height / Math.max(1, p.width));
      }
      ratios.sort((a, b) => a - b);
      const mid = Math.floor(ratios.length / 2);
      const median =
        ratios.length > 0
          ? ratios.length % 2 === 1
            ? (ratios[mid] ?? 0)
            : ((ratios[mid - 1] ?? 0) + (ratios[mid] ?? 0)) / 2
          : 0;
      onProgress?.(100);
      return {
        id: bookId,
        stableIdentity,
        title: cleanTitle,
        author: "本地漫画",
        sourceKind: "local",
        format: "CBZ",
        progressPct: 0,
        progressLabel: `共 ${pageItems.length} 页`,
        chapterTitle: "第 1 页",
        lastOpenedAt: Date.now(),
        autoScroll: median >= 2.2,
        comicPageCount: total,
        comicPages: pageItems,
        chapters: [
          {
            id: "comic-root",
            ordinalLabel: "COMIC",
            title: cleanTitle,
            paragraphs: [],
            footnotes: [],
          },
        ],
      };
    } finally {
      await comic.close();
    }
  }

  if (ext === "mobi" || ext === "azw3") {
    const source = fileToByteSource(file);
    await inspectMobi(source);
    const chapters: BookChapter[] = [];
    for await (const doc of mobiPages(source)) {
      const paras = Array.from(doc.body.querySelectorAll("p, div, h1, h2, h3"))
        .map((n) => n.textContent?.trim() ?? "")
        .filter(Boolean);
      if (paras.length > 0) {
        const idx = chapters.length;
        chapters.push({
          id: `mobi-ch-${idx}`,
          ordinalLabel: `CHAPTER ${String(idx + 1).padStart(2, "0")}`,
          title: idx === 0 ? cleanTitle : `第 ${idx + 1} 节`,
          paragraphs: paras,
          footnotes: [],
        });
      }
      onProgress?.(Math.min(95, 25 + chapters.length * 10));
    }
    onProgress?.(100);
    return {
      id: bookId,
      stableIdentity,
      title: cleanTitle,
      author: "本地导入",
      sourceKind: "local",
      format: "EPUB",
      progressPct: 0,
      progressLabel: "未读",
      chapterTitle: chapters[0]?.title ?? "正文",
      lastOpenedAt: Date.now(),
      chapters:
        chapters.length > 0
          ? chapters
          : [
              {
                id: "mobi-ch-0",
                ordinalLabel: "CHAPTER 01",
                title: cleanTitle,
                paragraphs: ["（该书无可读文本内容）"],
                footnotes: [],
              },
            ],
    };
  }

  if (ext === "epub") {
    const source = fileToByteSource(file);
    const epub = await openEpub(source);
    try {
      const chapters: BookChapter[] = [];
      const total = epub.sections.length;
      for (let i = 0; i < total; i += 1) {
        onProgress?.(15 + Math.round(((i + 1) / Math.max(1, total)) * 82));
        const ch = await epub.chapter(i);
        try {
          const heading =
            ch.doc.querySelector("h1, h2, h3")?.textContent?.trim() || `第 ${i + 1} 章`;
          const blockEls = Array.from(ch.doc.querySelectorAll("p, blockquote, li"));
          const paras: string[] = [];
          const noteToParagraph = new Map<string, number>();

          for (const el of blockEls) {
            const text = el.textContent?.trim() ?? "";
            if (!text) continue;
            const pIdx = paras.length;
            paras.push(text);
            for (const link of Array.from(el.querySelectorAll("a[href]"))) {
              const targetId = link.getAttribute("href")?.replace(/^#/, "") ?? "";
              if (targetId && ch.notes.has(targetId) && !noteToParagraph.has(targetId)) {
                noteToParagraph.set(targetId, pIdx);
              }
            }
          }

          const footnotes: BookFootnote[] = [];
          let fnIdx = 1;
          for (const [id, runs] of ch.notes.entries()) {
            const attachedPara = noteToParagraph.get(id) ?? 0;
            footnotes.push({
              id,
              label: `注 ${fnIdx++}`,
              paragraphIndex: attachedPara,
              originChapterIndex: i,
              originParagraphIndex: attachedPara,
              runs,
            });
          }

          chapters.push({
            id: `epub-ch-${i}`,
            ordinalLabel: `CHAPTER ${String(i + 1).padStart(2, "0")}`,
            title: heading,
            paragraphs: paras.length > 0 ? paras : [ch.doc.body.textContent?.trim() || "（空章）"],
            footnotes,
          });
        } finally {
          ch.dispose();
        }
      }
      onProgress?.(100);
      return {
        id: bookId,
        stableIdentity,
        title: (typeof epub.metadata?.title === "string" && epub.metadata.title) || cleanTitle,
        author: "本地导入",
        sourceKind: "local",
        format: "EPUB",
        progressPct: 0,
        progressLabel: "未读",
        chapterTitle: chapters[0]?.title ?? "第一章",
        lastOpenedAt: Date.now(),
        chapters:
          chapters.length > 0
            ? chapters
            : [
                {
                  id: "ch-0",
                  ordinalLabel: "CHAPTER 01",
                  title: cleanTitle,
                  paragraphs: ["（该书无可读文本章节）"],
                  footnotes: [],
                },
              ],
      };
    } finally {
      epub.destroy();
    }
  }

  if (ext === "md" || ext === "markdown") {
    onProgress?.(35);
    const source = fileToByteSource(file);
    const chapters: BookChapter[] = [];
    let currentTitle = cleanTitle;
    let currentParas: string[] = [];

    for await (const doc of textPages(source, true)) {
      for (const node of Array.from(doc.body.children)) {
        const text = node.textContent?.trim();
        if (!text) continue;
        if (/^H[1-2]$/.test(node.tagName) && currentParas.length > 0) {
          chapters.push({
            id: `md-ch-${chapters.length}`,
            ordinalLabel: `SECTION ${String(chapters.length + 1).padStart(2, "0")}`,
            title: currentTitle,
            paragraphs: currentParas,
            footnotes: [],
          });
          currentTitle = text;
          currentParas = [];
        } else if (
          /^H[1-2]$/.test(node.tagName) &&
          chapters.length === 0 &&
          currentParas.length === 0
        ) {
          currentTitle = text;
        } else {
          currentParas.push(text);
        }
      }
    }
    if (currentParas.length > 0 || chapters.length === 0) {
      chapters.push({
        id: `md-ch-${chapters.length}`,
        ordinalLabel: `SECTION ${String(chapters.length + 1).padStart(2, "0")}`,
        title: currentTitle,
        paragraphs: currentParas.length > 0 ? currentParas : ["（空文档）"],
        footnotes: [],
      });
    }
    onProgress?.(100);
    return {
      id: bookId,
      stableIdentity,
      title: chapters[0]?.title || cleanTitle,
      author: "本地文档",
      sourceKind: "local",
      format: "MD",
      progressPct: 0,
      progressLabel: "未读",
      chapterTitle: chapters[0]?.title || cleanTitle,
      lastOpenedAt: Date.now(),
      chapters,
    };
  }

  // Streaming chunked TXT import split into bounded 80-paragraph chapters to avoid giant single-chapter DOMs
  const source = fileToByteSource(file);
  const chapters: BookChapter[] = [];
  let pendingLine = "";
  let bucket: string[] = [];
  let bytesRead = 0;

  const flushBucket = () => {
    if (bucket.length === 0) return;
    const idx = chapters.length;
    chapters.push({
      id: `txt-ch-${idx}`,
      ordinalLabel: `CHAPTER ${String(idx + 1).padStart(2, "0")}`,
      title: idx === 0 ? cleanTitle : `第 ${idx + 1} 节`,
      paragraphs: bucket,
      footnotes: [],
    });
    bucket = [];
  };

  for await (const chunk of decodeText(source)) {
    bytesRead += chunk.length;
    const lines = (pendingLine + chunk).split(/\r?\n/);
    pendingLine = lines.pop() ?? "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      bucket.push(trimmed);
      if (bucket.length >= 80) flushBucket();
    }
    onProgress?.(Math.min(95, 15 + Math.round((bytesRead / Math.max(1, file.size)) * 80)));
  }
  if (pendingLine.trim()) bucket.push(pendingLine.trim());
  flushBucket();
  onProgress?.(100);

  return {
    id: bookId,
    stableIdentity,
    title: cleanTitle,
    author: "本地文本",
    sourceKind: "local",
    format: "TXT",
    txtEncoding: "utf-8",
    progressPct: 0,
    progressLabel: "未读",
    chapterTitle: chapters[0]?.title ?? "正文",
    lastOpenedAt: Date.now(),
    chapters:
      chapters.length > 0
        ? chapters
        : [
            {
              id: "txt-ch-0",
              ordinalLabel: "CHAPTER 01",
              title: cleanTitle,
              paragraphs: ["（空文件）"],
              footnotes: [],
            },
          ],
  };
}

/**
 * Full-stream importer directly consuming a `ByteSource` (e.g. `stagingByteSource(staged)`)
 * with ZERO 64 MiB truncation or whole-file memory copy.
 */
export async function importStagedBookSource(
  source: ByteSource,
  fileName: string,
  onProgress?: (percent: number) => void,
): Promise<StoredBook> {
  const result = await importBook(source, fileName, {
    onProgress: (ev) => onProgress?.(ev.percent),
  });
  const bookId = `local_${result.stableIdentity.slice(7, 19)}`;
  const cleanTitle = fileName.replace(/\.[^.]+$/, "").trim() || "未命名书籍";
  if (result.format === "epub") {
    try {
      const chapters: BookChapter[] = [];
      for (let i = 0; i < result.book.sections.length; i += 1) {
        const ch = await result.book.chapter(i);
        try {
          const title = ch.doc.querySelector("h1, h2, h3")?.textContent?.trim() || `第 ${i + 1} 章`;
          const paras = Array.from(ch.doc.querySelectorAll("p, blockquote, li"))
            .map((el) => el.textContent?.trim() ?? "")
            .filter(Boolean);
          chapters.push({
            id: `epub-ch-${i}`,
            ordinalLabel: `CHAPTER ${String(i + 1).padStart(2, "0")}`,
            title,
            paragraphs: paras.length > 0 ? paras : ["（空章）"],
            footnotes: [],
          });
        } finally {
          ch.dispose();
        }
      }
      return {
        id: bookId,
        stableIdentity: result.stableIdentity,
        title:
          (typeof result.book.metadata?.title === "string" && result.book.metadata.title) ||
          cleanTitle,
        author: "本地导入",
        sourceKind: "local",
        format: "EPUB",
        progressPct: 0,
        progressLabel: "未读",
        chapterTitle: chapters[0]?.title ?? "第一章",
        lastOpenedAt: Date.now(),
        chapters,
      };
    } finally {
      result.book.destroy();
    }
  }
  if (result.format === "cbz") {
    try {
      return {
        id: bookId,
        stableIdentity: result.stableIdentity,
        title: cleanTitle,
        author: "本地漫画",
        sourceKind: "local",
        format: "CBZ",
        progressPct: 0,
        progressLabel: `共 ${result.pages.length} 页`,
        chapterTitle: "第 1 页",
        lastOpenedAt: Date.now(),
        autoScroll: result.autoScroll,
        comicPageCount: result.pages.length,
        comicPages: result.pages.map((p) => ({
          assetId: `page-${p.sourceOrdinal}`,
          sourceOrdinal: p.sourceOrdinal,
          label: `第 ${p.sourceOrdinal + 1} 页`,
          src: "",
          width: p.width,
          height: p.height,
        })),
        chapters: [
          {
            id: "comic-root",
            ordinalLabel: "COMIC",
            title: cleanTitle,
            paragraphs: [],
            footnotes: [],
          },
        ],
      };
    } finally {
      await result.close();
    }
  }
  if (result.format === "txt") {
    const chapters: BookChapter[] = [];
    let bucket: string[] = [];
    for await (const row of result.paragraphs()) {
      const trimmed = row.text.trim();
      if (!trimmed) continue;
      bucket.push(trimmed);
      if (bucket.length >= 80) {
        const idx = chapters.length;
        chapters.push({
          id: `txt-ch-${idx}`,
          ordinalLabel: `CHAPTER ${String(idx + 1).padStart(2, "0")}`,
          title: idx === 0 ? cleanTitle : `第 ${idx + 1} 节`,
          paragraphs: bucket,
          footnotes: [],
        });
        bucket = [];
      }
    }
    if (bucket.length > 0 || chapters.length === 0) {
      const idx = chapters.length;
      chapters.push({
        id: `txt-ch-${idx}`,
        ordinalLabel: `CHAPTER ${String(idx + 1).padStart(2, "0")}`,
        title: idx === 0 ? cleanTitle : `第 ${idx + 1} 节`,
        paragraphs: bucket.length > 0 ? bucket : ["（空文件）"],
        footnotes: [],
      });
    }
    return {
      id: bookId,
      stableIdentity: result.stableIdentity,
      title: cleanTitle,
      author: "本地文本",
      sourceKind: "local",
      format: "TXT",
      txtEncoding: result.encoding === "utf-16be" ? "utf-16le" : result.encoding,
      progressPct: 0,
      progressLabel: "未读",
      chapterTitle: chapters[0]?.title ?? "正文",
      lastOpenedAt: Date.now(),
      chapters,
    };
  }
  const chapters: BookChapter[] = [];
  for await (const doc of result.pages()) {
    const paras = Array.from(doc.body.querySelectorAll("p, h1, h2, h3, blockquote, li"))
      .map((el) => el.textContent?.trim() ?? "")
      .filter(Boolean);
    if (paras.length > 0) {
      const idx = chapters.length;
      chapters.push({
        id: `${result.format}-ch-${idx}`,
        ordinalLabel: `CHAPTER ${String(idx + 1).padStart(2, "0")}`,
        title: idx === 0 ? cleanTitle : `第 ${idx + 1} 节`,
        paragraphs: paras,
        footnotes: [],
      });
    }
  }
  return {
    id: bookId,
    stableIdentity: result.stableIdentity,
    title: cleanTitle,
    author: "本地文档",
    sourceKind: "local",
    format: result.format === "md" ? "MD" : "EPUB",
    progressPct: 0,
    progressLabel: "未读",
    chapterTitle: chapters[0]?.title ?? "正文",
    lastOpenedAt: Date.now(),
    chapters:
      chapters.length > 0
        ? chapters
        : [
            {
              id: "ch-0",
              ordinalLabel: "CHAPTER 01",
              title: cleanTitle,
              paragraphs: ["（空文件）"],
              footnotes: [],
            },
          ],
  };
}
