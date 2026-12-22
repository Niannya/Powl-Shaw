"use client";

import {
  BUILTIN_READING_FONTS,
  DEFAULT_READING_FONT,
  type BuiltinReadingFont,
  type ReadingFont,
} from "@powlshaw/contracts";

export const MAX_CUSTOM_READING_FONTS = 5 as const;
export const MAX_CUSTOM_READING_FONT_BYTES = 30 * 1024 * 1024;
export const CUSTOM_FONTS_EVENT = "ps-custom-fonts-change" as const;

const IDB_NAME = "powlshaw-reader-fonts";
const IDB_VERSION = 2;
const IDB_LEGACY_STORE = "fonts";
const IDB_META_STORE = "meta";
const IDB_BLOB_STORE = "blobs";
const CUSTOM_FONT_ID_RE = /^[a-z0-9_-]{4,40}$/;

export interface BuiltinReadingFontOption {
  readonly key: BuiltinReadingFont;
  readonly cssFamily: string;
  readonly canvasFamily: string;
  readonly loadFamilies: readonly string[];
  readonly opticalScale: number;
}

export const BUILTIN_READING_FONT_OPTIONS: readonly BuiltinReadingFontOption[] = [
  {
    key: "default",
    cssFamily: "var(--font-body-serif)",
    canvasFamily:
      '"PS-CJK-Punct-Body", "Newsreader", "Source Han Serif SC", "Noto Serif SC", Georgia, serif',
    loadFamilies: ["PS-CJK-Punct-Body", "Newsreader", "Source Han Serif SC"],
    opticalScale: 1,
  },
  {
    key: "genryumin",
    cssFamily:
      '"PS-CJK-Punct-Display", "Newsreader", "GenRyuMin", "GenRyuMin Fallback", "Source Han Serif SC", Georgia, serif',
    canvasFamily:
      '"PS-CJK-Punct-Display", "Newsreader", "GenRyuMin", "Source Han Serif SC", Georgia, serif',
    loadFamilies: ["PS-CJK-Punct-Display", "Newsreader", "GenRyuMin"],
    opticalScale: 1.02,
  },
  {
    key: "fangsong",
    cssFamily:
      '"PS-CJK-Punct-Fangsong", "Newsreader", "Zhuque Fangsong", "Zhuque Fangsong Fallback", "STFangsong", "FangSong", serif',
    canvasFamily:
      '"PS-CJK-Punct-Fangsong", "Newsreader", "Zhuque Fangsong", "STFangsong", "FangSong", serif',
    loadFamilies: ["PS-CJK-Punct-Fangsong", "Newsreader", "Zhuque Fangsong"],
    opticalScale: 1.05,
  },
  {
    key: "wenkai",
    cssFamily:
      '"PS-CJK-Punct-Wenkai", "LXGW WenKai", "LXGW WenKai Fallback", "Kaiti SC", "STKaiti", "KaiTi", serif',
    canvasFamily: '"PS-CJK-Punct-Wenkai", "LXGW WenKai", "Kaiti SC", "STKaiti", "KaiTi", serif',
    loadFamilies: ["PS-CJK-Punct-Wenkai", "LXGW WenKai"],
    opticalScale: 1.03,
  },
  {
    key: "sans",
    cssFamily:
      '"PS-CJK-Punct-Sans", "Source Han Sans SC", "Source Han Sans SC Fallback", "PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei UI", sans-serif',
    canvasFamily:
      '"PS-CJK-Punct-Sans", "Source Han Sans SC", "PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei UI", sans-serif',
    loadFamilies: ["PS-CJK-Punct-Sans", "Source Han Sans SC"],
    opticalScale: 0.97,
  },
  {
    key: "rounded",
    cssFamily:
      '"PS-CJK-Punct-Rounded", "Resource Han Rounded CN", "Resource Han Rounded CN Fallback", "PingFang SC", "YouYuan", "Microsoft YaHei UI", sans-serif',
    canvasFamily:
      '"PS-CJK-Punct-Rounded", "Resource Han Rounded CN", "PingFang SC", "YouYuan", "Microsoft YaHei UI", sans-serif',
    loadFamilies: ["PS-CJK-Punct-Rounded", "Resource Han Rounded CN"],
    opticalScale: 0.98,
  },
  {
    key: "system_sans",
    cssFamily: "var(--font-ui)",
    canvasFamily:
      'system-ui, -apple-system, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "HarmonyOS Sans SC", "Microsoft YaHei UI", "Noto Sans CJK SC", sans-serif',
    loadFamilies: [],
    opticalScale: 0.97,
  },
  {
    key: "system_serif",
    cssFamily: '"Songti SC", "STSong", "SimSun", "Noto Serif CJK SC", Georgia, serif',
    canvasFamily: '"Songti SC", "STSong", "SimSun", "Noto Serif CJK SC", Georgia, serif',
    loadFamilies: [],
    opticalScale: 1,
  },
];

