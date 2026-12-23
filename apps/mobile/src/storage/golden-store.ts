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
import { openEpub } from "@/formats/epub-loader";
import { textPages } from "@/formats/md-cbz-loader";
import type { ByteSource } from "@/formats/streaming-zip";
import { decodeText } from "@/formats/txt-stream";
import { hasNativeSqlite, PowlShawSqlite, type DatabaseHandle } from "@/native";
import {
  fnv1a32Utf8,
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
}

export interface StoredBook extends BunkoBookItem {
  readonly chapters: readonly BookChapter[];
  readonly lastOpenedAt: number;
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
  readonly fontKey: string;
  readonly originalStyle: boolean;
  readonly pageMode: "cover" | "slide" | "scroll";
  readonly writingMode: "horizontal" | "vertical";
  readonly twoColumnEnabled: boolean;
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
  readonly books: readonly StoredBook[];
  readonly progress: Readonly<Record<string, BookProgress>>;
  readonly marks: readonly StoredMark[];
  readonly memos: Readonly<Record<string, string>>;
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
  fontKey: "default",
  originalStyle: false,
  pageMode: "cover",
  writingMode: "horizontal",
  twoColumnEnabled: false,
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
          storageBackend: "sqlite-native",
          revision: typeof parsed.revision === "number" ? parsed.revision : 1,
          prefs: { ...DEFAULT_READER_PREFS, ...(parsed.prefs ?? {}) },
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
        storageBackend: "browser-localstorage",
        revision: typeof parsed.revision === "number" ? parsed.revision : 1,
        prefs: { ...DEFAULT_READER_PREFS, ...(parsed.prefs ?? {}) },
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
  const payload = JSON.stringify({
    revision: state.revision,
    books: state.books,
    progress: state.progress,
    marks: state.marks,
    memos: state.memos,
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
  const sampleSize = Math.min(file.size, 8 * 1024 * 1024);
  const bytes = new Uint8Array(await file.slice(0, sampleSize).arrayBuffer());
  if (typeof crypto !== "undefined" && crypto.subtle) {
    const hashBuf = await crypto.subtle.digest("SHA-256", bytes);
    const hex = Array.from(new Uint8Array(hashBuf), (b) => b.toString(16).padStart(2, "0")).join(
      "",
    );
    return `sha256:${hex}:${file.size}`;
  }
  return `fnv:${fnv1a32Utf8(`${file.name}:${file.size}:${bytes.byteLength}`).toString(16)}`;
}

/**
 * Full streaming local file import (`.epub` via patched foliate-js `openEpub` with ZERO chapter cap,
 * `.txt` via chunked `decodeText`, `.md` via `textPages`).
 */
export async function importLocalBookFile(
  file: File,
  onProgress?: (percent: number) => void,
): Promise<StoredBook> {
  onProgress?.(8);
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  const cleanTitle = file.name.replace(/\.[^.]+$/, "").trim() || "未命名书籍";
  const stableIdentity = await computeFileStableDigest(file);
  const bookId = `local_${Date.now().toString(36)}`;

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
