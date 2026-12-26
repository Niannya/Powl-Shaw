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
import type { BunkoBookItem, ComicPageItem, ReadingDayRecord } from "./ui-types";
import { backupFormat, exportBackup, packBackup, type BackupFormat } from "../backup";
import { readPersonalBackup } from "../backup/local-backup";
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
  type CloudTransport,
} from "../byos";
import {
  createMobileClient,
  fetchCirclePage,
  readCircleCache,
  syncReadingBook,
  validateCircleCache,
  type BookFiles,
  type CircleItem,
  type ReadingSource,
} from "../co-reading";
import { flushSalonOutbox, queueSalonNote, type SalonDraft } from "../salon-outbox";
import { importBook, txtParagraphs } from "../formats/importer";
import { cleanDocument, sanitizeChapter } from "../formats/html-sanitizer";
import { defaultMobileTransport } from "../native/device-bridge";
import { SITE_ORIGIN } from "../co-reading/client";
import { rebindTextAnchor, type SyncReadingProgressInput } from "@powlshaw/contracts";
import {
  storeAsset,
  loadAsset,
  personalPartition,
  storeBookSource,
  storedBookSource,
  rawPath,
} from "./asset-store";
import type { ByteSource } from "../formats/streaming-zip";

import { hasNativeSqlite, PowlShawSqlite, type DatabaseHandle, type Partition } from "../native";
import {
  context,
  openDualPartitionStore,
  type DualPartitionStore,
  type StoragePartition,
} from "./repository";
import { purgeBook, type PurgePlan } from "./purge";
import type { Input, ScopeKey, Rows } from "./schema";
import {
  type DayReadingPaper,
  type ExtraDimLevel,
  type HighlightColor,
  type HighlightStyle,
  type InterfacePaper,
  type NightReadingPaper,
} from "../lib/mobile-tokens";

export interface BookFootnote {
  readonly id: string;
  readonly label: string;
  readonly paragraphIndex: number;
  readonly originChapterIndex: number;
  readonly originParagraphIndex: number;
  readonly runs: readonly PureFootnoteRun[];
}

export interface SharedChapterBubble {
  readonly id: string;
  readonly author: string;
  readonly quote: string;
  readonly body: string;
  readonly paragraphIndex: number;
  readonly createdAt: string;
}