export interface CustomReadingFontMeta {
  readonly id: string;
  readonly label: string;
  readonly fileName: string;
  readonly byteLength: number;
  readonly createdAt: number;
}

interface CustomReadingFontBlobRecord {
  readonly id: string;
  readonly data: ArrayBuffer;
}

interface LegacyCustomFontRecord extends CustomReadingFontMeta {
  readonly data?: ArrayBuffer;
}

export type FontValidationErrorCode = "invalid_format" | "ttc_unsupported" | "too_large";

export interface FontValidationResult {
  readonly ok: boolean;
  readonly code?: FontValidationErrorCode;
}

export interface InstalledLocalFontOption {
  readonly postscriptName: string;
  readonly fullName: string;
  readonly family: string;
  readonly style: string;
  readonly blob: () => Promise<Blob>;
}

const loadedCustomFaces = new Map<string, FontFace>();
const inFlightCustomLoads = new Map<string, Promise<string | null>>();
let cachedDbPromise: Promise<IDBDatabase | null> | null = null;
let scrollPreserveGeneration = 0;

export function isBuiltinReadingFont(
  value: string | null | undefined,
): value is BuiltinReadingFont {
  if (!value) return false;
  return (BUILTIN_READING_FONTS as readonly string[]).includes(value);
}

export function extractCustomFontId(value: string | null | undefined): string | null {
  if (!value || !value.startsWith("custom:")) return null;
  const id = value.slice(7);
  return CUSTOM_FONT_ID_RE.test(id) ? id : null;
}

export function isReadingFontValue(value: string | null | undefined): value is ReadingFont {
  return isBuiltinReadingFont(value) || extractCustomFontId(value) !== null;
}

export function customFontCssFamilyName(id: string): string {
  const safe = id.replace(/[^a-z0-9_-]/gi, "");
  return `PS-Custom-Font-${safe || "local"}`;
}

