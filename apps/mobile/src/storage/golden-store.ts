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
import { Directory, Filesystem } from "@capacitor/filesystem";
import type { BunkoBookItem } from "@/components/BunkoCover";
import { exportBackup, importBackup, type BackupFormat, type RestoreConflict } from "@/backup";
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
import { hasNativeSqlite, PowlShawSqlite, type DatabaseHandle } from "@/native";
import { openDualPartitionStore, type DualPartitionStore } from "./repository";
import { importFromGoldenSnapshot } from "./migrations";
import { purgeBook, type PurgePlan } from "./purge";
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

async function deleteNativePartitionFiles(plan: PurgePlan): Promise<void> {
  const prefix = plan.scope === "device" ? "personal" : `accounts/${plan.scope}`;
  const paths = new Set<string>();
  for (const book of plan.affectedBooks) {
    for (const rel of book.paths) paths.add(`${prefix}/${rel}`);
  }
  for (const fts of plan.ftsFiles) {
    paths.add(`${prefix}/${fts}`);
    paths.add(`${prefix}/${fts}-wal`);
    paths.add(`${prefix}/${fts}-shm`);
  }
  await Promise.all(
    [...paths].map((path) =>
      Filesystem.deleteFile({ directory: Directory.Data, path }).catch(() => {}),
    ),
  );
}

// Dual-partition 20-table repository initialized alongside legacy KV for seamless V2 native upgrade
let dualStorePromise: Promise<DualPartitionStore | null> | null = null;

export function ensureDualStore(): Promise<DualPartitionStore | null> {
  if (!hasNativeSqlite()) return Promise.resolve(null);
  if (dualStorePromise) return dualStorePromise;
  dualStorePromise = openDualPartitionStore(PowlShawSqlite, {
    revoke: (target) => {
      notifyRevocation(target);
    },
    quarantineDelete: async (plan) => {
      await deleteNativePartitionFiles(plan);
    },
  }).catch(() => {
    dualStorePromise = null;
    return null;
  });
  return dualStorePromise;
}

const SALON_OUTBOX_STORAGE_KEY = "powlshaw_v2_salon_outbox_v1";

export interface PersistedSalonOutboxEntry {
  readonly id: string;
  readonly draft: SalonDraft;
  readonly createdAt: number;
}

export function loadLocalSalonOutbox(): readonly PersistedSalonOutboxEntry[] {
  try {
    const raw = window.localStorage.getItem(SALON_OUTBOX_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as PersistedSalonOutboxEntry[]) : [];
  } catch {
    return [];
  }
}