export interface BookChapter {
  readonly sanitizedHtml?: string;
  readonly isFixedLayout?: boolean;
  readonly images?: readonly { assetPath: string; mimeType: string }[];
  readonly sharedAnnotations?: readonly SharedChapterBubble[];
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

export interface ComicPage extends ComicPageItem {
  readonly assetPath?: string;
  readonly mimeType?: string;
  readonly byteLength?: number;
}
export interface StoredBook extends BunkoBookItem {
  readonly sourceSize?: number;
  readonly sourcePath?: string;
  readonly sourceExtension?: string;
  readonly localFileReleased?: boolean;
  readonly chapters: readonly BookChapter[];
  readonly lastOpenedAt: number;
  readonly remoteRef?: string;
  readonly canonicalWorkSlug?: string;
  readonly roundEventSlug?: string;
  readonly trackSlug?: string;
  readonly contentRevision?: number;
  readonly creditedAuthorSlugs?: readonly string[];
  readonly comicPages?: readonly ComicPage[];
  readonly comicPageCount?: number;
  readonly txtEncoding?: "utf-8" | "gb18030" | "big5" | "utf-16le" | "utf-16be";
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
  readonly deletedAccountMarkIds?: readonly string[];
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
  if (event.kind === "purge_book" && event.reason === "taken_down") {
    const scope = event.scope.replace(/^acct:/, "");
    const ids = revocationFence.get(scope) ?? new Set<string>();
    ids.add(event.rootRef);
    revocationFence.set(scope, ids);
  }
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

const revocationFence = new Map<string, Set<string>>();
export let accountGeneration = 0;
let activeScope: string | null | undefined;
export function beginAccountSession(scope: string | null) {
  activeScope = scope;
  return ++accountGeneration;
}
function guardAccount(scope: string) {
  const generation = accountGeneration;
  const check = () => {
    if (generation !== accountGeneration || (activeScope !== undefined && activeScope !== scope))
      throw Error("Account session changed");
  };
  check();
  return check;
}
function guardedClient(scope: string, bearer: string) {
  const check = guardAccount(scope);
  const client = createMobileClient(bearer);
  return {
    ...client,
    post: async (...args: Parameters<typeof client.post>) => {
      check();
      const res = await client.post(...args);
      check();
      return res;
    },
  };
}

const SALON_OUTBOX_KEY_PREFIX = "powlshaw_v2_salon_outbox_v1:";

export interface PersistedSalonOutboxEntry {
  readonly sent?: boolean;
  readonly state?: "pending" | "retrying" | "needs_user_action";
  readonly retryAt?: number | null;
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
  window.localStorage.setItem(salonOutboxKey(accountScope), JSON.stringify(entries));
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
  const check = guardAccount(accountScope);
  const dual = await ensureDualStore();
  check();
  if (hasNativeSqlite()) {
    if (!dual) throw new Error("本地账号数据库未就绪，无法读取随笔队列");
    const accountStore = await dual.account(accountScope);
    check();
    const pending = await accountStore.list("sync_outbox", {
      channel: "powlshaw",
      op: "salon_note",
    });
    check();
    const drafts = await accountStore.list("drafts", { kind: "salon_note" });
    check();
    const draftById = new Map(drafts.map((d) => [d.id, d]));
    const out: PersistedSalonOutboxEntry[] = [];
    for (const row of pending) {
      if (row.state !== "pending" && row.state !== "retrying" && row.state !== "needs_user_action")
        continue;
      const draftRow = draftById.get(row.entity_ref);
      if (!draftRow) continue;
      try {
        out.push({
          id: row.operation_id,
          state: row.state === "pending" && row.retry_at !== null ? "retrying" : row.state,
          retryAt: row.retry_at,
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
  bearer?: string | null,
): Promise<PersistedSalonOutboxEntry> {
  if (!accountScope) {
    throw new Error("请先登录破晓账号后再发布展厅随笔");
  }
  const check = guardAccount(accountScope);
  const dual = await ensureDualStore();
  check();
  const finish = async (entry: PersistedSalonOutboxEntry) => {
    check();
    if (globalThis.navigator?.onLine !== false) {
      const token =
        bearer ??
        (hasNativeSqlite() ? await readDeviceBearer(accountScope).catch(() => null) : null);
      check();
      if (token) {
        const rows = await flushDurableSalonOutbox(accountScope, token);
        check();
        return rows.find((r) => r.id === entry.id) ?? { ...entry, sent: true };
      }
    }
    return entry;
  };
  if (hasNativeSqlite()) {
    if (!dual) throw new Error("本地账号数据库未就绪，展厅随笔未能保存");
    const accountStore = await dual.account(accountScope);
    check();
    const id = await queueSalonNote(accountStore, draft);
    return finish({ id, draft, createdAt: Date.now(), state: "pending" });
  }
  if (draft.sourceKind === "reading_book" || draft.quoteSource?.targetType === "book_chapter")
    throw Error("共读原文不能发布到展厅");
  const entry: PersistedSalonOutboxEntry = {
    state: "pending",
    id: crypto.randomUUID(),
    draft,
    createdAt: Date.now(),
  };
  const next = [...loadLocalSalonOutbox(accountScope), entry];
  saveLocalSalonOutbox(accountScope, next);
  return finish(entry);
}

export async function flushDurableSalonOutbox(
  accountScope: string | null,
  deviceToken: string | null,
): Promise<readonly PersistedSalonOutboxEntry[]> {
  if (!accountScope || !deviceToken || globalThis.navigator?.onLine === false)
    return loadAccountSalonOutbox(accountScope);
  const check = guardAccount(accountScope);
  const client = guardedClient(accountScope, deviceToken);
  const dual = await ensureDualStore();
  check();
  if (hasNativeSqlite()) {
    if (!dual) throw new Error("本地账号数据库未就绪，无法发送随笔队列");
    const accountStore = await dual.account(accountScope);
    check();
    await context(accountStore).run((ctx) =>
      ctx.db.exec(
        "UPDATE sync_outbox SET state='pending' WHERE scope_key=? AND channel='powlshaw' AND op='salon_note' AND state='retrying' AND (retry_at IS NULL OR retry_at<=?)",
        ctx.scope,
        Date.now(),
      ),
    );
    check();
    await flushSalonOutbox(accountStore, client);
    check();
    return loadAccountSalonOutbox(accountScope);
  }
  check();
  for (const row of loadLocalSalonOutbox(accountScope)) {
    if (row.state === "needs_user_action" || (row.retryAt ?? 0) > Date.now()) continue;
    const { sourceKind, ...draft } = row.draft;
    if (sourceKind === "reading_book" || draft.quoteSource?.targetType === "book_chapter") continue;
    const res = await client
      .post("salon/notes", {
        ...draft,
        operationId: row.id,
        localExcerpt:
          sourceKind === "local" || sourceKind === "personal_cloud" || !!draft.localExcerpt,
      })
      .catch(() => null);
    check();
    const receipt = res?.ok ? await res.json().catch(() => null) : null;
    check();
    const retry = !res || res.ok || res.status >= 500 || [401, 408, 429].includes(res.status);
    const remaining = loadLocalSalonOutbox(accountScope).flatMap(
      (r): PersistedSalonOutboxEntry[] =>
        r.id !== row.id
          ? [r]
          : receipt?.ok && receipt?.postId
            ? []
            : [
                {
                  ...r,
                  state: retry ? "retrying" : "needs_user_action",
                  retryAt: retry ? Date.now() + 1000 : null,
                },
              ],
    );
    saveLocalSalonOutbox(accountScope, remaining);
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
  return packBackup(format, JSON.stringify(payload, null, 2), () => {
    const mdLines = ["# 破晓个人阅读笔记备份"];
    for (const m of personalMarks) {
      const title = personalBooks.find((b) => b.id === m.bookId)?.title ?? "未分类";
      mdLines.push(`## 《${title}》\n\n> ${m.quote}\n\n${m.note || ""}`);
    }
    return mdLines.join("\n\n");
  });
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
  restoreReaderPrefs = preferPartition,
): Promise<GoldenStateSnapshot> {
  const [booksRows, progressRows, marksRows, prefsRows, tombstoneRows] = await Promise.all([
    personalStore.list("local_books"),
    personalStore.list("reading_progress"),
    personalStore.list("marks"),
    personalStore.list("preferences"),
    personalStore.list("byos_tombstones"),
  ]);
  return mergePersonalRows(
    {
      local_books: booksRows,
      reading_progress: progressRows,
      marks: marksRows,
      preferences: prefsRows,
    },
    currentState,
    new Set(tombstoneRows.map((t) => t.entity_ref)),
    preferPartition,
    restoreReaderPrefs,
  );
}

// Only reader settings are portable. Keep account preferences and BYOS writer identity local.
function restoreReaderPreferences(
  current: ReaderPrefs,
  incoming: unknown,
  personalBookIds: ReadonlySet<string>,
  tombstones: ReadonlySet<string>,
): ReaderPrefs {
  if (!incoming || typeof incoming !== "object" || Array.isArray(incoming)) return current;
  const prefs = incoming as Record<string, unknown>;
  const device = Object.fromEntries(
    Object.entries(prefs).filter(([key, value]) => {
      if (key === "hideSharedBubblesByBook" || !Object.hasOwn(DEFAULT_READER_PREFS, key))
        return false;
      const fallback = DEFAULT_READER_PREFS[key as keyof ReaderPrefs];
      return (
        typeof value === typeof fallback && (typeof value !== "number" || Number.isFinite(value))
      );
    }),
  );
  const hidden = { ...current.hideSharedBubblesByBook };
  for (const values of [prefs["hideAnnotations"], prefs["hideSharedBubblesByBook"]]) {
    if (!values || typeof values !== "object" || Array.isArray(values)) continue;
    for (const [id, value] of Object.entries(values)) {
      if (!personalBookIds.has(id) || typeof value !== "boolean") continue;
      const ref = entity("preferences", {
        scope_key: "device",
        target_kind: "book",
        target_id: id,
        key: "hide_shared_bubbles",
      });
      if (!tombstones.has(ref)) hidden[id] = value;
    }
  }
  return { ...current, ...device, hideSharedBubblesByBook: hidden };
}

type PersonalReaderRows = {
  [K in "local_books" | "reading_progress" | "marks" | "preferences"]: readonly Rows[K][];
};

function mergePersonalRows(
  {
    local_books: booksRows,
    reading_progress: progressRows,
    marks: marksRows,
    preferences: prefsRows,
  }: PersonalReaderRows,
  currentState: GoldenStateSnapshot,
  tombstonedRefs: ReadonlySet<string>,
  preferPartition: boolean,
  restoreReaderPrefs: boolean,
): GoldenStateSnapshot {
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
  const validTxtEncodings = new Set(["utf-8", "gb18030", "big5", "utf-16le", "utf-16be"]);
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
        localFileReleased: !!row.local_file_released,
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
        localFileReleased: !!row.local_file_released,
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
    restoredPersonalMarks.push(storedMark(row));
  }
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
  let mergedPrefs: ReaderPrefs = { ...currentState.prefs, hideSharedBubblesByBook: nextHidePrefs };
  const bookOverrides: Record<string, boolean> = {};
  for (const pref of prefsRows) {
    if (tombstonedRefs.has(entity("preferences", pref))) continue;
    if (
      restoreReaderPrefs &&
      pref.target_kind === "global" &&
      pref.target_id === "reader" &&
      pref.key === "golden_prefs"
    ) {
      try {
        mergedPrefs = restoreReaderPreferences(
          mergedPrefs,
          JSON.parse(pref.value_json),
          personalBookIds,
          tombstonedRefs,
        );
      } catch {
        // Ignore malformed global prefs
      }
    } else if (
      pref.target_kind === "book" &&
      (pref.key === "hide_shared_bubbles" || pref.key === "hideAnnotations") &&
      (pref.value_json === "true" || pref.value_json === "false") &&
      personalBookIds.has(pref.target_id)
    ) {
      bookOverrides[pref.target_id] = pref.value_json === "true";
    }
  }
  return {
    ...currentState,
    books: nextBooks,
    progress: nextProgress,
    marks: [...nonPersonalMarks, ...restoredPersonalMarks],
    memos: nextMemos,
    prefs: {
      ...mergedPrefs,
      hideSharedBubblesByBook: { ...mergedPrefs.hideSharedBubblesByBook, ...bookOverrides },
    },
  };
}

// Project validated rows onto an empty library before comparing with the live notes.
function snapshotFromBackupRows(data: PersonalReaderRows, currentState: GoldenStateSnapshot) {
  const restored = mergePersonalRows(
    data,
    {
      ...currentState,
      books: [],
      progress: {},
      marks: [],
      memos: {},
      prefs: { ...currentState.prefs, hideSharedBubblesByBook: {} },
    },
    new Set(),
    false,
    true,
  );
  return { ...restored, personalBooks: restored.books };
}

/**
 * Native table restores retain transactional conflicts. Snapshot restores use the same
 * personal merge on both backends and are mirrored by the caller's normal state commit.
 */
export async function importPersonalPartitionBackup(
  fileName: string,
  bytes: Uint8Array,
  currentState: GoldenStateSnapshot,
): Promise<BackupImportOutcome> {
  const backup = await readPersonalBackup(backupFormat(fileName), bytes);
  const dual = await ensureDualStore();
  if (backup.kind === "tables" && dual) {
    const res = await backup.restore(dual.personal);
    const mergedState = await mergePersonalPartitionIntoState(
      dual.personal,
      currentState,
      false,
      true,
    );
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

  const parsed =
    backup.kind === "snapshot"
      ? { ...backup.snapshot, progress: {} as GoldenStateSnapshot["progress"] }
      : snapshotFromBackupRows(backup.data, currentState);
  const tombstones = new Set(
    dual ? (await dual.personal.list("byos_tombstones")).map((row) => row.entity_ref) : [],
  );
  const tombstoned = new Set(currentState.tombstonedMarkIds ?? []);
  const nextBooks = [...currentState.books];
  const existing = new Map(nextBooks.map((b) => [b.id, b]));
  const personalBookIds = new Set(
    nextBooks
      .filter(isPersonalBook)
      .map((b) => b.id)
      .filter((id) => !tombstones.has(entity("local_books", { id }))),
  );
  for (const book of (parsed.personalBooks ?? []).filter(isPersonalBook).map(restoreStoredBook)) {
    if (tombstones.has(entity("local_books", { id: book.id }))) continue;
    const local = existing.get(book.id);
    if (local) {
      if (local.stableIdentity !== book.stableIdentity) personalBookIds.delete(book.id);
      continue;
    }
    existing.set(book.id, book);
    personalBookIds.add(book.id);
    nextBooks.push(book);
  }
  const progress = { ...currentState.progress };
  for (const [id, incoming] of Object.entries(parsed.progress)) {
    if (personalBookIds.has(id) && (!progress[id] || incoming.updatedAt >= progress[id].updatedAt))
      progress[id] = incoming;
  }
  const conflicts: BackupImportConflict[] = [];
  const nextMarks = [...currentState.marks];
  let inserted = 0;
  for (const m of parsed.marks) {
    if (
      !personalBookIds.has(m.bookId) ||
      tombstoned.has(m.id) ||
      tombstones.has(entity("marks", { id: m.id }))
    )
      continue;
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
    if (
      !personalBookIds.has(bookId) ||
      typeof incomingMemo !== "string" ||
      tombstones.has(entity("marks", { id: `memo:${bookId}` }))
    )
      continue;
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
  return {
    inserted,
    conflicts,
    mergedState: {
      ...currentState,
      books: nextBooks,
      progress,
      marks: nextMarks,
      memos: nextMemos,
      prefs: restoreReaderPreferences(
        currentState.prefs,
        parsed.prefs,
        personalBookIds,
        tombstones,
      ),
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
class UnavailableEnrollment extends Error {}
export async function runCoReadingBookSync(options: {
  readonly accountScope: string;
  readonly deviceToken: string;
  readonly bookId: string;
  readonly bookSlug: string;
  readonly source: ReadingSource;
}): Promise<{ readonly status: "synced" | "purged" | "no_native_store" }> {
  const check = guardAccount(options.accountScope);
  const dual = await ensureDualStore();
  check();
  if (!dual) return { status: "no_native_store" };
  const accountStore = await dual.account(options.accountScope);
  check();
  const authenticated = guardedClient(options.accountScope, options.deviceToken);
  const client = {
    ...authenticated,
    post: async (...args: Parameters<typeof authenticated.post>) => {
      const response = await authenticated.post(...args);
      // The changes endpoint also returns 404 for an inaccessible book. Only
      // the manifest endpoint distinguishes a takedown from missing enrollment.
      if (args[0] === "reading/sync" && response.status === 404) {
        const manifest = await authenticated.post("reading/book", { bookSlug: options.bookSlug });
        if (manifest.status === 410) return manifest;
        throw new UnavailableEnrollment();
      }
      return response;
    },
  };
  const files = createNativeBookFiles(options.accountScope);
  await syncReadingBook(
    accountStore,
    client,
    files,
    { bookId: options.bookId, bookSlug: options.bookSlug },
    options.source,
  );
  check();
  const remaining = await accountStore.list("local_books", { id: options.bookId });
  check();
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
 * from `POST /api/mobile/reading/book` on every full sync,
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
  const check = guardAccount(accountScope);
  if (state.accountScope && state.accountScope !== accountScope)
    throw Error("Account partition mismatch");
  const client = guardedClient(accountScope, deviceToken);
  const targets: { id: string; slug: string }[] = state.books
    .filter((b) => b.sourceKind === "reading_book" && (!targetBookId || b.id === targetBookId))
    .map((b) => ({
      id: b.id,
      slug: (b.remoteRef ?? b.stableIdentity).replace(/^reading:/, ""),
    }));

  // Downloads may have committed since the last React snapshot.
  if (!targetBookId) {
    const dual = await ensureDualStore();
    check();
    if (dual) {
      const partition = await dual.account(accountScope);
      check();
      const rows = await partition.list("local_books", { source_kind: "reading_book" });
      check();
      const known = new Set(targets.map((t) => t.id));
      for (const row of rows)
        if (!known.has(row.id)) {
          targets.push({
            id: row.id,
            slug: (row.remote_ref ?? row.stable_identity).replace(/^reading:/, ""),
          });
        }
    }
  }
  if (!targetBookId || targets.length === 0) {
    const listRes = await client.post("reading/book", {}).catch(() => null);
    check();
    if (listRes?.ok) {
      const payload = await listRes.json().catch(() => null);
      check();
      const localIds = new Set(targets.map((t) => t.id));
      const localSlugs = new Set(targets.map((t) => t.slug));
      for (const b of Array.isArray(payload?.books) ? payload.books : []) {
        if (
          typeof b?.id !== "string" ||
          !b.id ||
          typeof b.slug !== "string" ||
          !b.slug ||
          localSlugs.has(b.slug)
        )
          continue;
        if (localIds.has(b.id)) {
          const match = targets.find((t) => t.id === b.id);
          if (match) match.slug = b.slug;
          localSlugs.add(b.slug);
          continue;
        }
        if (targetBookId && targetBookId !== b.id && targetBookId !== "reading:" + b.slug) continue;
        targets.push({ id: b.id, slug: b.slug });
        localIds.add(b.id);
        localSlugs.add(b.slug);
      }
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
        const payload = (await res.json()) as {
          html: string;
          version?: number;
          sharedBubbles?: readonly SharedChapterBubble[];
        };
        if (Array.isArray(payload.sharedBubbles)) {
          const dual = await ensureDualStore();
          if (dual) {
            const acct = await dual.account(accountScope);
            await acct
              .put("remote_cache", {
                kind: "shared_bubbles",
                remote_ref: `${target.id}:${ref}`,
                root_ref: target.id,
                revision: payload.version ?? 1,
                payload_json: JSON.stringify(payload.sharedBubbles),
                validated_at: Date.now(),
              })
              .catch(() => {});
          }
        }
        return payload;
      },
    };
    const outcome = await runCoReadingBookSync({
      accountScope,
      deviceToken,
      bookId: target.id,
      bookSlug,
      source,
    }).catch((error) => {
      check();
      if (error instanceof UnavailableEnrollment) return null;
      throw error;
    });
    check();
    if (!outcome) continue;
    if (outcome.status === "synced") synced += 1;
    if (outcome.status === "purged") purged += 1;
  }
  const hydratedBooks =
    synced > 0 || purged > 0
      ? await hydrateAccountBooksFromPartition(accountScope, state.books)
      : undefined;
  check();
  return { synced, purged, ...(hydratedBooks ? { hydratedBooks } : {}) };
}

function isChapterImage(assetPath: string, mimeType: string) {
  return (
    /^epub-\d+-\d+\.(?:png|jpg|webp|avif|gif|svg)$/.test(assetPath) &&
    assetPath.endsWith("." + imageExtension(mimeType))
  );
}

/** Stored chapters are HTML fragments (including HTML void tags), not XHTML documents. */
function sanitizeStoredHtml(source: string, images: BookChapter["images"] = []) {
  if (!source || typeof document === "undefined") return "";
  const raw = cleanDocument();
  const template = raw.createElement("template");
  template.innerHTML = source;
  raw.body.append(template.content);
  // The sanitizer prefixes IDs. Keep them stable across repeated snapshot loads.
  for (const el of raw.body.querySelectorAll('[id^="ps-"]')) el.id = el.id.slice(3);

  const paths = new Set(images.map(({ assetPath }) => assetPath));
  const clean = sanitizeChapter(raw, (path) => (paths.has(path) ? "blob:" + path : undefined));
  // Only the book's validated local handles survive. Resolve them at display time.
  for (const img of clean.images) img.setAttribute("src", img.getAttribute("src")!.slice(5));
  return clean.body.innerHTML;
}

function restoreStoredBook(book: StoredBook): StoredBook {
  if (typeof book?.id !== "string" || !book.id || !Array.isArray(book.chapters))
    throw new Error("书目格式无效");
  const chapters = book.chapters.map((chapter: BookChapter) => {
    if (
      !Array.isArray(chapter?.paragraphs) ||
      (chapter.images !== undefined &&
        (!Array.isArray(chapter.images) ||
          chapter.images.some(({ assetPath, mimeType }) => !isChapterImage(assetPath, mimeType))))
    )
      throw new Error("章节格式无效");
    if (chapter.sanitizedHtml === undefined) return chapter;
    if (typeof chapter.sanitizedHtml !== "string") throw new Error("章节内容无效");
    return {
      ...chapter,
      sanitizedHtml: sanitizeStoredHtml(chapter.sanitizedHtml, chapter.images),
    };
  });
  return { ...book, chapters };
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
  const check = guardAccount(accountScope);
  const dual = await ensureDualStore();
  check();
  if (!dual) return existingBooks;
  const accountStore = await dual.account(accountScope);
  check();
  const [booksRows, spineRows, assetRows, sharedBubbleRows, legacyHtmlRows] = await Promise.all([
    accountStore.list("local_books"),
    accountStore.list("spine_items"),
    accountStore.list("assets", { kind: "chapter_html" }),
    accountStore.list("remote_cache", { kind: "shared_bubbles" }),
    accountStore.list("remote_cache", { kind: "legacy_html" }),
  ]);
  check();
  const sharedByRef = new Map<string, readonly SharedChapterBubble[]>();
  for (const row of sharedBubbleRows) {
    try {
      const parsed = JSON.parse(row.payload_json);
      if (Array.isArray(parsed)) {
        sharedByRef.set(row.remote_ref, parsed as SharedChapterBubble[]);
      }
    } catch {
      // Ignore malformed bubble cache row
    }
  }
  const legacyHtmlByRef = new Map<string, string>();
  for (const row of legacyHtmlRows) {
    try {
      const parsed = JSON.parse(row.payload_json) as { html?: unknown };
      if (typeof parsed?.html === "string" && parsed.html.trim()) {
        legacyHtmlByRef.set(row.remote_ref, parsed.html);
      }
    } catch {
      // Ignore malformed legacy html cache row
    }
  }
  const spineByBook = new Map<string, typeof spineRows>();
  for (const s of spineRows) {
    const list = spineByBook.get(s.book_id) ?? [];
    list.push(s);
    spineByBook.set(s.book_id, list);
  }
  const assetById = new Map(assetRows.map((a) => [a.id, a]));
  const files = createNativeBookFiles(accountScope);

  const buildChapters = async (
    bookId: string,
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
      const cached = asset?.relative_path
        ? await files.read(asset.relative_path).catch(() => null)
        : legacyHtmlByRef.get(s.id);
      check();
      const source = typeof cached === "string" && cached.trim() ? cached : undefined;
      const sanitizedHtml = sanitizeStoredHtml(source ?? matchedPrior?.sanitizedHtml ?? "");
      if (source) {
        paragraphs = htmlToParagraphs(typeof document === "undefined" ? source : sanitizedHtml);
      }
      const cachedShared = sharedByRef.has(`${bookId}:${s.href}`)
        ? sharedByRef.get(`${bookId}:${s.href}`)
        : sharedByRef.has(`${bookId}:${idx + 1}`)
          ? sharedByRef.get(`${bookId}:${idx + 1}`)
          : matchedPrior?.sharedAnnotations;
      chapters.push({
        id: s.href,
        ordinalLabel: matchedPrior?.ordinalLabel ?? `CHAPTER ${String(idx + 1).padStart(2, "0")}`,
        title: s.title ?? matchedPrior?.title ?? `第 ${idx + 1} 章`,
        ...(matchedPrior?.epigraph ? { epigraph: matchedPrior.epigraph } : {}),
        ...(sanitizedHtml ? { sanitizedHtml } : {}),
        paragraphs,
        footnotes: matchedPrior?.footnotes ?? [],
        ...(cachedShared && cachedShared.length > 0 ? { sharedAnnotations: cachedShared } : {}),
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
    const chapters =
      items.length > 0 ? await buildChapters(b.id, items, b.chapters) : [...b.chapters];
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
    const chapters = await buildChapters(row.id, items, []);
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
  check();
  return updated;
}

export async function loadAccountCircleFeed(
  accountScope: string | null,
  bearer?: string | null,
): Promise<readonly CircleItem[]> {
  if (!accountScope) return [];
  const check = guardAccount(accountScope);
  const dual = await ensureDualStore();
  check();
  if (!dual) {
    if (!bearer || globalThis.navigator?.onLine === false) return [];
    const res = await guardedClient(accountScope, bearer)
      .feed()
      .catch(() => null);
    check();
    if (!res?.ok) return [];
    const page = (await res.json().catch(() => null)) as { items?: CircleItem[] } | null;
    check();
    return Array.isArray(page?.items) ? page.items : [];
  }
  const acct = await dual.account(accountScope);
  check();
  if (bearer && globalThis.navigator?.onLine !== false) {
    const client = guardedClient(accountScope, bearer);
    await fetchCirclePage(acct, client).catch(() => null);
    check();
    // Validate cached circle refs against server so revoked/withdrawn bubbles/excerpts are immediately purged
    const validated = await validateCircleCache(acct, client).catch(() => null);
    check();
    if (validated) return validated;
  }
  const items = await readCircleCache(acct).catch(() => []);
  check();
  return items;
}

const LEGACY_BYOS_VAULT_ID = "powlshaw-personal";
function byosVaultId(provider: Provider): string {
  return `${LEGACY_BYOS_VAULT_ID}-${provider}`;
}
export let byosConnectionGeneration = 0;
let connectedProvider: Provider | null | undefined;
let currentEngine: ByosEngine | undefined;
let credentialQueue = Promise.resolve();
function guardByos(generation = byosConnectionGeneration) {
  const check = () => {
    if (generation !== byosConnectionGeneration) throw Error("BYOS connection changed");
  };
  check();
  return check;
}
export function connectByos(provider: Provider) {
  connectedProvider = provider;
  currentEngine = undefined;
  return ++byosConnectionGeneration;
}
function queueCredential(write: () => Promise<void>) {
  const task = credentialQueue.then(write);
  credentialQueue = task.catch(() => {});
  return task;
}
export function disconnectByos(provider = connectedProvider) {
  ++byosConnectionGeneration;
  connectedProvider = null;
  currentEngine = undefined;
  if (!provider || !hasNativeSqlite()) return Promise.resolve();
  return queueCredential(async () => {
    const { SecureStorage } = await import("@aparajita/capacitor-secure-storage");
    await SecureStorage.remove("byos_refresh_" + provider);
  });
}
export function persistByosRefreshToken(provider: Provider, token: string, generation: number) {
  return queueCredential(async () => {
    const { SecureStorage } = await import("@aparajita/capacitor-secure-storage");
    const check = guardByos(generation);
    if (connectedProvider !== provider) throw Error("BYOS disconnected");
    await SecureStorage.set("byos_refresh_" + provider, token);
    check();
  });
}
function guardedTransport(cloud: CloudTransport, check: () => void): CloudTransport {
  async function call<T>(fn: () => Promise<T>) {
    check();
    const value = await fn();
    check();
    return value;
  }
  return {
    read: (...args) => call(() => cloud.read(...args)),
    list: (...args) => call(() => cloud.list(...args)),
    write: (...args) => call(() => cloud.write(...args)),
    async begin(...args) {
      const upload = await call(() => cloud.begin(...args));
      return {
        status: () => call(() => upload.status()),
        send: (...a) => call(() => upload.send(...a)),
      };
    },
  };
}

async function downloadContent(
  engine: ByosEngine,
  store: StoragePartition,
  bookId: string,
  check: () => void,
) {
  const [row] = await store.list("local_books", { id: bookId });
  check();
  if (!row || row.local_file_released) return null;
  const data = await engine.downloadBook(bookId);
  check();
  if (!data) return null;
  const [ext] = await store.list("preferences", {
    target_kind: "book",
    target_id: bookId,
    key: "source_extension",
  });
  check();
  const extension = ext
    ? JSON.parse(ext.value_json)
    : row.format === "固定版式"
      ? "epub"
      : row.format.toLowerCase();
  const encoding = row.txt_encoding as StoredBook["txtEncoding"];
  const book = await importStagedBookSource(
    { size: data.length, read: async (offset, n) => data.subarray(offset, offset + n) },
    row.title + "." + extension,
    undefined,
    { id: bookId, check, ...(encoding ? { encoding } : {}) },
  );
  check();
  const [live] = await store.list("local_books", { id: bookId });
  check();
  if (!live || live.local_file_released || live.stable_identity !== row.stable_identity)
    return null;
  return {
    ...book,
    author: live.author ?? book.author,
    title: live.title,
    contentRevision: live.content_revision,
    lastOpenedAt: live.last_opened_at ?? live.created_at,
  };
}
export async function downloadByosBookContent(bookId: string) {
  const check = guardByos();
  const dual = await ensureDualStore();
  check();
  if (!dual || !currentEngine) throw Error("请先连接并同步个人云盘");
  return downloadContent(currentEngine, dual.personal, bookId, check);
}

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
  const vaults = new Set<string>([
    byosVaultId("gdrive"),
    byosVaultId("onedrive"),
    LEGACY_BYOS_VAULT_ID,
  ]);
  if (connectedProvider) vaults.add(byosVaultId(connectedProvider));
  for (const vaultId of vaults) {
    const engine = new ByosEngine(dual.personal, offlineTransport, vaultId, deviceId);
    await engine.remove("marks", { id: markId });
  }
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
  if (connectedProvider === undefined) connectByos(provider);
  if (connectedProvider !== provider) throw Error("BYOS disconnected");
  const generation = byosConnectionGeneration;
  const check = guardByos(generation);
  const dual = await ensureDualStore();
  check();
  if (!dual) throw new Error("个人云盘同步需要在原生 SQLite 环境下执行");
  const adapter = oauth(provider);
  if (!adapter.ok) throw new Error(`尚未配置 ${adapter.envKey}`);
  const tokens = await adapter.refresh(refreshToken);
  check();
  if (tokens.refresh_token)
    await persistByosRefreshToken(provider, tokens.refresh_token, generation);
  check();
  await mirrorPersonalPartition(dual.personal, currentState);
  check();
  const accessToken = async () => {
    check();
    return tokens.access_token;
  };
  const vaultId = byosVaultId(provider);
  const cloud =
    provider === "gdrive"
      ? new GoogleDriveClient(accessToken, dual.personal, vaultId)
      : new OneDriveClient(accessToken);
  const deviceId = await getOrCreateByosDeviceId();
  check();
  const engine = new ByosEngine(dual.personal, guardedTransport(cloud, check), vaultId, deviceId);
  const prefStream = "golden_prefs:" + vaultId + ":" + deviceId;
  const [published] = await dual.personal.list("sync_cursors", {
    channel: "byos",
    stream_ref: prefStream,
  });
  const [localPrefs] = await dual.personal.list("preferences", {
    target_kind: "global",
    target_id: "reader",
    key: "golden_prefs",
  });
  check();
  if (localPrefs && (!published || localPrefs.revision !== published.seq))
    await engine.save("preferences", localPrefs);
  check();
  await engine.pull();
  check();

  // Propagate both new personal mark deletions AND any legacy tombstones whose operation_id was
  // never recorded in `applied_operations` (so remote clouds never retain deleted marks!).
  const [tombstoneRows, legacyTombstones, appliedOpRows] = await Promise.all([
    dual.personal.list("byos_tombstones", { vault_id: vaultId }),
    dual.personal.list("byos_tombstones", { vault_id: LEGACY_BYOS_VAULT_ID }),
    dual.personal.list("applied_operations", { channel: "byos" }),
  ]);
  check();
  const combinedTombstones = [...tombstoneRows, ...legacyTombstones];
  const appliedOpIds = new Set(appliedOpRows.map((op) => op.operation_id));
  const propagatedRefs = new Set<string>();
  const existingTombstones = new Set<string>();
  for (const t of combinedTombstones) {
    existingTombstones.add(t.entity_ref);
    if (t.vault_id === vaultId && appliedOpIds.has(t.operation_id)) {
      propagatedRefs.add(t.entity_ref);
    }
  }
  for (const t of combinedTombstones) {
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
      check();
      await engine.remove(parsed[0], parsed[1]);
      propagatedRefs.add(t.entity_ref);
    }
  }
  for (const markId of currentState.tombstonedMarkIds ?? []) {
    const ref = entity("marks", { id: markId });
    if (!propagatedRefs.has(ref)) {
      check();
      await engine.remove("marks", { id: markId });
      existingTombstones.add(ref);
      propagatedRefs.add(ref);
    }
  }

  // Stage local personal rows modified since the last BYOS publish for THIS destination vault
  const [writerRow] = await dual.personal.list("byos_devices", {
    vault_id: vaultId,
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
    check();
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
      check();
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
      check();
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
    if (row.key === "hide_shared_bubbles") {
      check();
      await engine.save("preferences", row);
    }
  }
  // Scope uploaded-content availability strictly to THIS destination vault (`P1-9`)
  const sources = new Set<string>();
  for (const p of prefsRows) {
    if (p.key !== "byos_source" || p.target_kind !== "book") continue;
    try {
      const parsed = JSON.parse(p.value_json) as { vaultId?: string };
      if (parsed.vaultId === vaultId) {
        sources.add(p.target_id);
      }
    } catch {
      // Ignore malformed byos_source row
    }
  }
  const downloaded = new Map<string, StoredBook>();
  for (const row of booksRows) {
    check();
    if (!liveBookIds.has(row.id) || row.local_file_released) continue;
    const book = currentState.books.find((b) => isPersonalBook(b) && b.id === row.id);
    if (sources.has(row.id)) {
      if (!book?.sourceSize || book.localFileReleased) {
        const restored = await downloadContent(engine, dual.personal, row.id, check);
        if (restored) downloaded.set(row.id, restored);
      }
    } else if (book?.sourceSize && !book.localFileReleased) {
      const data = await storedBookSource(row.id, book.sourceSize).read(0, book.sourceSize);
      check();
      if (book.sourceExtension)
        await engine.save("preferences", {
          target_kind: "book",
          target_id: row.id,
          key: "source_extension",
          value_json: JSON.stringify(book.sourceExtension),
        });
      check();
      await engine.uploadBook(
        row.id,
        new Uint8Array(data.buffer as ArrayBuffer, data.byteOffset, data.byteLength),
      );
    }
  }
  check();
  await engine.push();
  check();
  const prefRevision = prefsRows.find(
    (r) => r.key === "golden_prefs" && r.target_kind === "global",
  )?.revision;
  if (prefRevision)
    await dual.personal.put("sync_cursors", {
      channel: "byos",
      stream_ref: prefStream,
      epoch: 1,
      seq: prefRevision,
    });
  check();

  const [pending, openConflicts, mergedState] = await Promise.all([
    dual.personal.list("sync_outbox", { channel: "byos", state: "pending" }),
    dual.personal.list("sync_conflicts", { state: "open" }),
    mergePersonalPartitionIntoState(dual.personal, currentState, true),
  ]);
  check();
  currentEngine = engine;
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
    mergedState: {
      ...mergedState,
      books: mergedState.books.map((b) => (isPersonalBook(b) ? (downloaded.get(b.id) ?? b) : b)),
    },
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
  const check = guardByos();
  const dual = await ensureDualStore();
  check();
  if (!dual) {
    if (hasNativeSqlite()) throw new Error("本地个人数据库未就绪，冲突合并未能保存");
    return {};
  }
  const byosConflictMatch = /^byos:([a-zA-Z0-9_-]{1,128}):/.exec(options.conflictId);
  if (byosConflictMatch?.[1]) {
    const conflictVaultId = byosConflictMatch[1];
    const deviceId = await getOrCreateByosDeviceId();
    const offlineTransport = {
      list: async () => [],
      read: async () => null,
      write: async () => {},
      begin: async () => {
        throw new Error("Offline resolution");
      },
    };
    const engine = new ByosEngine(dual.personal, offlineTransport, conflictVaultId, deviceId);
    check();
    await engine.resolve(options.conflictId, options.resolution);
    check();
    if (!options.currentState) return {};
    const mergedState = await mergePersonalPartitionIntoState(
      dual.personal,
      options.currentState,
      true,
    );
    check();
    return { mergedState };
  }
  if (options.entityKind === "other") {
    await context(dual.personal).run((ctx) =>
      ctx.db.transaction(async () => {
        if (options.conflictId.startsWith("byos:")) {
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
      if (options.conflictId.startsWith("byos:")) {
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
              id: crypto.randomUUID(),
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
  return options.currentState
    ? {
        mergedState: await mergePersonalPartitionIntoState(
          dual.personal,
          options.currentState,
          true,
        ),
      }
    : {};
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
      await ctx.db.exec(
        `INSERT INTO preferences(scope_key,target_kind,target_id,key,value_json)
        VALUES('device','global','reader','golden_prefs',?)
        ON CONFLICT(scope_key,target_kind,target_id,key) DO UPDATE SET
        value_json=excluded.value_json, revision=preferences.revision+1
        WHERE preferences.value_json<>excluded.value_json`,
        JSON.stringify({ ...state.prefs, hideSharedBubblesByBook: personalHidePrefs }),
      );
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

export async function mirrorAccountPartition(
  accountStore: StoragePartition,
  state: GoldenStateSnapshot,
): Promise<void> {
  const personalBookIds = new Set(state.books.filter(isPersonalBook).map((b) => b.id));
  if (!state.accountScope || accountStore.scope !== "acct:" + state.accountScope)
    throw Error("Account partition mismatch");
  const revoked = new Set([
    ...(state.revokedBookIds ?? []),
    ...(revocationFence.get(state.accountScope) ?? []),
  ]);
  const accountBooks = state.books.filter((b) => !isPersonalBook(b) && !revoked.has(b.id));
  const accountBookIds = new Set(accountBooks.map((b) => b.id));
  const accountReadingDays = filterReadingDays(state.readingDays, accountBookIds);
  await context(accountStore).run((ctx) =>
    ctx.db.transaction(async () => {
      const kept = new Set<string>();
      const deleted = new Set(state.deletedAccountMarkIds);
      const persisted = await ctx.db.query<{
        id: string;
        book_id: string | null;
        kind: string;
        anchor_state: string;
      }>(
        "SELECT id,book_id,kind,anchor_state FROM marks WHERE scope_key=? AND kind IN ('note','highlight','book_note','bookmark')",
        ctx.scope,
      );
      const detached = new Set(
        persisted.filter((m) => !m.book_id || m.anchor_state === "detached").map((m) => m.id),
      );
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
        if (!prog) {
          // A removed progress entry can still have an older embedded bookmark list.
          // Keep its last position and clear only the redundant bookmark projection.
          const [prior] = await ctx.db.query<{ current_locator: string | null }>(
            "SELECT current_locator FROM reading_progress WHERE book_id=?",
            b.id,
          );
          if (prior?.current_locator) {
            let locator: Partial<BookProgress> | null = null;
            try {
              locator = JSON.parse(prior.current_locator);
            } catch {
              /* Legacy opaque locator. */
            }
            if (locator?.bookmarkedChapters?.length)
              await ctx.db.exec(
                "UPDATE reading_progress SET current_locator=? WHERE book_id=?",
                JSON.stringify({ ...locator, bookmarkedChapters: [] }),
                b.id,
              );
          }
          continue;
        }
        const bookmarkedChapters = [...new Set(prog.bookmarkedChapters)].filter(
          (i) => !deleted.has("bookmark:" + b.id + ":" + i),
        );
        await ctx.put("reading_progress", {
          book_id: b.id,
          current_locator: JSON.stringify({ ...prog, bookmarkedChapters }),
          updated_at: prog.updatedAt,
        });
        for (const chapterIndex of bookmarkedChapters) {
          const id = "bookmark:" + b.id + ":" + chapterIndex;
          kept.add(id);
          await ctx.put("marks", {
            id,
            book_id: b.id,
            kind: "bookmark",
            locator_json: JSON.stringify({ chapterIndex }),
            updated_at: prog.updatedAt,
          });
        }
      }
      for (const m of state.marks) {
        if (personalBookIds.has(m.bookId) || deleted.has(m.id)) continue;
        const isLiveBook =
          accountBookIds.has(m.bookId) && !detached.has(m.id) && m.anchorState !== "detached";
        kept.add(m.id);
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
        const id = "memo:" + bookId;
        if (personalBookIds.has(bookId) || deleted.has(id)) continue;
        const isLiveBook = accountBookIds.has(bookId) && !detached.has(id);
        if (!memo.trim()) continue;
        kept.add(id);
        await ctx.put("marks", {
          id: `memo:${bookId}`,
          book_id: isLiveBook ? bookId : null,
          kind: "book_note",
          anchor_state: isLiveBook ? "anchored" : "detached",
          quote: null,
          locator_json: null,
          note: memo,
          updated_at: Date.now(),
        });
      }
      for (const row of persisted) {
        if (
          deleted.has(row.id) ||
          (!kept.has(row.id) &&
            row.book_id &&
            accountBookIds.has(row.book_id) &&
            !detached.has(row.id))
        ) {
          await ctx.db.exec("DELETE FROM marks WHERE scope_key=? AND id=?", ctx.scope, row.id);
        }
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
          revokedBookIds: [...revoked],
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
  if (activeScope !== accountScope) beginAccountSession(accountScope);
  const check = guardAccount(accountScope);
  const dual = await ensureDualStore();
  check();
  if (hasNativeSqlite() && !dual) throw Error("本地账号数据库未就绪");
  if (dual) {
    const accountStore = await dual.account(accountScope);
    check();
    const [hydratedBooks, progressRows, marksRows, prefsRows, purges] = await Promise.all([
      hydrateAccountBooksFromPartition(accountScope, []),
      accountStore.list("reading_progress"),
      accountStore.list("marks"),
      accountStore.list("preferences"),
      accountStore.list("jobs", { kind: "purge_book", phase: "completed" }),
    ]);
    check();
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
      marks.push(storedMark(row));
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
      revokedBookIds: [
        ...new Set([
          ...revokedBookIds,
          ...purges.map((p) => p.root_ref).filter((id) => !accountBookIds.has(id)),
        ]),
      ],
      ownedAuthorSlugs,
    };
  }
  try {
    const raw = window.localStorage.getItem(`${ACCOUNT_BROWSER_STATE_PREFIX}${accountScope}`);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AccountPartitionState>;
      const books = Array.isArray(parsed.books) ? parsed.books.map(restoreStoredBook) : [];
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
  if (activeScope !== nextAccountScope) beginAccountSession(nextAccountScope);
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
    deletedAccountMarkIds: [],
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
  if (accountScope && hasNativeSqlite() && !dual)
    throw Error("本地数据库未就绪，无法清理已下架书籍");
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
        parsed.books?.map(restoreStoredBook) ?? personalSeedBooks,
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
    const books = parsed.books?.map(restoreStoredBook) ?? seed.books;
    const personalBooks = books.filter(isPersonalBook);
    const personalBookIds = new Set(personalBooks.map((b) => b.id));
    const basePersonal: GoldenStateSnapshot = {
      storageBackend: "browser-localstorage",
      revision: typeof parsed.revision === "number" ? parsed.revision : 1,
      accountScope: parsed.accountScope ?? null,
      revokedBookIds: [],
      ownedAuthorSlugs: [],
      tombstonedMarkIds: parsed.tombstonedMarkIds ?? [],
      books: parsed.accountScope ? personalBooks : books,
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
  const stripEphemeralComicUrls = (books: readonly StoredBook[]) =>
    books.map((b) =>
      b.comicPages
        ? {
            ...b,
            comicPages: b.comicPages.map((p) =>
              p.src.startsWith("blob:") ? { ...p, src: p.assetPath ?? p.assetId } : p,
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
    if (!dual) throw Error("本地数据库未就绪，写入失败");
    await mirrorPersonalPartition(dual.personal, state);
    const scope = state.accountScope ?? null;
    if (scope) {
      const accountStore = await dual.account(scope);
      await mirrorAccountPartition(accountStore, state);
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
export let lastAccountPersistenceError: string | null = null;
export async function saveGoldenState(state: GoldenStateSnapshot) {
  try {
    await writeSnapshotAtomic(state);
    if (state.accountScope) lastAccountPersistenceError = null;
    return { ok: true as const };
  } catch (err) {
    const error = err instanceof Error ? err.message : "本地写入失败";
    if (state.accountScope) lastAccountPersistenceError = error;
    return { ok: false as const, error };
  }
}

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
        const saved = await saveGoldenState(inFlight);
        if (!saved.ok) throw Error(saved.error);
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

export function importLocalBookFile(file: File, onProgress?: (percent: number) => void) {
  return importStagedBookSource(fileToByteSource(file), file.name, onProgress);
}

function imageExtension(mime: string) {
  const ext: Record<string, string> = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/gif": "gif",
    "image/webp": "webp",
    "image/avif": "avif",
    "image/svg+xml": "svg",
  };
  if (!ext[mime]) throw Error("Unsupported book image type");
  return ext[mime];
}

/** Native ReaderHost resolves relative paths within the book directory.
 * Browser previews keep temporary object URLs only for the mounted chapter. */
export async function resolveEpubChapterHtml(
  book: StoredBook,
  chapter: BookChapter,
  partition: Partition = personalPartition,
) {
  let sanitizedHtml = chapter.sanitizedHtml ?? "";
  const urls: string[] = [];
  const dispose = () => {
    for (const url of urls.splice(0)) URL.revokeObjectURL(url);
  };
  try {
    for (const { assetPath, mimeType } of chapter.images ?? []) {
      if (!isChapterImage(assetPath, mimeType)) throw Error("Invalid chapter image");
      const bytes = await loadAsset({ ...partition, bookId: book.id, path: assetPath, mimeType });
      const url = URL.createObjectURL(new Blob([bytes], { type: mimeType }));
      urls.push(url);
      sanitizedHtml = sanitizedHtml.replaceAll('src="' + assetPath + '"', 'src="' + url + '"');
    }
    return { sanitizedHtml, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}

export async function resolveComicPageUrls(
  book: StoredBook,
  partition: Partition = personalPartition,
) {
  const pages: ComicPage[] = [];
  const urls: string[] = [];
  const dispose = () => {
    for (const url of urls.splice(0)) URL.revokeObjectURL(url);
  };
  try {
    for (const page of book.comicPages ?? []) {
      if (!page.assetPath || !page.mimeType) {
        if (!page.src || page.src.startsWith("blob:")) throw Error("漫画图片缺失，请重新导入");
        pages.push(page);
        continue;
      }
      const bytes = await loadAsset(
        {
          ...partition,
          bookId: book.id,
          path: page.assetPath,
          mimeType: page.mimeType,
        },
        page.byteLength,
      );
      const src = URL.createObjectURL(new Blob([bytes], { type: page.mimeType }));
      urls.push(src);
      pages.push({ ...page, src });
    }
    return { pages, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}

export async function importStagedBookSource(
  source: ByteSource,
  fileName: string,
  onProgress?: (percent: number) => void,
  restored?: { id: string; check: () => void; encoding?: StoredBook["txtEncoding"] },
): Promise<StoredBook> {
  const result = await importBook(source, fileName, {
    ...(restored?.encoding ? { encoding: restored.encoding } : {}),
    onProgress: (ev) => onProgress?.(Math.min(88, ev.percent)),
  });
  const bookId = restored?.id ?? `local_${result.stableIdentity.slice(7, 19)}`;
  const stableIdentity = result.stableIdentity;
  const finish = async (book: StoredBook): Promise<StoredBook> => {
    restored?.check();
    await storeBookSource(source, bookId, personalPartition, restored?.check);
    restored?.check();
    onProgress?.(100);
    return {
      ...book,
      sourceSize: source.size,
      sourcePath: rawPath,
      sourceExtension: fileName.split(".").pop()!.toLowerCase(),
    };
  };
  const cleanTitle = fileName.replace(/\.[^.]+$/, "").trim() || "未命名书籍";
  if (result.format === "epub") {
    try {
      const chapters: BookChapter[] = [];
      const epub = result.book;
      const total = epub.sections.length;
      for (let i = 0; i < total; i += 1) {
        const ch = await epub.chapter(i);
        try {
          const heading =
            ch.doc.querySelector("h1, h2, h3")?.textContent?.trim() || `第 ${i + 1} 章`;
          const blockEls = Array.from(
            ch.doc.querySelectorAll("h1,h2,h3,h4,h5,h6,p,blockquote,li,pre,figcaption"),
          );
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

          const images: { assetPath: string; mimeType: string }[] = [];
          for (const img of Array.from(ch.doc.querySelectorAll("img[src]"))) {
            const url = img.getAttribute("src");
            if (!url?.startsWith("blob:")) throw Error("Invalid sanitized EPUB asset");
            const response = await fetch(url);
            if (!response.ok) throw Error("Missing EPUB asset");
            const blob = await response.blob();
            const mimeType = blob.type;
            const assetPath = "epub-" + i + "-" + images.length + "." + imageExtension(mimeType);
            restored?.check();
            await storeAsset(
              { ...personalPartition, bookId, path: assetPath, mimeType },
              new Uint8Array(await blob.arrayBuffer()),
            );
            img.setAttribute("src", assetPath);
            images.push({ assetPath, mimeType });
          }
          chapters.push({
            sanitizedHtml: ch.doc.body.innerHTML,
            isFixedLayout: ch.fixed,
            images,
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
      return finish({
        id: bookId,
        stableIdentity: result.stableIdentity,
        title:
          (typeof result.book.metadata?.title === "string" && result.book.metadata.title) ||
          cleanTitle,
        author: "本地导入",
        sourceKind: "local",
        format: chapters.some((c) => c.isFixedLayout) ? "固定版式" : "EPUB",
        progressPct: 0,
        progressLabel: "未读",
        chapterTitle: chapters[0]?.title ?? "第一章",
        lastOpenedAt: Date.now(),
        chapters,
      });
    } finally {
      result.book.destroy();
    }
  }
  if (result.format === "cbz") {
    try {
      const comicPages: ComicPage[] = [];
      for (let i = 0; i < result.pages.length; i++) {
        const { blob, width, height, sourceOrdinal } = await result.page(i);
        const mimeType = blob.type;
        const assetPath = "comic-p" + i + "." + imageExtension(mimeType);
        restored?.check();
        await storeAsset(
          { ...personalPartition, bookId, path: assetPath, mimeType },
          new Uint8Array(await blob.arrayBuffer()),
        );
        comicPages.push({
          assetId: "page-" + i,
          sourceOrdinal,
          label: "第 " + (i + 1) + " 页",
          src: assetPath,
          assetPath,
          mimeType,
          byteLength: blob.size,
          width,
          height,
        });
      }
      return finish({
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
        comicPages,
        chapters: [
          {
            id: "comic-root",
            ordinalLabel: "COMIC",
            title: cleanTitle,
            paragraphs: [],
            footnotes: [],
          },
        ],
      });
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
    return finish({
      id: bookId,
      stableIdentity: result.stableIdentity,
      title: cleanTitle,
      author: "本地文本",
      sourceKind: "local",
      format: "TXT",
      txtEncoding: result.encoding,
      progressPct: 0,
      progressLabel: "未读",
      chapterTitle: chapters[0]?.title ?? "正文",
      lastOpenedAt: Date.now(),
      chapters,
    });
  }
  if (result.format === "md") {
    const chapters: BookChapter[] = [];
    let currentTitle = cleanTitle;
    let currentParas: string[] = [];

    for await (const doc of result.pages()) {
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

    return finish({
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
    });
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
  return finish({
    id: bookId,
    stableIdentity: result.stableIdentity,
    title: cleanTitle,
    author: "本地文档",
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
              id: "ch-0",
              ordinalLabel: "CHAPTER 01",
              title: cleanTitle,
              paragraphs: ["（空文件）"],
              footnotes: [],
            },
          ],
  });
}

async function readBookMarks(bookId: string, partition: Partition): Promise<readonly StoredMark[]> {
  const dual = await ensureDualStore();
  if (dual) {
    const store =
      partition.partition === "personal" ? dual.personal : await dual.account(partition.scope);
    return (await store.list("marks", { book_id: bookId }))
      .filter((row) => row.kind === "note" || row.kind === "highlight")
      .map(storedMark);
  }
  if (typeof window === "undefined") return [];
  const key =
    partition.partition === "personal"
      ? BROWSER_STORAGE_KEY
      : ACCOUNT_BROWSER_STATE_PREFIX + partition.scope;
  const saved = JSON.parse(
    window.localStorage.getItem(key) ?? "{}",
  ) as Partial<GoldenStateSnapshot>;
  return saved.marks?.filter((m) => m.bookId === bookId) ?? [];
}

export async function redecodeTxtBookFromStoredBytes(
  book: StoredBook,
  encoding: NonNullable<StoredBook["txtEncoding"]>,
  partition: Partition = personalPartition,
  marks?: readonly StoredMark[],
) {
  if (book.format !== "TXT" || !book.sourceSize) throw Error("原始文本缺失，请重新导入");
  const source = storedBookSource(book.id, book.sourceSize, partition);
  const paragraphs: string[] = [];
  for await (const { text } of txtParagraphs(source, encoding))
    if (text.trim()) paragraphs.push(text.trim());
  const chapters: BookChapter[] = [];
  for (let i = 0; i < paragraphs.length; i += 80) {
    const idx = chapters.length;
    chapters.push({
      id: "txt-ch-" + idx,
      ordinalLabel: "CHAPTER " + String(idx + 1).padStart(2, "0"),
      title: idx === 0 ? book.title : "第 " + (idx + 1) + " 节",
      paragraphs: paragraphs.slice(i, i + 80),
      footnotes: [],
    });
  }
  if (!chapters.length) throw Error("未能解码文本");
  const previousMarks = marks ?? (await readBookMarks(book.id, partition));
  const nextMarks = previousMarks.map((m): StoredMark => {
    if (m.bookId !== book.id || m.anchorState === "detached") return m;
    const index =
      book.chapters.slice(0, m.chapterIndex).reduce((n, c) => n + c.paragraphs.length, 0) +
      m.paragraphIndex;
    const text = book.chapters[m.chapterIndex]?.paragraphs[m.paragraphIndex] ?? "";
    const match = rebindTextAnchor(paragraphs, {
      paragraphIndex: index,
      start: m.startUtf16,
      end: m.endUtf16,
      exact: m.quote,
      prefix: text.slice(Math.max(0, m.startUtf16 - 32), m.startUtf16),
      suffix: text.slice(m.endUtf16, m.endUtf16 + 32),
    });
    if (
      (match.status !== "exact" && match.status !== "context") ||
      m.quote.includes("\uFFFD") ||
      paragraphs[match.paragraphIndex]?.slice(match.start, match.end) !== m.quote
    )
      return { ...m, anchorState: "needs_relocation" };
    return {
      ...m,
      chapterIndex: Math.floor(match.paragraphIndex / 80),
      paragraphIndex: match.paragraphIndex % 80,
      startUtf16: match.start,
      endUtf16: match.end,
      anchorState: "anchored",
    };
  });
  return {
    book: {
      ...book,
      chapters,
      txtEncoding: encoding,
      contentRevision: (book.contentRevision ?? 1) + 1,
    },
    marks: nextMarks,
  };
}

interface AccountBookCheck {
  accountScope: string | null;
  bearer: string | null;
  activeBookId?: string | null;
  state: GoldenStateSnapshot;
}

// The snapshot only selects requests. Never persist it after awaiting a response.
export async function checkAccountBookRevocations({
  accountScope,
  bearer,
  activeBookId,
  state,
}: AccountBookCheck) {
  const revokedBookIds: string[] = [];
  const revokedBookSlugs: string[] = [];
  if (!accountScope || !bearer || globalThis.navigator?.onLine === false)
    return { revokedBookIds, revokedBookSlugs };
  if (state.accountScope && state.accountScope !== accountScope)
    throw Error("Account partition mismatch");
  const check = guardAccount(accountScope);
  const client = guardedClient(accountScope, bearer);
  const books = state.books
    .filter((b) => b.sourceKind === "reading_book")
    .sort((a, b) => Number(b.id === activeBookId) - Number(a.id === activeBookId));
  for (const book of books) {
    const bookSlug = (book.remoteRef ?? book.stableIdentity).replace(/^reading:/, "");
    const res = await client.post("reading/book", { bookSlug }).catch(() => null);
    check();
    if (!res) continue;
    const revoked =
      res.status === 410 ||
      (!res.ok && (await res.json().catch(() => null))?.error === "taken_down");
    check();
    if (!revoked) continue;
    await triggerImmediateBookPurge(accountScope, book.id);
    check();
    revokedBookIds.push(book.id);
    if (bookSlug) revokedBookSlugs.push(bookSlug);
  }
  return { revokedBookIds, revokedBookSlugs };
}

export function applyBookRevocations(
  state: GoldenStateSnapshot,
  revoked: ReadonlySet<string>,
  slugs: readonly string[] = [],
): GoldenStateSnapshot {
  if (!revoked.size) return state;
  // Feed aliases are not local book IDs. Only an exact ID may remove a book or its data.
  const feedIds = new Set([...(state.revokedBookIds ?? []), ...revoked]);
  for (const slug of slugs) {
    feedIds.add(`reading:${slug}`);
    feedIds.add(`reading_${slug}`);
  }
  const live = state.books.filter((b) => !revoked.has(b.id));
  const marks: StoredMark[] = state.marks.flatMap((m): StoredMark[] =>
    !revoked.has(m.bookId)
      ? [m]
      : m.note.trim()
        ? [
            {
              ...m,
              bookId: "",
              quote: "",
              anchorState: "detached",
              chapterIndex: 0,
              paragraphIndex: 0,
              startUtf16: 0,
              endUtf16: 0,
            },
          ]
        : [],
  );
  return {
    ...state,
    books: live,
    marks,
    revision: state.revision + 1,
    progress: Object.fromEntries(Object.entries(state.progress).filter(([id]) => !revoked.has(id))),
    prefs: {
      ...state.prefs,
      hideSharedBubblesByBook: Object.fromEntries(
        Object.entries(state.prefs.hideSharedBubblesByBook).filter(([id]) => !revoked.has(id)),
      ),
    },
    readingDays: filterReadingDays(state.readingDays, new Set(live.map((b) => b.id))),
    revokedBookIds: [...feedIds],
  };
}

// Compatibility projection for snapshot callers. The live reader consumes only IDs above.
export async function revalidateAccountBooksOnStartup(options: AccountBookCheck) {
  const { revokedBookIds, revokedBookSlugs } = await checkAccountBookRevocations(options);
  const revoked = new Set(revokedBookIds);
  return {
    revokedBookIds,
    revokedBookSlugs,
    activeBookRevoked: !!options.activeBookId && revoked.has(options.activeBookId),
    nextState: applyBookRevocations(options.state, revoked, revokedBookSlugs),
  };
}

type ReadingSession = { accountScope: string; bearer: string; operationId?: string };
export async function syncCoReadingProgress({
  accountScope,
  bearer,
  operationId = crypto.randomUUID(),
  ...input
}: ReadingSession & SyncReadingProgressInput) {
  const check = guardAccount(accountScope);
  const res = await guardedClient(accountScope, bearer).post("reading/sync", {
    ...input,
    operationId,
  });
  check();
  if (!res.ok) throw Error("Reading progress sync failed (" + res.status + ")");
  const receipt = await res.json();
  check();
  return receipt;
}
export async function syncCoReadingTime({
  accountScope,
  bearer,
  bookSlug,
  operationId = crypto.randomUUID(),
  intervals,
}: ReadingSession & {
  bookSlug: string;
  intervals: readonly { startEpochSec: number; endEpochSec: number }[];
}) {
  const check = guardAccount(accountScope);
  if (!/^[a-zA-Z0-9_-]+$/.test(bearer)) throw Error("Invalid device token");
  const send = defaultMobileTransport();
  const receipts: unknown[] = [];
  for (let offset = 0; offset < intervals.length; offset += 24) {
    check();
    const res = await send(SITE_ORIGIN + "/api/mobile/reading/time", {
      method: "POST",
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
      headers: { authorization: "Bearer " + bearer, "content-type": "application/json" },
      body: JSON.stringify({
        bookSlug,
        operationId: offset ? operationId + "-" + offset : operationId,
        timeOnly: true,
        readingIntervals: intervals.slice(offset, offset + 24),
      }),
    });
    check();
    if (!res.ok) throw Error("Reading time sync failed (" + res.status + ")");
    receipts.push(await res.json());
    check();
  }
  return receipts;
}

export const deviceBearerKey = (scope: string) => "device_token_" + scope;
async function readDeviceBearer(scope: string) {
  const { SecureStorage } = await import("@aparajita/capacitor-secure-storage");
  const token = await SecureStorage.get(deviceBearerKey(scope));
  return typeof token === "string" && token ? token : null;
}
type LegacyPages = Parameters<typeof import("../legacy/migration").migrateOnDevice>[2];
const migrations = new Map<string, Promise<boolean>>();
async function materializeLegacyBytes(
  tx: {
    execute(sql: string, params?: readonly (string | number | null)[]): Promise<void>;
    query(
      sql: string,
      params?: readonly (string | number | null)[],
    ): Promise<Record<string, unknown>[]>;
  },
  scopeKey: string,
  key: string,
  merged: Uint8Array,
  fallbackKind: string,
): Promise<void> {
  if (fallbackKind === "font") return;
  let parsed: Record<string, unknown> | null = null;
  try {
    const raw = JSON.parse(new TextDecoder().decode(merged));
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      parsed = raw as Record<string, unknown>;
    }
  } catch {
    return;
  }
  if (!parsed) return;
  const now = Date.now();

  // Strictly match preference keys ONLY outside `offline-library/items/` (never substring-match book filenames!)
  if (
    !key.startsWith("offline-library/items/") &&
    (key === "offline-library/appearance.json" ||
      /^(?:ps-paper$|ps-reading-|ps-mobile-offline-|ps-appearance-updated-at$|ps-offline-custom-font-active$)/.test(
        key,
      ))
  ) {
    await tx.execute(
      "INSERT INTO preferences(scope_key, target_kind, target_id, key, value_json, revision) VALUES(?, 'global', 'legacy_v1', ?, ?, 1) " +
        "ON CONFLICT(scope_key, target_kind, target_id, key) DO UPDATE SET value_json=excluded.value_json, revision=preferences.revision+1",
      [scopeKey, key.slice(0, 120), JSON.stringify(parsed)],
    );
    return;
  }

  if (key.startsWith("offline-library/items/") && typeof parsed["title"] === "string") {
    const accessScope =
      typeof parsed["accessScope"] === "string" ? parsed["accessScope"].trim() : undefined;
    const ownerScope =
      typeof parsed["ownerScope"] === "string" && parsed["ownerScope"].trim().length > 0
        ? parsed["ownerScope"].trim()
        : null;
    const hrefOrUrl =
      typeof parsed["href"] === "string"
        ? parsed["href"]
        : typeof parsed["url"] === "string"
          ? parsed["url"]
          : "";
    const isReadingItem =
      parsed["kind"] === "reading" ||
      parsed["kind"] === "reading_chapter" ||
      parsed["sourceKind"] === "reading_book" ||
      /^\/reading\//.test(hrefOrUrl);

    if (scopeKey === "device") {
      // Personal partition strictly accepts ONLY public unowned non-reading works (fail closed).
      if (accessScope !== "public" || ownerScope !== null || isReadingItem) return;
    } else {
      const acctId = scopeKey.replace(/^acct:/, "");
      const explicitlyOwned =
        ownerScope !== null && (ownerScope === acctId || ownerScope === scopeKey);
      const explicitlyPublic = accessScope === "public" && ownerScope === null;
      // Fail closed: untagged non-public V1 entries must NEVER be imported into another account.
      if (!explicitlyOwned && !explicitlyPublic) return;
    }

    let remoteRef = key;
    let stableIdentity = "";
    let itemId = `legacy_${key.replace(/[^a-zA-Z0-9_-]/g, "_").slice(-48)}`;
    let chapterOrdinal = 0;
    let chapterHref = "legacy-ch-0";
    let sourceKind: "local" | "reading_book" | "site_work" =
      scopeKey === "device" ? "local" : "site_work";

    if (isReadingItem) {
      const urlMatch = /^\/reading\/([^/?#]+)(?:\/(\d+))?/.exec(hrefOrUrl);
      const rawBookSlug =
        (typeof parsed["bookSlug"] === "string" && parsed["bookSlug"].trim()) ||
        (urlMatch?.[1] ?? "") ||
        (typeof parsed["slug"] === "string" ? parsed["slug"].trim() : "");
      let decodedSlug = "";
      try {
        decodedSlug = decodeURIComponent(rawBookSlug).trim();
      } catch {
        return;
      }
      // Fail closed: reading_book MUST have a valid bookSlug so startup revocation checks can verify it.
      if (!decodedSlug || !/^[A-Za-z0-9_-]{1,128}$/.test(decodedSlug)) return;
      sourceKind = "reading_book";
      remoteRef = `reading:${decodedSlug}`;
      stableIdentity = `reading:${decodedSlug}`;
      // Collapse all chapters of the same V1 reading book into ONE canonical book ID to prevent duplicate full-book syncs
      itemId = `reading_${decodedSlug}`;
      const rawCh =
        typeof parsed["chapterIndex"] === "number" && Number.isInteger(parsed["chapterIndex"])
          ? parsed["chapterIndex"]
          : urlMatch?.[2]
            ? Number.parseInt(urlMatch[2], 10)
            : 1;
      const safeCh = Number.isInteger(rawCh) && rawCh >= 1 ? rawCh : 1;
      chapterOrdinal = safeCh - 1;
      chapterHref = String(safeCh);
    }

    if (!stableIdentity) stableIdentity = `legacy:${itemId}`;
    const title = String(parsed["title"]).slice(0, 200);
    const author =
      typeof parsed["author"] === "string" ? parsed["author"].slice(0, 120) : "破晓旧版离线";
    await tx.execute(
      "INSERT OR IGNORE INTO local_books(scope_key, id, source_kind, stable_identity, remote_ref, title, author, format, content_revision, created_at, last_opened_at) " +
        "VALUES(?, ?, ?, ?, ?, ?, ?, 'EPUB', 1, ?, ?)",
      [scopeKey, itemId, sourceKind, stableIdentity, remoteRef, title, author, now, now],
    );
    const html =
      typeof parsed["contentHtml"] === "string"
        ? parsed["contentHtml"]
        : typeof parsed["html"] === "string"
          ? parsed["html"]
          : typeof parsed["body"] === "string"
            ? parsed["body"]
            : "";
    if (html.trim().length > 0) {
      const spineId = `${itemId}:${chapterOrdinal}`;
      await tx.execute(
        "INSERT OR IGNORE INTO spine_items(id, book_id, ordinal, kind, title, href, content_revision, fts_rowid) VALUES(?, ?, ?, 'chapter', ?, ?, 1, ?)",
        [spineId, itemId, chapterOrdinal, title, chapterHref, chapterOrdinal + 1],
      );
      await tx.execute(
        "INSERT INTO remote_cache(scope_key, kind, remote_ref, root_ref, revision, payload_json, validated_at) VALUES(?, 'legacy_html', ?, ?, 1, ?, ?) " +
          "ON CONFLICT(scope_key, kind, remote_ref) DO UPDATE SET payload_json=excluded.payload_json, validated_at=excluded.validated_at",
        [scopeKey, spineId, itemId, JSON.stringify({ html }), now],
      );
    }
    return;
  }

  if (
    !key.startsWith("offline-library/items/") &&
    (key.startsWith("ps:studio:draft:") ||
      key.startsWith("ps:reading:essay-draft:") ||
      key.includes("powlshaw-studio-drafts") ||
      key.includes("powlshaw-review-drafts"))
  ) {
    const draftId = `legacy_draft_${key.replace(/[^a-zA-Z0-9_-]/g, "_").slice(-48)}`;
    const draftKind = key.includes("review") ? "legacy_review" : "legacy_studio";
    await tx.execute(
      "INSERT OR IGNORE INTO drafts(scope_key, id, kind, title, body_json, updated_at) VALUES(?, ?, ?, ?, ?, ?)",
      [
        scopeKey,
        draftId,
        draftKind,
        typeof parsed["title"] === "string" ? parsed["title"].slice(0, 200) : null,
        JSON.stringify(parsed),
        now,
      ],
    );
  }
}

/**
 * Runs resumable V1 (`v0.2.12`) -> V2 migration:
 * - Buffers multi-chunk records in memory until complete and validates strict ownership/scope BEFORE
 *   writing a single byte to SQLite (so interrupted migrations never leave unvalidated/restricted chunks behind).
 * - Even before V2 login (`accountScope == null`), migrates strictly public unowned non-reading native
 *   `offline-library/*.json` records and appearance settings into the `personal` partition.
 * - Once authenticated (`accountScope` present), runs `migrateOnDevice` and materializes authorized records
 *   into canonical V2 tables in the same transaction before advancing the checkpoint.
 */
export function runPendingLegacyMigrationOnStartup(
  accountScope: string | null | undefined = activeScope,
  remote?: LegacyPages,
): Promise<boolean> {
  if (!hasNativeSqlite()) return Promise.resolve(false);
  const runKey = accountScope ? `acct:${accountScope}` : "personal";
  const running = migrations.get(runKey);
  if (running) return running;
  const job = (async () => {
    const dual = await ensureDualStore();
    if (!dual) return false;

    const MAX_RECORD_BUFFER = 8 * 1024 * 1024;
    const buffers = new Map<string, { total: number; bytes: Uint8Array; filled: number }>();
    const appendChunk = (
      source: string,
      chunk: { key: string; offset: number; total: number; bytes: Uint8Array },
    ): Uint8Array | null => {
      if (chunk.total <= 0 || chunk.total > MAX_RECORD_BUFFER) return null;
      const mapKey = `${source}:${chunk.key}`;
      let entry = buffers.get(mapKey);
      if (!entry || chunk.offset === 0 || entry.total !== chunk.total) {
        entry = { total: chunk.total, bytes: new Uint8Array(chunk.total), filled: 0 };
        buffers.set(mapKey, entry);
      }
      if (chunk.offset < 0 || chunk.offset + chunk.bytes.length > entry.total) {
        buffers.delete(mapKey);
        return null;
      }
      entry.bytes.set(chunk.bytes, chunk.offset);
      entry.filled = Math.max(entry.filled, chunk.offset + chunk.bytes.length);
      if (entry.filled < entry.total) return null;
      buffers.delete(mapKey);
      return entry.bytes;
    };

    // Phase 1: Migrate unauthenticated native V1 `offline-library` into personal partition if pending
    if (!accountScope) {
      const existingPersonalJobs = await dual.personal.list("jobs", { kind: "migrate" });
      if (
        existingPersonalJobs.some((j) => j.id === "v0.2.12:personal:native" && j.phase === "done")
      ) {
        return true;
      }
      const { exportNativeLibrary } = await import("../legacy/migration");
      await context(dual.personal).run(async (ctx) => {
        for await (const chunk of exportNativeLibrary()) {
          if (chunk.key === "offline-library/session.json") continue;
          const complete = appendChunk("native", chunk);
          if (!complete) continue;
          await ctx.db.transaction(async () => {
            await materializeLegacyBytes(
              {
                execute: (sql, params = []) => ctx.db.exec(sql, ...params),
                query: (sql, params = []) => ctx.db.query(sql, ...params),
              },
              ctx.scope,
              chunk.key,
              complete,
              chunk.kind,
            );
          });
        }
        await ctx.db.exec(
          "INSERT INTO jobs(id, scope_key, kind, root_ref, generation, phase, checkpoint_json) VALUES(?, ?, 'migrate', 'native', 1, 'done', '\"done\"') " +
            "ON CONFLICT(id) DO UPDATE SET phase='done', checkpoint_json='\"done\"'",
          "v0.2.12:personal:native",
          ctx.scope,
        );
      });
      return true;
    }

    if (globalThis.navigator?.onLine === false) return false;
    const check = guardAccount(accountScope);
    const store = await dual.account(accountScope);
    check();
    const jobs = await store.list("jobs", { kind: "migrate" });
    check();
    const { SecureStorage } = await import("@aparajita/capacitor-secure-storage");
    const canonical = await readDeviceBearer(accountScope);
    check();
    const legacyKey = "powlshaw.device.bearer." + accountScope;
    const recovered = await SecureStorage.get(legacyKey, false, false);
    check();
    if (!canonical && typeof recovered === "string" && recovered)
      await SecureStorage.set(deviceBearerKey(accountScope), recovered);
    const done = (source: string) =>
      jobs.some((j) => j.id === "v0.2.12:" + store.scope + ":" + source && j.phase === "done");
    if (
      done("native") &&
      done("local") &&
      (!remote || (done("remote") && (canonical || recovered)))
    )
      return done("remote");
    const { migrateOnDevice, exportLegacyPage, LEGACY_REMOTE } =
      await import("../legacy/migration");
    check();
    // Rewind any interrupted mid-record cursor back to offset=0 (adjusting fontBytes) so memory-buffered records are never silently skipped or double-counted
    await context(store).run(async (ctx) => {
      for (const j of jobs) {
        if (j.phase !== "copying" || typeof j.checkpoint_json !== "string") continue;
        let parsed:
          | { offset?: number; total?: number; kind?: string; fontBytes?: number; key?: string }
          | undefined;
        try {
          parsed = JSON.parse(j.checkpoint_json) as typeof parsed;
        } catch {
          // Leave malformed JSON for migrateOnDevice validation
          continue;
        }
        if (
          parsed &&
          typeof parsed.offset === "number" &&
          typeof parsed.total === "number" &&
          parsed.offset > 0 &&
          parsed.offset < parsed.total
        ) {
          const adjustedFontBytes =
            parsed.kind === "font" && typeof parsed.fontBytes === "number"
              ? Math.max(0, parsed.fontBytes - parsed.offset)
              : parsed.fontBytes;
          await ctx.db.exec(
            "UPDATE jobs SET checkpoint_json = ? WHERE id = ? AND scope_key = ?",
            JSON.stringify({
              ...parsed,
              offset: 0,
              ...(adjustedFontBytes !== undefined ? { fontBytes: adjustedFontBytes } : {}),
            }),
            j.id,
            ctx.scope,
          );
        }
      }
    });
    check();
    await migrateOnDevice(
      accountScope,
      async (tx, source, chunk) => {
        check();
        if (chunk.key === "offline-library/session.json") return;
        const complete = appendChunk(source, chunk);
        if (!complete) return;
        await materializeLegacyBytes(tx, store.scope, chunk.key, complete, chunk.kind);
      },
      {
        exportPage(page, cursor) {
          check();
          if (page !== LEGACY_REMOTE) return exportLegacyPage(page, cursor);
          if (!remote?.exportPage) throw Error("Remote export pending");
          return remote.exportPage(page, cursor);
        },
        remotePost: (url, init) => {
          check();
          if (!remote?.remotePost || canonical) throw Error("Remote session exchange unavailable");
          return remote.remotePost(url, init);
        },
        ...(remote?.exchangePost ? { exchangePost: remote.exchangePost } : {}),
      },
    );
    check();
    const token = await SecureStorage.get(legacyKey, false, false);
    check();
    if (!canonical && typeof token === "string" && token)
      await SecureStorage.set(deviceBearerKey(accountScope), token);
    return true;
  })()
    .catch(() => false)
    .finally(() => migrations.delete(runKey));
  migrations.set(runKey, job);
  return job;
}

export const runByosSync = runByosCloudSync;
export const resolveByosConflict = resolveNativePersonalConflict;

function storedMark(row: Rows["marks"]): StoredMark {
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
  return {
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
  };
}