export function quoteCssFontFamily(rawFamily: string): string {
  const safe = rawFamily
    .replace(/[\r\n\0\u2028\u2029]+/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .trim();
  return `"${safe}"`;
}

export function getBuiltinReadingFontOption(key: BuiltinReadingFont): BuiltinReadingFontOption {
  return (
    BUILTIN_READING_FONT_OPTIONS.find((item) => item.key === key) ??
    BUILTIN_READING_FONT_OPTIONS[0]!
  );
}

export function resolveReadingFontStack(
  font: ReadingFont,
  mode: "css" | "canvas" = "css",
): {
  readonly family: string;
  readonly loadTarget: string | null;
  readonly loadFamilies: readonly string[];
  readonly opticalScale: number;
} {
  const customId = extractCustomFontId(font);
  if (customId) {
    const faceName = customFontCssFamilyName(customId);
    return {
      family:
        mode === "canvas"
          ? `"${faceName}", "Source Han Serif SC", "Noto Serif SC", Georgia, serif`
          : `"${faceName}", var(--font-body-serif)`,
      loadTarget: faceName,
      loadFamilies: [faceName],
      opticalScale: 1,
    };
  }
  const builtin = isBuiltinReadingFont(font) ? font : DEFAULT_READING_FONT;
  const opt = getBuiltinReadingFontOption(builtin);
  return {
    family: mode === "canvas" ? opt.canvasFamily : opt.cssFamily,
    loadTarget: opt.loadFamilies[opt.loadFamilies.length - 1] ?? null,
    loadFamilies: opt.loadFamilies,
    opticalScale: opt.opticalScale,
  };
}

/**
 * Validates `.ttf / .otf / .woff2` magic bytes and 30 MB size cap before persisting to IndexedDB.
 * Rejects `.ttc` collections and `.woff` cleanly to match the declared whitelist.
 */
export function validateCustomFontBytes(bytes: Uint8Array, fileName = ""): FontValidationResult {
  if (bytes.byteLength < 12) {
    return { ok: false, code: "invalid_format" };
  }
  if (bytes.byteLength > MAX_CUSTOM_READING_FONT_BYTES) {
    return { ok: false, code: "too_large" };
  }
  const b0 = bytes[0]!;
  const b1 = bytes[1]!;
  const b2 = bytes[2]!;
  const b3 = bytes[3]!;
  const ascii4 = String.fromCharCode(b0, b1, b2, b3);
  if (ascii4 === "ttcf" || /\.ttc$/i.test(fileName.trim())) {
    return { ok: false, code: "ttc_unsupported" };
  }
  const isTtf = (b0 === 0x00 && b1 === 0x01 && b2 === 0x00 && b3 === 0x00) || ascii4 === "true";
  const isOtf = ascii4 === "OTTO";
  const isWoff2 = ascii4 === "wOF2";
  if (!isTtf && !isOtf && !isWoff2) {
    return { ok: false, code: "invalid_format" };
  }
  return { ok: true };
}

export function cleanCustomFontLabel(rawName: string, fallback = "Custom Font"): string {
  const withoutExt = rawName.trim().replace(/\.(ttf|otf|woff2|ttc)$/i, "");
  const collapsed = withoutExt.replace(/[_]+/g, " ").replace(/\s+/g, " ").trim();
  const clipped = Array.from(collapsed).slice(0, 24).join("").trim();
  return clipped || fallback;
}

function openFontDb(): Promise<IDBDatabase | null> {
  if (typeof window === "undefined" || typeof window.indexedDB === "undefined") {
    return Promise.resolve(null);
  }
  if (cachedDbPromise) return cachedDbPromise;
  let pending: Promise<IDBDatabase | null> | null = null;
  pending = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = window.indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        const metaStore = db.objectStoreNames.contains(IDB_META_STORE)
          ? req.transaction?.objectStore(IDB_META_STORE)
          : db.createObjectStore(IDB_META_STORE, { keyPath: "id" });
        const blobStore = db.objectStoreNames.contains(IDB_BLOB_STORE)
          ? req.transaction?.objectStore(IDB_BLOB_STORE)
          : db.createObjectStore(IDB_BLOB_STORE, { keyPath: "id" });

        // Migrate v1 combined `fonts` store cleanly into split `meta` + `blobs` stores.
        if (
          db.objectStoreNames.contains(IDB_LEGACY_STORE) &&
          req.transaction &&
          metaStore &&
          blobStore
        ) {
          const legacyStore = req.transaction.objectStore(IDB_LEGACY_STORE);
          const cursorReq = legacyStore.openCursor();
          cursorReq.onsuccess = () => {
            const cursor = cursorReq.result;
            if (!cursor) {
              try {
                db.deleteObjectStore(IDB_LEGACY_STORE);
              } catch {
                // Ignore if already removed
              }
              return;
            }
            const row = cursor.value as LegacyCustomFontRecord;
            if (
              row &&
              typeof row.id === "string" &&
              CUSTOM_FONT_ID_RE.test(row.id) &&
              row.data instanceof ArrayBuffer
            ) {
              metaStore.put({
                id: row.id,
                label: row.label,
                fileName: row.fileName,
                byteLength: row.byteLength,
                createdAt: row.createdAt,
              } satisfies CustomReadingFontMeta);
              blobStore.put({
                id: row.id,
                data: row.data,
              } satisfies CustomReadingFontBlobRecord);
            }
            cursor.continue();
          };
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          if (cachedDbPromise === pending) cachedDbPromise = null;
        };
        db.onclose = () => {
          if (cachedDbPromise === pending) cachedDbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        if (cachedDbPromise === pending) cachedDbPromise = null;
        resolve(null);
      };
      req.onblocked = () => {
        if (cachedDbPromise === pending) cachedDbPromise = null;
        resolve(null);
      };
    } catch {
      cachedDbPromise = null;
      resolve(null);
    }
  });
  cachedDbPromise = pending;
  return pending;
}