function saveLocalSalonOutbox(entries: readonly PersistedSalonOutboxEntry[]): void {
  try {
    window.localStorage.setItem(SALON_OUTBOX_STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // Ignore browser quota restrictions
  }
}

/**
 * Durable Salon outbox enqueue (`P1-7`): persists to the authenticated account SQLite partition via
 * `queueSalonNote()` on native devices and mirrors durably to localStorage in browser dev mode.
 */
export async function enqueueDurableSalonNote(
  accountScope: string | null,
  draft: SalonDraft,
): Promise<PersistedSalonOutboxEntry> {
  let id: string = crypto.randomUUID();
  const dual = await ensureDualStore();
  if (dual && accountScope) {
    const accountStore = await dual.account(accountScope);
    id = await queueSalonNote(accountStore, draft);
  }
  const entry: PersistedSalonOutboxEntry = { id, draft, createdAt: Date.now() };
  const next = [...loadLocalSalonOutbox(), entry];
  saveLocalSalonOutbox(next);
  return entry;
}

export async function flushDurableSalonOutbox(
  accountScope: string | null,
  deviceToken: string | null,
): Promise<readonly PersistedSalonOutboxEntry[]> {
  if (!accountScope || !deviceToken) return loadLocalSalonOutbox();
  const dual = await ensureDualStore();
  if (dual) {
    const accountStore = await dual.account(accountScope);
    const client = createMobileClient(deviceToken);
    await flushSalonOutbox(accountStore, client);
    const remaining = await accountStore.list("sync_outbox", {
      channel: "powlshaw",
      op: "salon_note",
      state: "pending",
    });
    const remainingIds = new Set(remaining.map((r) => r.operation_id));
    const filtered = loadLocalSalonOutbox().filter((e) => remainingIds.has(e.id));
    saveLocalSalonOutbox(filtered);
    return filtered;
  }
  return loadLocalSalonOutbox();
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
  readonly entityKind: "mark" | "memo";
  readonly entityRef: string;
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

/**
 * Format-aware personal backup restore (`P1-4`): handles `.json`, `.md`, and `.zip`, delegates to
 * `importBackup(dual.personal, ...)` on native SQLite (honoring `byos_tombstones`), and never
 * silently overwrites memos or resurrects tombstoned marks in browser fallback.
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
    return {
      inserted: res.inserted,
      conflicts: res.conflicts.map((c, idx) => {
        const localObj = (c.local ?? {}) as Record<string, unknown>;
        const incomingObj = c.incoming as Record<string, unknown>;
        return {
          id: `cf_${c.entity_ref}_${idx}`,
          entityKind: c.entity_ref.startsWith("marks:") ? "mark" : "memo",
          entityRef: c.entity_ref,
          bookTitle: "个人书架记录",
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
  const prefix = `accounts/${scope}/`;
  return {
    async write(path, html) {
      await Filesystem.writeFile({
        directory: Directory.Data,
        path: prefix + path,
        data: html,
        recursive: true,
      });
    },
    async read(path) {
      const res = await Filesystem.readFile({ directory: Directory.Data, path: prefix + path });
      return typeof res.data === "string" ? res.data : await res.data.text();
    },
    async remove(path) {
      await Filesystem.deleteFile({ directory: Directory.Data, path: prefix + path }).catch(
        () => {},
      );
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
      return {
        ok: true,
        seeded: false,
        state: {
          ...seed,
          ...parsed,
          readingDays: parsed.readingDays ?? seed.readingDays,
          storageBackend: "sqlite-native",
          revision: typeof parsed.revision === "number" ? parsed.revision : 1,
          prefs: {
            ...DEFAULT_READER_PREFS,
            ...(parsed.prefs ?? {}),
            hideSharedBubblesByBook: parsed.prefs?.hideSharedBubblesByBook ?? {},
          },
        },
      };
    }

    const raw = window.localStorage.getItem(BROWSER_STORAGE_KEY);
    if (raw === null) {
      const seeded = buildSeedState();
      return { ok: true, state: seeded, seeded: true };
    }
    const parsed = JSON.parse(raw) as Partial<GoldenStateSnapshot>;
    const seed = buildSeedState();
    return {
      ok: true,
      seeded: false,
      state: {
        ...seed,
        ...parsed,
        readingDays: parsed.readingDays ?? seed.readingDays,
        storageBackend: "browser-localstorage",
        revision: typeof parsed.revision === "number" ? parsed.revision : 1,
        prefs: {
          ...DEFAULT_READER_PREFS,
          ...(parsed.prefs ?? {}),
          hideSharedBubblesByBook: parsed.prefs?.hideSharedBubblesByBook ?? {},
        },
      },
    };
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
  const payload = JSON.stringify({
    revision: state.revision,
    accountScope: state.accountScope ?? null,
    revokedBookIds: state.revokedBookIds ?? [],
    tombstonedMarkIds: state.tombstonedMarkIds ?? [],
    books: stripEphemeralComicUrls(state.books),
    progress: state.progress,
    marks: state.marks,
    memos: state.memos,
    readingDays: state.readingDays,
    prefs: state.prefs,
  });
  const db = await ensureNativeDb();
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
      params: ["state_v1", payload, state.revision, Date.now()],
    });
    // Mirror into the V2 dual-partition 20-table repository (strict personal vs authenticated account isolation)
    const dual = await ensureDualStore();
    if (dual) {
      const scope = state.accountScope ?? null;
      if (scope) {
        const accountStore = await dual.account(scope);
        await importFromGoldenSnapshot(dual, scope, state, async () => {}).catch(() => {});
        for (const [bookId, hidden] of Object.entries(state.prefs.hideSharedBubblesByBook)) {
          const book = state.books.find((b) => b.id === bookId);
          const partition =
            !book || book.sourceKind === "local" || book.sourceKind === "personal_cloud"
              ? dual.personal
              : accountStore;
          await partition.setHideSharedBubbles(bookId, hidden).catch(() => {});
        }
      } else {
        for (const [bookId, hidden] of Object.entries(state.prefs.hideSharedBubblesByBook)) {
          const book = state.books.find((b) => b.id === bookId);
          if (!book || book.sourceKind === "local" || book.sourceKind === "personal_cloud") {
            await dual.personal.setHideSharedBubbles(bookId, hidden).catch(() => {});
          }
        }
      }
    }
    return;
  }
  window.localStorage.setItem(BROWSER_STORAGE_KEY, payload);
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
