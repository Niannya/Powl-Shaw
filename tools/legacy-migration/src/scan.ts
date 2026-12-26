import type { Dirent } from "node:fs";
import { readFile, readdir, stat } from "node:fs/promises";
import { extname, join, relative, sep } from "node:path";
import { sha256Hex } from "./ids.js";
import type { InventoryEntry, SkipReason } from "./types.js";

export interface ScanOptions {
  /** 源根目录绝对路径（只读）。 */
  readonly root: string;
  /** 哈希并发度，默认 16。 */
  readonly concurrency?: number;
}

export interface ScanStats {
  readonly totalFiles: number;
  readonly totalBytes: number;
  readonly editionCounts: Readonly<Record<string, number>>;
  readonly extensionCounts: Readonly<Record<string, number>>;
  readonly skipCounts: Readonly<Record<string, number>>;
  readonly directories: number;
}

export interface ScanResult {
  readonly entries: readonly InventoryEntry[];
  readonly stats: ScanStats;
}

const EDITION_PATTERN = /^(\d+)[.．、]/u;
const ROUND_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/终极对决/u, "终极对决"],
  [/半决赛/u, "半决赛"],
  [/预赛/u, "预赛"],
  [/决赛/u, "决赛"],
  [/(?:第)?([一二三四五六七八九十]|\d+)轮/u, ""],
  [/正赛/u, "正赛"],
];

const TRACK_PATTERN = /(奇幻组|科幻组|文学组|外场|(?:奇幻|科幻|文学)(?=\/))/u;

const CHINESE_NUMERALS: Readonly<Record<string, string>> = {
  一: "1",
  二: "2",
  三: "3",
  四: "4",
  五: "5",
  六: "6",
  七: "7",
  八: "8",
  九: "9",
  十: "10",
};

function toPosix(value: string): string {
  return value.split(sep).join("/");
}

export function parseEdition(topFolder: string): number | null {
  const match = EDITION_PATTERN.exec(topFolder);
  if (!match) return null;
  const raw = match[1];
  if (raw === undefined) return null;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

/** 从相对路径中提取轮次；返回 `第一轮` / `半决赛` / `决赛` 等规范码。 */
export function parseRoundCode(sourceId: string): string | null {
  for (const [pattern, fixed] of ROUND_PATTERNS) {
    const match = pattern.exec(sourceId);
    if (!match) continue;
    if (fixed !== "") return fixed;
    const numeral = match[1];
    if (numeral === undefined) continue;
    const digit = /\d/u.test(numeral) ? numeral : CHINESE_NUMERALS[numeral];
    if (digit === undefined) continue;
    return `第${digit}轮`;
  }
  return null;
}

export function parseTrackHint(sourceId: string): string | null {
  const match = TRACK_PATTERN.exec(sourceId);
  const raw = match?.[1];
  if (raw === undefined) return null;
  // 真实目录里既有 `科幻组`，也有 `九届破晓一轮科幻` 这类省略“组”的写法。
  return raw === "奇幻" || raw === "科幻" || raw === "文学" ? `${raw}组` : raw;
}

export function extensionOf(fileName: string): string {
  return extname(fileName).replace(/^\./u, "").toLowerCase();
}

export function isLockFileName(fileName: string): boolean {
  return fileName.startsWith("~$") || fileName === ".DS_Store";
}

/** 文件级初始跳过规则（后续转换阶段会补充 xlsx / 空文档 / 重复内容）。 */
export function initialSkipReason(fileName: string): SkipReason | null {
  if (isLockFileName(fileName)) return "lock_file";
  if (/\.rar\.hxd$/iu.test(fileName)) return "encrypted_archive";
  return null;
}

async function walk(
  root: string,
  dir: string,
  files: string[],
  stats: { directories: number },
): Promise<void> {
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    throw new Error(
      `无法读取目录 ${dir}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  entries.sort((a, b) => a.name.localeCompare(b.name, "zh-Hans-CN"));
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      stats.directories += 1;
      await walk(root, join(dir, entry.name), files, stats);
    } else if (entry.isFile()) {
      files.push(join(dir, entry.name));
    }
  }
}

async function hashFile(filePath: string): Promise<string> {
  const buffer = await readFile(filePath);
  return sha256Hex(buffer);
}

async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      const item = items[index];
      if (item === undefined) return;
      results[index] = await mapper(item, index);
    }
  });
  await Promise.all(workers);
  return results;
}

/**
 * 只读递归扫描。返回 POSIX 相对路径 `sourceId`、届次/轮次/赛道提示、
 * 扩展名、字节数与 sha256（锁文件不哈希）。
 */
export async function scanSource(options: ScanOptions): Promise<ScanResult> {
  const root = options.root;
  const rootStat = await stat(root).catch(() => null);
  if (!rootStat || !rootStat.isDirectory()) {
    throw new Error(`源目录不存在或不是目录: ${root}`);
  }

  const files: string[] = [];
  const walkStats = { directories: 0 };
  await walk(root, root, files, walkStats);

  const hashed = await mapLimit(files, options.concurrency ?? 16, async (filePath) => {
    const rel = toPosix(relative(root, filePath));
    const fileName = rel.split("/").at(-1) ?? rel;
    const info = await stat(filePath);
    const skipReason = initialSkipReason(fileName);
    const sha256 = skipReason === null ? await hashFile(filePath) : null;
    const topFolder = rel.split("/")[0] ?? "";
    const entry: InventoryEntry = {
      sourceId: rel,
      edition: parseEdition(topFolder),
      roundCode: parseRoundCode(rel),
      trackHint: parseTrackHint(rel),
      extension: extensionOf(fileName),
      byteSize: info.size,
      sha256,
      skipReason,
    };
    return entry;
  });

  const editionCounts: Record<string, number> = {};
  const extensionCounts: Record<string, number> = {};
  const skipCounts: Record<string, number> = {};
  let totalBytes = 0;

  for (const entry of hashed) {
    totalBytes += entry.byteSize;
    const editionKey = entry.edition === null ? "unknown" : String(entry.edition);
    editionCounts[editionKey] = (editionCounts[editionKey] ?? 0) + 1;
    extensionCounts[entry.extension] = (extensionCounts[entry.extension] ?? 0) + 1;
    if (entry.skipReason !== null) {
      skipCounts[entry.skipReason] = (skipCounts[entry.skipReason] ?? 0) + 1;
    }
  }

  return {
    entries: hashed,
    stats: {
      totalFiles: hashed.length,
      totalBytes,
      editionCounts,
      extensionCounts,
      skipCounts,
      directories: walkStats.directories,
    },
  };
}

export function sortInventory(entries: readonly InventoryEntry[]): InventoryEntry[] {
  return [...entries].sort((a, b) => a.sourceId.localeCompare(b.sourceId, "en"));
}

/** 源根哈希：按 sourceId 排序后的 `sourceId:sha256` 行再 sha256。 */
export function computeSourceRootHash(entries: readonly InventoryEntry[]): string {
  const lines = sortInventory(entries).map((entry) => `${entry.sourceId}:${entry.sha256 ?? ""}`);
  return sha256Hex(lines.join("\n"));
}