function notifyCustomFontsChanged(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(CUSTOM_FONTS_EVENT));
  }
}

/**
 * Reads only lightweight metadata from the split `meta` object store (zero binary font buffers loaded).
 */
export async function listCustomReadingFonts(
  fallbackLabel = "Custom Font",
): Promise<readonly CustomReadingFontMeta[]> {
  const db = await openFontDb();
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_META_STORE, "readonly");
      const req = tx.objectStore(IDB_META_STORE).getAll();
      tx.onabort = () => resolve([]);
      req.onsuccess = () => {
        const rows = Array.isArray(req.result) ? (req.result as CustomReadingFontMeta[]) : [];
        const metas: CustomReadingFontMeta[] = rows
          .filter((r) => r && typeof r.id === "string" && CUSTOM_FONT_ID_RE.test(r.id))
          .map((r) => ({
            id: r.id,
            label: typeof r.label === "string" && r.label.trim() ? r.label.trim() : fallbackLabel,
            fileName: typeof r.fileName === "string" ? r.fileName : "",
            byteLength: typeof r.byteLength === "number" ? r.byteLength : 0,
            createdAt: typeof r.createdAt === "number" ? r.createdAt : 0,
          }))
          .sort((a, b) => b.createdAt - a.createdAt);
        resolve(metas);
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

async function readCustomFontBuffer(id: string): Promise<ArrayBuffer | null> {
  if (!CUSTOM_FONT_ID_RE.test(id)) return null;
  const db = await openFontDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_BLOB_STORE, "readonly");
      const req = tx.objectStore(IDB_BLOB_STORE).get(id);
      tx.onabort = () => resolve(null);
      req.onsuccess = () => {
        const rec = req.result as CustomReadingFontBlobRecord | undefined;
        resolve(rec && rec.data instanceof ArrayBuffer ? rec.data : null);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function unregisterCustomFontFace(id: string): void {
  const face = loadedCustomFaces.get(id);
  if (face && typeof document !== "undefined" && document.fonts) {
    try {
      document.fonts.delete(face);
    } catch {
      // Ignore FontFaceSet removal quirks
    }
  }
  loadedCustomFaces.delete(id);
}

export async function registerCustomFontBuffer(
  id: string,
  buffer: ArrayBuffer,
): Promise<string | null> {
  if (typeof window === "undefined" || typeof FontFace === "undefined" || !document.fonts) {
    return null;
  }
  const familyName = customFontCssFamilyName(id);
  const existing = loadedCustomFaces.get(id);
  if (existing && existing.status === "loaded") {
    return familyName;
  }
  try {
    const face = new FontFace(familyName, buffer.slice(0), {
      style: "normal",
      weight: "100 900",
      display: "swap",
    });
    const loaded = await face.load();
    document.fonts.add(loaded);
    loadedCustomFaces.set(id, loaded);
    return familyName;
  } catch {
    return null;
  }
}

/**
 * Purely loads and registers a persisted IndexedDB FontFace with in-flight deduplication.
 * Intentionally NEVER mutates `--ps-custom-reading-font` so concurrent loads or excerpt exports
 * can never overwrite the reader's latest active font choice.
 */
export async function ensureCustomReadingFontLoaded(id: string): Promise<string | null> {
  if (!CUSTOM_FONT_ID_RE.test(id)) return null;
  const existing = loadedCustomFaces.get(id);
  if (existing && existing.status === "loaded") {
    return customFontCssFamilyName(id);
  }
  const inFlight = inFlightCustomLoads.get(id);
  if (inFlight) return inFlight;

  const task = (async () => {
    const buffer = await readCustomFontBuffer(id);
    if (!buffer) return null;
    return await registerCustomFontBuffer(id, buffer);
  })().finally(() => {
    if (inFlightCustomLoads.get(id) === task) {
      inFlightCustomLoads.delete(id);
    }
  });
  inFlightCustomLoads.set(id, task);
  return task;
}

export function setActiveCustomReadingFontVar(id: string): void {
  if (typeof document === "undefined" || !CUSTOM_FONT_ID_RE.test(id)) return;
  const familyName = customFontCssFamilyName(id);
  document.documentElement.style.setProperty(
    "--ps-custom-reading-font",
    `"${familyName}", var(--font-body-serif)`,
  );
}

function dedupeSampleCodePoints(rawText: string, maxUnique = 1600): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const ch of Array.from(rawText)) {
    if (seen.has(ch)) continue;
    seen.add(ch);
    out.push(ch);
    if (out.length >= maxUnique) break;
  }
  return out.join("") || "破晓书摘排版测试";
}

export async function ensureFontFamiliesReadyForText(
  families: readonly string[],
  rawText: string,
): Promise<void> {
  if (typeof document === "undefined" || !document.fonts?.load || families.length === 0) return;
  const uniqueChars = dedupeSampleCodePoints(rawText);
  try {
    await Promise.race([
      Promise.allSettled(
        families.map((fam) => document.fonts.load(`400 18px "${fam}"`, uniqueChars)),
      ),
      new Promise<void>((resolve) => window.setTimeout(resolve, 4500)),
    ]);
  } catch {
    // Graceful fallback to metric-aligned fallback stack
  }
}

export async function ensureReadingFontReadyForText(
  font: ReadingFont,
  sampleText = "破晓书摘排版测试",
): Promise<void> {
  const customId = extractCustomFontId(font);
  if (customId) {
    await ensureCustomReadingFontLoaded(customId);
    return;
  }
  const { loadFamilies } = resolveReadingFontStack(font, "canvas");
  await ensureFontFamiliesReadyForText(loadFamilies, sampleText);
}

function generateCustomFontId(): string {
  const rand = Math.random().toString(36).slice(2, 10);
  const ts = Date.now().toString(36);
  return `f_${ts}_${rand}`.replace(/[^a-z0-9_-]/g, "").slice(0, 32);
}

export type ImportCustomFontOutcome =
  | { readonly ok: true; readonly font: CustomReadingFontMeta; readonly key: `custom:${string}` }
  | {
      readonly ok: false;
      readonly code:
        | "limit_reached"
        | "invalid_format"
        | "ttc_unsupported"
        | "too_large"
        | "load_failed"
        | "storage_unavailable";
    };

export async function importCustomReadingFontBytes(
  buffer: ArrayBuffer,
  rawLabel: string,
  fileName: string,
  fallbackLabel = "Custom Font",
): Promise<ImportCustomFontOutcome> {
  const bytes = new Uint8Array(buffer);
  const validation = validateCustomFontBytes(bytes, fileName);
  if (!validation.ok) {
    return { ok: false, code: validation.code ?? "invalid_format" };
  }
  const db = await openFontDb();
  if (!db) {
    return { ok: false, code: "storage_unavailable" };
  }
  const id = generateCustomFontId();
  const familyName = await registerCustomFontBuffer(id, buffer);
  if (!familyName) {
    return { ok: false, code: "load_failed" };
  }

  const meta: CustomReadingFontMeta = {
    id,
    label: cleanCustomFontLabel(rawLabel || fileName, fallbackLabel),
    fileName,
    byteLength: bytes.byteLength,
    createdAt: Date.now(),
  };

  // Enforce the 5-font cap and write both `meta` and `blobs` atomically in one transaction.
  const txOutcome = await new Promise<"ok" | "limit_reached" | "error">((resolve) => {
    let result: "ok" | "limit_reached" | "error" = "ok";
    try {
      const tx = db.transaction([IDB_META_STORE, IDB_BLOB_STORE], "readwrite");
      const metaStore = tx.objectStore(IDB_META_STORE);
      const blobStore = tx.objectStore(IDB_BLOB_STORE);
      const countReq = metaStore.count();
      countReq.onsuccess = () => {
        if (countReq.result >= MAX_CUSTOM_READING_FONTS) {
          result = "limit_reached";
          try {
            tx.abort();
          } catch {
            resolve("limit_reached");
          }
          return;
        }
        metaStore.put(meta);
        blobStore.put({ id, data: buffer } satisfies CustomReadingFontBlobRecord);
      };
      countReq.onerror = () => {
        result = "error";
      };
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => resolve(result === "limit_reached" ? "limit_reached" : "error");
      tx.onabort = () => resolve(result === "limit_reached" ? "limit_reached" : "error");
    } catch {
      resolve("error");
    }
  });

  if (txOutcome !== "ok") {
    unregisterCustomFontFace(id);
    return {
      ok: false,
      code: txOutcome === "limit_reached" ? "limit_reached" : "storage_unavailable",
    };
  }
  notifyCustomFontsChanged();
  return { ok: true, key: `custom:${id}`, font: meta };
}

export async function importCustomReadingFontFile(
  file: File,
  fallbackLabel = "Custom Font",
): Promise<ImportCustomFontOutcome> {
  if (file.size > MAX_CUSTOM_READING_FONT_BYTES) {
    return { ok: false, code: "too_large" };
  }
  try {
    const buffer = await file.arrayBuffer();
    return await importCustomReadingFontBytes(buffer, file.name, file.name, fallbackLabel);
  } catch {
    return { ok: false, code: "load_failed" };
  }
}

export async function deleteCustomReadingFont(id: string): Promise<boolean> {
  if (!CUSTOM_FONT_ID_RE.test(id)) return false;
  const db = await openFontDb();
  if (!db) return false;
  const ok = await new Promise<boolean>((resolve) => {
    try {
      const tx = db.transaction([IDB_META_STORE, IDB_BLOB_STORE], "readwrite");
      tx.objectStore(IDB_META_STORE).delete(id);
      tx.objectStore(IDB_BLOB_STORE).delete(id);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
  if (ok) {
    unregisterCustomFontFace(id);
    notifyCustomFontsChanged();
  }
  return ok;
}

interface BrowserFontData {
  readonly postscriptName?: string;
  readonly fullName?: string;
  readonly family?: string;
  readonly style?: string;
  blob?: () => Promise<Blob>;
}

export function isLocalFontAccessSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof (window as Window & { queryLocalFonts?: unknown }).queryLocalFonts === "function"
  );
}

const CJK_FONT_HINT_RE =
  /[\u4e00-\u9fff]|song|mincho|ming|kai|fang|hei|yuan|round|wenkai|noto|source han|tsuku|zhuque|genryu|pingfang|harmony|sarasa|fz|hy|df|han|yahei|simsun/i;

export async function queryInstalledLocalFonts(): Promise<readonly InstalledLocalFontOption[]> {
  if (!isLocalFontAccessSupported()) return [];
  const fn = (window as Window & { queryLocalFonts?: () => Promise<readonly BrowserFontData[]> })
    .queryLocalFonts;
  if (!fn) return [];
  const raw = await fn();
  const byFamily = new Map<string, InstalledLocalFontOption>();
  for (const item of raw) {
    const family = typeof item.family === "string" ? item.family.trim() : "";
    const fullName = typeof item.fullName === "string" ? item.fullName.trim() : family;
    const postscriptName =
      typeof item.postscriptName === "string" ? item.postscriptName.trim() : fullName;
    const style = typeof item.style === "string" ? item.style.trim() : "Regular";
    if (!family || typeof item.blob !== "function") continue;
    const existing = byFamily.get(family);
    const isRegular = /^regular$|^normal$|^book$|^r$|^w4$|^400$|^常规$/i.test(style);
    if (!existing || isRegular) {
      byFamily.set(family, {
        postscriptName,
        fullName,
        family,
        style,
        blob: item.blob.bind(item),
      });
    }
  }
  return [...byFamily.values()].sort((a, b) => {
    const aCjk = CJK_FONT_HINT_RE.test(`${a.family} ${a.fullName}`) ? 0 : 1;
    const bCjk = CJK_FONT_HINT_RE.test(`${b.family} ${b.fullName}`) ? 0 : 1;
    if (aCjk !== bCjk) return aCjk - bCjk;
    return a.family.localeCompare(b.family, "zh-CN");
  });
}

/**
 * Anchors the first visible prose paragraph across ALL reading containers on the page before a
 * font/leading/size change and compensates scroll offset afterward.
 * Cancels stale post-font-load adjustments immediately if the user manually scrolls or makes a newer change.
 */
export function preserveReadingScrollPosition(applyChange: () => void): void {
  if (typeof window === "undefined" || typeof document === "undefined") {
    applyChange();
    return;
  }
  const generation = ++scrollPreserveGeneration;
  const containers = document.querySelectorAll(
    '[data-reading-prose="true"], [data-reading-surface="true"]',
  );
  if (containers.length === 0 || window.scrollY < 48) {
    applyChange();
    return;
  }
  let anchor: HTMLElement | null = null;
  let anchorTop = 0;
  for (const container of containers) {
    const blocks = container.querySelectorAll<HTMLElement>("p, blockquote, h2, h3, li");
    for (const el of blocks) {
      const rect = el.getBoundingClientRect();
      if (rect.height > 0 && rect.bottom > 56 && rect.top < window.innerHeight * 0.65) {
        anchor = el;
        anchorTop = rect.top;
        break;
      }
    }
    if (anchor) break;
  }
  applyChange();
  if (!anchor) return;

  let cancelled = false;
  let expectedScrollY = window.scrollY;
  const onUserScroll = () => {
    if (Math.abs(window.scrollY - expectedScrollY) > 6) {
      cancelled = true;
      window.removeEventListener("scroll", onUserScroll);
    }
  };
  window.addEventListener("scroll", onUserScroll, { passive: true });

  const restore = () => {
    if (cancelled || generation !== scrollPreserveGeneration || !anchor || !anchor.isConnected) {
      window.removeEventListener("scroll", onUserScroll);
      return;
    }
    const nextTop = anchor.getBoundingClientRect().top;
    const delta = nextTop - anchorTop;
    if (Math.abs(delta) >= 2) {
      window.scrollBy({ top: delta, behavior: "auto" });
      expectedScrollY = window.scrollY;
    }
  };

  window.requestAnimationFrame(() => {
    restore();
    if (document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        window.requestAnimationFrame(() => {
          restore();
          window.removeEventListener("scroll", onUserScroll);
        });
      });
    } else {
      window.removeEventListener("scroll", onUserScroll);
    }
  });
}
