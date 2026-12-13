/**
 * Bundle 组装：清单 → 作品/作者/投稿/媒体/literary-clock → 落盘。
 *
 * 只读源目录；所有写入都发生在 `outDir` 与 `literary-clock.json`（显式允许）。
 * 作品内容按 sha256 去重，重复内容 / 重复压缩包分别记入
 * `duplicate_work` / `duplicate_package`。
 */
import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { unzipSync } from "fflate";
import {
  ANONYMOUS_AUTHOR_NAME,
  buildCatalog,
  buildOfficialAuthor,
  buildOwnerAuthor,
  buildRoundChildEvent,
  editionPublishedYearMonth,
  editionSubmittedAt,
  extractWorkTitle,
  guessAuthorName,
  normalizeTitle,
  resolveEventForSource,
  resolveLongReviewRoundCode,
  resolveTrackForSource,
  titleSimilarity,
} from "./catalog.js";
import { isConversionError } from "./errors.js";
import { convertSource } from "./convert/index.js";
import { archiveExtension, extractArchive, isConvertibleArchiveMember } from "./convert/archive.js";
import { extractTxtReviewEntries, splitReviewPostscripts } from "./convert/review-text.js";
import { deterministicId, sha256Hex, shortHash8 } from "./ids.js";
import { prepareImage } from "./images.js";
import { mineLiteraryClock, writeLiteraryClock, type ClockWork } from "./literary-clock.js";
import { loadLegacyOverrides } from "./overrides.js";
import { countPii, escapeHtml, redactPii, type PiiFinding } from "./pii.js";
import { computeSourceRootHash, parseRoundCode, parseTrackHint, sortInventory } from "./scan.js";
import type { SheetReviewEntry } from "./convert/xlsx.js";
import { countWords } from "./text.js";
import type {
  BundleAuthor,
  BundleComment,
  BundleDuplicateSelection,
  BundleEvent,
  BundleEventJudge,
  BundleEventTrack,
  BundleManifest,
  BundleMedia,
  BundleReview,
  BundleReviewPostscript,
  BundleRedirect,
  BundleSalonPost,
  BundleSimilarTitleGroup,
  BundleSubmission,
  BundleTitleDisambiguation,
  BundleUnresolvedReview,
  BundleWork,
  BundleWorkAuthor,
  InventoryEntry,
  LiteraryClockEntry,
  PiiReport,
  SkipReason,
} from "./types.js";
import { parseWxr, type WxrWorkRef } from "./wxr.js";

const GENERATED_AT_FALLBACK = "2026-12-01T00:00:00.000Z";
const DEFAULT_OVERRIDES_PATH = fileURLToPath(new URL("../overrides.yaml", import.meta.url));
const REVIEW_FILE_PATTERN = /评议|评审|评分|打分|评语|审稿|编辑评价|投票理由/u;

const MIME_TYPES: Readonly<Record<string, string>> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  svg: "image/svg+xml",
  txt: "text/plain",
};

export interface BuildBundleOptions {
  readonly root: string;
  readonly outDir: string;
  readonly inventory: readonly InventoryEntry[];
  readonly clockPath?: string;
  readonly overridesPath?: string;
  readonly limit?: number;
  readonly write?: boolean;
}

export interface BundleStats {
  readonly inventory: number;
  readonly events: number;
  readonly authors: number;
  readonly works: number;
  readonly workAuthors: number;
  readonly submissions: number;
  readonly reviews: number;
  readonly unresolvedReviews: number;
  readonly sameEditionBindings: number;
  readonly versionSelections: number;
  readonly contentHashSelections: number;
  readonly titleDisambiguations: number;
  readonly similarTitleGroups: number;
  readonly comments: number;
  readonly salonPosts: number;
  readonly redirects: number;
  readonly media: number;
  readonly literaryClock: number;
  readonly skipped: number;
  readonly skipCounts: Readonly<Record<string, number>>;
  readonly workClasses: Readonly<Record<string, number>>;
  readonly pii: PiiReport;
  readonly bundleBytes: number;
  readonly limitReached: boolean;
}

export interface BundleBuildResult {
  readonly manifest: BundleManifest;
  readonly stats: BundleStats;
  readonly htmlByWorkId: ReadonlyMap<string, string>;
  readonly mediaBytes: ReadonlyMap<string, Uint8Array>;
}

function generatedAt(): string {
  const raw = process.env.SOURCE_DATE_EPOCH;
  if (raw !== undefined) {
    const seconds = Number.parseInt(raw, 10);
    if (Number.isFinite(seconds) && seconds > 0) {
      return new Date(seconds * 1000).toISOString();
    }
  }
  return GENERATED_AT_FALLBACK;
}

export function isReviewFileName(fileName: string): boolean {
  return REVIEW_FILE_PATTERN.test(fileName);
}

function mimeTypeFor(extension: string): string {
  return MIME_TYPES[extension] ?? "application/octet-stream";
}

function workHtml(title: string, body: string): string {
  return [
    "<!doctype html>",
    '<html lang="zh-CN">',
    "<head>",
    '<meta charset="utf-8" />',
    `<title>${escapeHtml(title)}</title>`,
    "</head>",
    "<body>",
    body,
    "</body>",
    "</html>",
  ].join("\n");
}

function galleryHtml(title: string, media: readonly BundleMedia[]): string {
  const figures = media
    .map((item) => {
      return `<figure><img data-media-id="${escapeHtml(item.id)}" alt="${escapeHtml(item.fileName)}" loading="lazy" /><figcaption>${escapeHtml(item.fileName)}</figcaption></figure>`;
    })
    .join("\n");
  return workHtml(title, `<h1>${escapeHtml(title)}</h1>\n${figures}`);
}

async function readOptional(path: string): Promise<string | null> {
  try {
    await access(path);
  } catch {
    return null;
  }
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

interface WorkCandidate {
  readonly sourceId: string;
  readonly fileName: string;
  readonly extension: string;
  readonly buffer: Uint8Array;
  readonly bytesHash: string;
  readonly edition: number | null;
  readonly trackHint: string | null;
  readonly roundCode: string | null;
  readonly synthetic: boolean;
}

interface WorkVersionMetadata {
  readonly bytesHash: string;
  readonly contentHash: string;
  readonly duplicateMarker: boolean;
  readonly embeddedMediaCount: number;
  readonly sourceOrder: number;
  readonly extension: string;
}

function embeddedMediaCount(buffer: Uint8Array, extension: string): number {
  if (extension !== "docx") return 0;
  try {
    return Object.entries(unzipSync(buffer)).filter(
      ([path, bytes]) => path.startsWith("word/media/") && bytes.byteLength > 0,
    ).length;
  } catch {
    return 0;
  }
}

function sourceFileName(sourceId: string): string {
  return sourceId.split("/").pop() ?? sourceId;
}

function hasFinalMarker(sourceId: string): boolean {
  const fileName = sourceFileName(sourceId);
  const parent = sourceId.slice(0, Math.max(0, sourceId.length - fileName.length));
  return (
    /(?:^|\/)(?:终稿|最终版|决定版|改写后稿|修订版|改稿|修改稿|新版|final)(?:\/|$)/iu.test(
      parent,
    ) ||
    /(?:终稿|最终版|决定版|改写后稿|修订版|改稿|修改稿|新版|final)(?:\.[^.]+)?$/iu.test(fileName)
  );
}

function versionNumberOf(sourceId: string): number {
  const stem = sourceId.replace(/\.[^.]+$/u, "");
  const numbered = /(?:ver|v)\s*(\d+(?:\.\d+)*)|[（(](\d{1,2})[)）]\s*$/iu.exec(stem);
  if (numbered?.[1] !== undefined) return Number(numbered[1]);
  if (numbered?.[2] !== undefined) return Number(numbered[2]);
  return 0;
}

function sourceDateScore(sourceId: string): number {
  const date = /(20\d{2})[-_.年]?(\d{1,2})?[-_.月]?(\d{1,2})?/u.exec(sourceId);
  if (date?.[1] === undefined) return 0;
  return Number(date[1]) * 10_000 + Number(date[2] ?? 1) * 100 + Number(date[3] ?? 1);
}

function isDuplicateMarker(sourceId: string): boolean {
  return /duplicate|副本|复制件|重复稿件|dup/iu.test(sourceId);
}

function isArchiveMember(sourceId: string): boolean {
  return /\.(?:rar|zip)::/iu.test(sourceId);
}

function sourceVersionRank(sourceId: string): number {
  const kind = sourceVersionKind(sourceId);
  if (kind === "rewrite" || hasFinalMarker(sourceId)) return 2;
  if (kind === "original") return 0;
  return 1;
}

function hasExplicitVersionEvidence(sourceId: string): boolean {
  const fileName = sourceFileName(sourceId);
  return (
    isDuplicateMarker(fileName) ||
    hasFinalMarker(sourceId) ||
    sourceVersionKind(sourceId) !== "" ||
    versionNumberOf(fileName) > 0 ||
    /改写|重写|修订|修正|原稿|原文|(?:ver|v)\s*\d/iu.test(fileName) ||
    /(?:^|\/)(?:原稿|原文)(?:\/|$)/u.test(sourceId)
  );
}

function bodyTextForContentHash(text: string, title: string): string {
  const trimmed = text.trim();
  const firstLine = trimmed.split(/\r?\n/u, 1)[0]?.trim() ?? "";
  if (firstLine.length === 0 || firstLine.length > 120) return trimmed;
  const firstKey = normalizeTitle(firstLine);
  const titleKey = normalizeTitle(title);
  const shorter = Math.min(firstKey.length, titleKey.length);
  const longer = Math.max(firstKey.length, titleKey.length);
  const compatiblePrefix = titleKey.startsWith(firstKey) || firstKey.startsWith(titleKey);
  if (
    firstKey.length > 0 &&
    titleKey.length > 0 &&
    (firstKey === titleKey || (compatiblePrefix && shorter >= 3 && shorter / longer >= 0.25))
  ) {
    return trimmed.slice(firstLine.length).trim();
  }
  return trimmed;
}

function contentSimilarity(leftText: string, rightText: string): number {
  const left = leftText.replace(/\s+/gu, "").slice(0, 20_000);
  const right = rightText.replace(/\s+/gu, "").slice(0, 20_000);
  if (left.length === 0 || right.length === 0) return 0;
  if (left === right) return 1;
  if (left.length < 2 || right.length < 2) return 0;
  const grams = (text: string): Map<string, number> => {
    const result = new Map<string, number>();
    for (let index = 0; index < text.length - 1; index += 1) {
      const gram = text.slice(index, index + 2);
      result.set(gram, (result.get(gram) ?? 0) + 1);
    }
    return result;
  };
  const leftGrams = grams(left);
  const rightGrams = grams(right);
  let intersection = 0;
  for (const [gram, count] of leftGrams) {
    intersection += Math.min(count, rightGrams.get(gram) ?? 0);
  }
  return intersection / Math.max(1, Math.min(left.length - 1, right.length - 1));
}

function compareWorkVersions(
  left: BundleWork,
  right: BundleWork,
  metadata: ReadonlyMap<string, WorkVersionMetadata>,
): number {
  const leftMeta = metadata.get(left.legacySourceId);
  const rightMeta = metadata.get(right.legacySourceId);
  if (leftMeta?.duplicateMarker !== rightMeta?.duplicateMarker) {
    return leftMeta?.duplicateMarker === true ? 1 : -1;
  }
  const leftFinal = hasFinalMarker(left.legacySourceId);
  const rightFinal = hasFinalMarker(right.legacySourceId);
  if (leftFinal !== rightFinal) return leftFinal ? -1 : 1;
  const leftVersionRank = sourceVersionRank(left.legacySourceId);
  const rightVersionRank = sourceVersionRank(right.legacySourceId);
  if (leftVersionRank !== rightVersionRank) return rightVersionRank - leftVersionRank;
  const leftArchive = isArchiveMember(left.legacySourceId);
  const rightArchive = isArchiveMember(right.legacySourceId);
  if (leftArchive !== rightArchive) return leftArchive ? 1 : -1;
  const leftVersion = versionNumberOf(left.legacySourceId);
  const rightVersion = versionNumberOf(right.legacySourceId);
  if (leftVersion !== rightVersion) return rightVersion - leftVersion;
  const leftDate = sourceDateScore(left.legacySourceId);
  const rightDate = sourceDateScore(right.legacySourceId);
  if (leftDate !== rightDate) return rightDate - leftDate;
  if (left.wordCount !== right.wordCount) return right.wordCount - left.wordCount;
  if (left.plainText.length !== right.plainText.length) {
    return right.plainText.length - left.plainText.length;
  }
  const leftMedia = left.mediaSourceIds.length + (leftMeta?.embeddedMediaCount ?? 0);
  const rightMedia = right.mediaSourceIds.length + (rightMeta?.embeddedMediaCount ?? 0);
  if (leftMedia !== rightMedia) return rightMedia - leftMedia;
  return left.legacySourceId.localeCompare(right.legacySourceId, "en");
}

function duplicateRejectionReason(
  rejected: BundleWork,
  canonical: BundleWork,
  metadata: ReadonlyMap<string, WorkVersionMetadata>,
): BundleDuplicateSelection["reason"] {
  const rejectedMeta = metadata.get(rejected.legacySourceId);
  const canonicalMeta = metadata.get(canonical.legacySourceId);
  if (rejectedMeta?.duplicateMarker === true && canonicalMeta?.duplicateMarker !== true) {
    return "duplicate_title_marker";
  }
  if (hasFinalMarker(canonical.legacySourceId) !== hasFinalMarker(rejected.legacySourceId)) {
    return "older_version";
  }
  if (sourceVersionRank(canonical.legacySourceId) !== sourceVersionRank(rejected.legacySourceId)) {
    return "older_version";
  }
  if (versionNumberOf(canonical.legacySourceId) !== versionNumberOf(rejected.legacySourceId)) {
    return "older_version";
  }
  if (sourceDateScore(canonical.legacySourceId) !== sourceDateScore(rejected.legacySourceId)) {
    return "older_version";
  }
  if (
    canonical.wordCount > rejected.wordCount ||
    canonical.plainText.length > rejected.plainText.length
  ) {
    return "less_complete_content";
  }
  const rejectedMedia = rejected.mediaSourceIds.length + (rejectedMeta?.embeddedMediaCount ?? 0);
  const canonicalMedia = canonical.mediaSourceIds.length + (canonicalMeta?.embeddedMediaCount ?? 0);
  if (canonicalMedia > rejectedMedia) return "less_complete_media";
  return "duplicate_title";
}

function sourceVersionKind(sourceId: string): "original" | "rewrite" | "" {
  if (/改写|重写|修订版|修正版/u.test(sourceId)) return "rewrite";
  if (/原稿|原文/u.test(sourceId)) return "original";
  return "";
}

function sourceContextCompatible(left: BundleWork, right: BundleWork): boolean {
  if ((left.trackId ?? "") !== (right.trackId ?? "")) return false;
  const leftVersion = sourceVersionKind(left.legacySourceId);
  const rightVersion = sourceVersionKind(right.legacySourceId);
  if (leftVersion === rightVersion) return true;
  return (
    hasFinalMarker(left.legacySourceId) ||
    hasFinalMarker(right.legacySourceId) ||
    hasExplicitVersionEvidence(left.legacySourceId) ||
    hasExplicitVersionEvidence(right.legacySourceId)
  );
}

function sourceDisambiguationLabel(sourceId: string): string {
  const year = /(?:19|20)\d{2}/u.exec(sourceId)?.[0] ?? "";
  const activity =
    /写作组夏活|写作组冬活|冬季活动|夏日活动|夏季活动|冬活|夏活|友谊赛|人月计划|舒适圈|虚构写作|中秋活动|疯狂写作实验室/u.exec(
      sourceId,
    )?.[0] ?? "";
  if (year.length > 0 && activity.length > 0) return `${year}${activity}`;
  if (year.length > 0) return year;
  if (activity.length > 0) return activity;
  return `来源${shortHash8(sourceId)}`;
}

const GENERIC_JUDGE_LABEL_PATTERN =
  /^(?:(?:匿名)?(?:评议人|评委|评审|评论人|审核人|评议员|评价|评委观点|评审投票理由|DOCX评议|组员|写作组评委|特邀编辑评委)[\s_-]*[0-9一二三四五六七八九十百零〇A-Za-z]*|评委ID|评委名|评委名及篇名|评语|描述|列\s*\d+|Column\s*\d+|Unnamed(?::\s*\d+)?|冬季限定版评议区|[0-9一二三四五六七八九十百零〇]*)$/iu;
const NON_JUDGE_LABEL_PATTERN =
  /^(?:总体规则|特别鸣谢|鸣谢|感谢|第[一二三四五六七八九十0-9]+组|分组|组别|编号|序号|作品|作品名|文章名|题目|篇名|原作|原作者|规则|说明|备注|总分|票数|晋级|评分|分数|投票|结果|QQ号|评语|描述|评委名及篇名|冬季限定版评议区|列\d+)(?:[:：（）()]|$)/iu;
const ARITHMETIC_FORMULA_REVIEW_PATTERN =
  /^\s*\d+(?:\.\d+)?(?:\s*[+\-*/×÷]\s*\d+(?:\.\d+)?)+\s*=\s*\d+(?:\.\d+)?\s*$/u;
const EXCEL_ERROR_REVIEW_PATTERN = /^#(?:REF!|VALUE!|NAME\?|N\/A|DIV\/0!|NUM!|NULL!)$/iu;

function lookupWorkOverride(
  worksMap: Readonly<
    Record<
      string,
      (typeof loadLegacyOverrides extends (...args: never[]) => Promise<infer R>
        ? R
        : never)["works"][string]
    >
  >,
  sourceId: string,
) {
  const direct = worksMap[sourceId];
  if (direct !== undefined) return direct;
  const archiveSep = sourceId.indexOf("::");
  if (archiveSep < 0) return undefined;
  const prefixDir = sourceId.slice(0, sourceId.indexOf("/") + 1);
  const memberPath = sourceId.slice(archiveSep + 2);
  return worksMap[`${prefixDir}${memberPath}`] ?? worksMap[memberPath];
}

function isGenericJudgeLabel(label: string): boolean {
  return GENERIC_JUDGE_LABEL_PATTERN.test(label.trim());
}

function isNonJudgeNoiseLabel(label: string): boolean {
  return NON_JUDGE_LABEL_PATTERN.test(label.trim());
}

function stableAnonymousSlot(
  label: string,
  sourceId: string,
  sheetName: string,
  cellKey: string,
): number {
  const explicit =
    /(?:匿名)?(?:评议人|评委|评审|评论人|审核人|评议员|评价|评委观点|组员)[\s_-]*(\d+)/u.exec(
      label,
    ) ?? /^(\d+)$/u.exec(label.trim());
  if (explicit?.[1] !== undefined && Number(explicit[1]) > 0) return Number(explicit[1]);
  const context = isGenericJudgeLabel(label)
    ? `${label}\u0000${sourceId}\u0000${sheetName}`
    : label;
  void cellKey;
  return (Number.parseInt(sha256Hex(context).slice(0, 8), 16) % 1_000_000) + 1;
}

export async function buildBundle(options: BuildBundleOptions): Promise<BundleBuildResult> {
  const root = resolve(options.root);
  const outDir = resolve(options.outDir);
  const inventory = sortInventory(options.inventory);
  const overrides = await loadLegacyOverrides(options.overridesPath ?? DEFAULT_OVERRIDES_PATH);
  const catalog = buildCatalog(inventory);
  const events: BundleEvent[] = [...catalog.events];
  const eventById = new Map(catalog.events.map((event) => [event.id, event]));
  const trackById = new Map(catalog.trackById);
  const roundChildByKey = new Map<string, BundleEvent>();
  const authors: BundleAuthor[] = [];
  const authorIds = new Set<string>();
  const officialAuthors = new Map<number, BundleAuthor>();

  const addAuthor = (author: BundleAuthor): void => {
    if (authorIds.has(author.id)) return;
    authorIds.add(author.id);
    authors.push(author);
  };

  for (let edition = 1; edition <= 10; edition += 1) {
    const official = buildOfficialAuthor(edition);
    officialAuthors.set(edition, official);
    addAuthor(official);
  }

  const works: BundleWork[] = [];
  const workAuthors: BundleWorkAuthor[] = [];
  const submissions: BundleSubmission[] = [];
  const submissionByEventWork = new Map<string, BundleSubmission>();
  const media: BundleMedia[] = [];
  const comments: BundleComment[] = [];
  const salonPosts: BundleSalonPost[] = [];
  const redirects: BundleRedirect[] = [];
  const skipped = new Map<string, SkipReason>();
  const skipCounts: Record<string, number> = {};
  const workClasses: Record<string, number> = {};
  const htmlByWorkId = new Map<string, string>();
  const mediaBytes = new Map<string, Uint8Array>();
  const mediaPaths = new Map<string, BundleMedia>();
  const usedStorageKeys = new Set<string>();
  const workTexts: ClockWork[] = [];
  const workVersionMetadata = new Map<string, WorkVersionMetadata>();
  const workClassByWorkId = new Map<string, string>();
  const originalTitleByWorkId = new Map<string, string>();
  const seenWorkIds = new Set<string>();
  const reviewTitles = new Set<string>();
  const rawReviewSheets: {
    sourceId: string;
    fileName: string;
    edition: number | null;
    trackHint: string | null;
    entries: readonly SheetReviewEntry[];
  }[] = [];
  const piiFindings = new Map<string, PiiFinding>();
  let residualPii = 0;
  let limitReached = false;
  let convertedWorkFiles = 0;
  const budget =
    options.limit !== undefined && options.limit > 0 ? options.limit : Number.POSITIVE_INFINITY;

  const markSkipped = (sourceId: string, reason: SkipReason): void => {
    if (skipped.has(sourceId)) return;
    skipped.set(sourceId, reason);
    skipCounts[reason] = (skipCounts[reason] ?? 0) + 1;
  };

  const addReport = (report: PiiReport): void => {
    for (const finding of report.findings) {
      const key = `${finding.sourceId}:${finding.kind}:${finding.masked}`;
      if (!piiFindings.has(key)) piiFindings.set(key, finding);
    }
    residualPii += report.highRiskFindings;
  };

  for (const entry of inventory) {
    if (entry.skipReason !== null) markSkipped(entry.sourceId, entry.skipReason);
  }

  const registerMedia = (input: {
    sourceId: string;
    ownerId: string;
    fileName: string;
    buffer: Uint8Array;
    bytesHash: string;
    extension: string;
    isBright: boolean;
  }): BundleMedia => {
    const bundlePath = `media/${input.bytesHash}.${input.extension}`;
    const ownerMediaKey = `${input.ownerId}:${bundlePath}`;
    const existing = mediaPaths.get(ownerMediaKey);
    if (existing !== undefined) return existing;
    const id = deterministicId("media", input.sourceId);
    const baseStorageKey = `legacy/${input.bytesHash}.${input.extension}`;
    const storageKey = usedStorageKeys.has(baseStorageKey)
      ? `legacy/${id}-${input.bytesHash}.${input.extension}`
      : baseStorageKey;
    usedStorageKeys.add(storageKey);
    const item: BundleMedia = {
      id,
      legacySourceId: input.sourceId,
      ownerType: "work",
      ownerId: input.ownerId,
      fileName: input.fileName,
      storageKey,
      mimeType: mimeTypeFor(input.extension),
      byteSize: input.buffer.byteLength,
      sha256: input.bytesHash,
      scope: "published",
      isBright: input.isBright,
      bundlePath,
    };
    media.push(item);
    mediaPaths.set(ownerMediaKey, item);
    if (!mediaBytes.has(bundlePath)) mediaBytes.set(bundlePath, input.buffer);
    return item;
  };

  const handleSheet = (
    sourceId: string,
    sheet: Awaited<ReturnType<typeof convertSource>>,
    meta: { edition: number | null; trackHint: string | null; fileName: string },
  ): void => {
    if (sheet.kind !== "sheet") return;
    addReport(sheet.sheet.report);
    if (sheet.sheet.kind === "word_frequency") {
      markSkipped(sourceId, "word_frequency_sheet");
      return;
    }
    if (sheet.sheet.kind === "rule_sheet") {
      markSkipped(sourceId, "d73_rule_sheet");
      return;
    }
    if (sheet.sheet.kind === "review") {
      for (const title of sheet.sheet.workTitles) reviewTitles.add(title);
      if (sheet.sheet.reviewEntries.length > 0) {
        rawReviewSheets.push({
          sourceId,
          fileName: meta.fileName,
          edition: meta.edition,
          trackHint: meta.trackHint,
          entries: sheet.sheet.reviewEntries,
        });
      }
    }
    markSkipped(sourceId, "converted_source");
  };

  const addSubmission = (
    work: BundleWork,
    edition: number,
    track: BundleEventTrack | null,
    event: BundleEvent | null,
  ): void => {
    if (track === null || event === null) return;
    submissions.push({
      id: deterministicId("submission", `${event.id}:${work.id}`),
      eventId: event.id,
      trackId: track.slug,
      workId: work.id,
      initialSubmittedAt: editionSubmittedAt(edition),
      advancementStatus: "none",
      sortOrder: submissions.length,
    });
    const submission = submissions[submissions.length - 1];
    if (submission !== undefined) {
      submissionByEventWork.set(`${event.id}\u0000${work.id}`, submission);
    }
  };

  const addWork = (input: {
    sourceId: string;
    fileName: string;
    edition: number | null;
    trackHint: string | null;
    title: string;
    subtitleHook: string;
    wordCount: number;
    layoutPreset: BundleWork["layoutPreset"];
    html: string;
    text: string;
    authorId: string;
    mediaSourceIds: readonly string[];
  }): BundleWork => {
    const workId = deterministicId("work", input.sourceId);
    const edition = input.edition ?? 0;
    const work: BundleWork = {
      id: workId,
      legacySourceId: input.sourceId,
      eventId: null,
      trackId: null,
      slug: `legacy-${edition}-${shortHash8(input.sourceId)}`,
      title: input.title,
      subtitleHook: input.subtitleHook,
      contentHtmlPath: `html/${workId}.html`,
      plainText: input.text,
      wordCount: input.wordCount,
      layoutPreset: input.layoutPreset,
      structureMode: "single",
      visibility: "published",
      allowRobotsIndex: 0,
      motifTag: "",
      publishedYearMonth: input.edition === null ? null : editionPublishedYearMonth(input.edition),
      mediaSourceIds: input.mediaSourceIds,
    };
    const event =
      input.edition === null ? null : resolveEventForSource(catalog, input.edition, input.sourceId);
    const track =
      input.edition === null
        ? null
        : resolveTrackForSource(catalog, input.edition, input.sourceId, input.trackHint);
    const resolved: BundleWork = {
      ...work,
      eventId: event?.id ?? null,
      trackId: track?.slug ?? null,
    };
    works.push(resolved);
    seenWorkIds.add(workId);
    originalTitleByWorkId.set(workId, input.title);
    htmlByWorkId.set(workId, input.html);
    workAuthors.push({
      id: deterministicId("work_author", `${workId}:${input.authorId}`),
      workId,
      authorId: input.authorId,
      sortOrder: 0,
      role: "owner",
      isRevealed: true,
    });
    if (input.edition !== null) addSubmission(resolved, input.edition, track, event);
    return resolved;
  };

  const processCandidate = async (candidate: WorkCandidate): Promise<boolean> => {
    if (convertedWorkFiles >= budget) {
      limitReached = true;
      return false;
    }
    const override = lookupWorkOverride(overrides.works, candidate.sourceId);
    if (override?.skipReason !== undefined) {
      if (!candidate.synthetic) markSkipped(candidate.sourceId, override.skipReason);
      return false;
    }
    if (
      override?.canonicalSourceId !== undefined &&
      override.canonicalSourceId !== candidate.sourceId
    ) {
      if (!candidate.synthetic) markSkipped(candidate.sourceId, "duplicate_work");
      return false;
    }

    let conversion: Awaited<ReturnType<typeof convertSource>>;
    try {
      conversion = await convertSource({
        sourceId: candidate.sourceId,
        fileName: candidate.fileName,
        extension: candidate.extension,
        buffer: candidate.buffer,
        fallbackTitle: override?.title ?? extractWorkTitle(candidate.fileName),
      });
    } catch (error) {
      if (isConversionError(error)) {
        if (!candidate.synthetic) markSkipped(candidate.sourceId, error.reason);
      } else if (!candidate.synthetic) {
        markSkipped(candidate.sourceId, "unsupported_type");
      }
      return false;
    }

    if (conversion.kind === "sheet") {
      if (!candidate.synthetic) {
        handleSheet(candidate.sourceId, conversion, {
          edition: candidate.edition,
          trackHint: candidate.trackHint,
          fileName: candidate.fileName,
        });
      }
      return false;
    }
    if (conversion.kind === "image") return false;

    const document = conversion.document;
    addReport(document.report);

    if (!candidate.synthetic && isReviewFileName(candidate.fileName)) {
      const entries = (
        document.reviewEntries ??
        extractTxtReviewEntries(document.text, candidate.sourceId, candidate.fileName)
      ).map((entry) => {
        const redacted = redactPii(entry.text, candidate.sourceId);
        addReport(redacted.report);
        return {
          ...entry,
          workTitle: redactPii(entry.workTitle, candidate.sourceId).text,
          reviewerLabel: redactPii(entry.reviewerLabel, candidate.sourceId).text,
          text: redacted.text,
        };
      });
      if (entries.length > 0) {
        rawReviewSheets.push({
          sourceId: candidate.sourceId,
          fileName: candidate.fileName,
          edition: candidate.edition,
          trackHint: candidate.trackHint,
          entries,
        });
      }
      markSkipped(candidate.sourceId, entries.length > 0 ? "converted_source" : "non_work");
      return false;
    }

    const text = document.text.trim();
    if (text.length === 0 && document.layoutPreset !== "pdf_spread") {
      if (!candidate.synthetic) markSkipped(candidate.sourceId, "empty_document");
      return false;
    }

    const sourceOrder = convertedWorkFiles;
    convertedWorkFiles += 1;

    const titleRedaction = redactPii(
      override?.title ?? (document.title.trim() || extractWorkTitle(candidate.fileName)),
      candidate.sourceId,
    );
    const title = titleRedaction.text.slice(0, 120);
    const bodyText = bodyTextForContentHash(document.text, title);
    const contentHash = bodyText.length > 0 ? sha256Hex(bodyText) : candidate.bytesHash;
    const subtitleHook = redactPii(override?.subtitleHook ?? "", candidate.sourceId).text.slice(
      0,
      120,
    );
    const authorRaw =
      override?.authorName ?? guessAuthorName(candidate.fileName) ?? ANONYMOUS_AUTHOR_NAME;
    const authorName = redactPii(authorRaw, candidate.sourceId).text.slice(0, 60);
    const owner = buildOwnerAuthor(candidate.sourceId, authorName);
    addAuthor(owner);

    const mediaSourceIds: string[] = [];
    if (candidate.extension === "pdf") {
      const item = registerMedia({
        sourceId: candidate.sourceId,
        ownerId: deterministicId("work", candidate.sourceId),
        fileName: candidate.fileName,
        buffer: candidate.buffer,
        bytesHash: candidate.bytesHash,
        extension: "pdf",
        isBright: false,
      });
      mediaSourceIds.push(item.legacySourceId);
    }
    const inlineMediaByHash = new Map<string, BundleMedia>();
    for (const image of document.inlineImages ?? []) {
      const extension = image.fileName.split(".").pop()?.toLowerCase() ?? "bin";
      const item = registerMedia({
        sourceId: `${candidate.sourceId}:inline:${image.sha256}`,
        ownerId: deterministicId("work", candidate.sourceId),
        fileName: image.fileName,
        buffer: image.data,
        bytesHash: image.sha256,
        extension,
        isBright: false,
      });
      inlineMediaByHash.set(image.sha256, item);
      mediaSourceIds.push(item.legacySourceId);
    }
    for (const match of document.html.matchAll(
      /data:(image\/(?:png|jpe?g|gif|webp|bmp|svg\+xml));base64,([A-Za-z0-9+/=\s]+)["']/giu,
    )) {
      const mimeType = match[1]?.toLowerCase();
      const base64 = match[2]?.replace(/\s+/gu, "");
      if (mimeType === undefined || base64 === undefined || base64.length === 0) continue;
      const data = new Uint8Array(Buffer.from(base64, "base64"));
      if (data.byteLength === 0) continue;
      const sha256 = sha256Hex(data);
      if (inlineMediaByHash.has(sha256)) continue;
      const extension = mimeType === "image/jpeg" ? "jpg" : mimeType.slice("image/".length);
      const item = registerMedia({
        sourceId: `${candidate.sourceId}:inline:${sha256}`,
        ownerId: deterministicId("work", candidate.sourceId),
        fileName: `inline-${sha256.slice(0, 12)}.${extension}`,
        buffer: data,
        bytesHash: sha256,
        extension,
        isBright: false,
      });
      inlineMediaByHash.set(sha256, item);
      mediaSourceIds.push(item.legacySourceId);
    }
    let bodyHtml = document.html;
    if (inlineMediaByHash.size > 0) {
      bodyHtml = bodyHtml.replace(
        /<img\b[^>]*\bsrc\s*=\s*["']data:(image\/(?:png|jpe?g|gif|webp|bmp|svg\+xml));base64,([A-Za-z0-9+/=\s]+)["'][^>]*>/giu,
        (tag: string, _mimeType: string, base64: string) => {
          const item = inlineMediaByHash.get(
            sha256Hex(Buffer.from(base64.replace(/\s+/gu, ""), "base64")),
          );
          if (item === undefined) return tag;
          const withoutSrc = tag.replace(/\s+src\s*=\s*["'][^"']*["']/iu, "");
          return withoutSrc.replace(/<img\b/iu, `<img data-media-id="${escapeHtml(item.id)}"`);
        },
      );
    }
    bodyHtml = bodyHtml.replace(/<img\b[^>]*>/giu, (tag: string) =>
      tag.replace(/\s+src\s*=\s*["']data:image\/[^"']*["']/iu, ""),
    );

    const html =
      document.layoutPreset === "pdf_spread"
        ? ""
        : workHtml(title.length > 0 ? title : "未命名稿件", bodyHtml);
    const work = addWork({
      sourceId: candidate.sourceId,
      fileName: candidate.fileName,
      edition: candidate.edition,
      trackHint: candidate.trackHint,
      title: title.length > 0 ? title : "未命名稿件",
      subtitleHook,
      wordCount: document.wordCount,
      layoutPreset: document.layoutPreset,
      html,
      text: document.text,
      authorId: owner.id,
      mediaSourceIds,
    });
    workVersionMetadata.set(candidate.sourceId, {
      bytesHash: candidate.bytesHash,
      contentHash,
      duplicateMarker: isDuplicateMarker(candidate.sourceId),
      embeddedMediaCount: embeddedMediaCount(candidate.buffer, candidate.extension),
      sourceOrder,
      extension: candidate.extension,
    });
    workClassByWorkId.set(work.id, candidate.extension);

    if (document.text.trim().length > 0) {
      workTexts.push({
        id: work.id,
        slug: work.slug,
        title: work.title,
        authorDisplayText: authorName,
        text: document.text,
      });
    }
    workClasses[candidate.extension] = (workClasses[candidate.extension] ?? 0) + 1;
    return true;
  };

  // 1) 普通作品文件（非归档、非图片）。
  for (const entry of inventory) {
    if (entry.skipReason !== null) continue;
    const extension = entry.extension;
    if (!["docx", "doc", "rtf", "txt", "pdf", "xlsx"].includes(extension)) continue;
    let buffer: Uint8Array;
    try {
      buffer = await readFile(join(root, entry.sourceId));
    } catch {
      markSkipped(entry.sourceId, "unsupported_type");
      continue;
    }
    const bytesHash = entry.sha256 ?? sha256Hex(buffer);
    await processCandidate({
      sourceId: entry.sourceId,
      fileName: basename(entry.sourceId),
      extension,
      buffer,
      bytesHash,
      edition: entry.edition,
      trackHint: entry.trackHint,
      roundCode: entry.roundCode,
      synthetic: false,
    });
  }

  // 2) 图片：仅保留未被标记为 non_work 的图像档案，跳过对战表等非作品图。
  const imagesByEdition = new Map<number, InventoryEntry[]>();
  for (const entry of inventory) {
    if (entry.skipReason !== null) continue;
    if (entry.extension !== "png" && entry.extension !== "jpg" && entry.extension !== "jpeg")
      continue;
    const imgOverride = lookupWorkOverride(overrides.works, entry.sourceId);
    if (imgOverride?.skipReason !== undefined && imgOverride.skipReason !== null) {
      markSkipped(entry.sourceId, imgOverride.skipReason);
      continue;
    }
    if (/对战表|规则|章程|日程|名单/u.test(entry.sourceId)) {
      markSkipped(entry.sourceId, "non_work");
      continue;
    }
    const edition = entry.edition ?? 0;
    const list = imagesByEdition.get(edition) ?? [];
    list.push(entry);
    imagesByEdition.set(edition, list);
  }
  for (const [edition, images] of [...imagesByEdition.entries()].sort((a, b) => a[0] - b[0])) {
    const first = images[0];
    if (!first) continue;
    const workId = deterministicId("work", first.sourceId);
    const galleryMedia: BundleMedia[] = [];
    for (const image of images) {
      let buffer: Uint8Array;
      try {
        buffer = await readFile(join(root, image.sourceId));
      } catch {
        markSkipped(image.sourceId, "unsupported_type");
        continue;
      }
      const prepared = await prepareImage(buffer, image.extension);
      const item = registerMedia({
        sourceId: image.sourceId,
        ownerId: workId,
        fileName: basename(image.sourceId),
        buffer: prepared.bytes,
        bytesHash: prepared.sha256,
        extension: image.extension,
        isBright: prepared.isBright,
      });
      galleryMedia.push(item);
    }
    if (galleryMedia.length === 0) continue;
    const title = `第${edition}届破晓图像档案`;
    const official = officialAuthors.get(edition) ?? buildOfficialAuthor(edition);
    addAuthor(official);
    addWork({
      sourceId: first.sourceId,
      fileName: basename(first.sourceId),
      edition,
      trackHint: "外场",
      title,
      subtitleHook: "",
      wordCount: 0,
      layoutPreset: "long_gallery",
      html: galleryHtml(title, galleryMedia),
      text: "",
      authorId: official.id,
      mediaSourceIds: galleryMedia.map((item) => item.legacySourceId),
    });
    workVersionMetadata.set(first.sourceId, {
      bytesHash: first.sha256 ?? "",
      contentHash: `gallery:${edition}:${first.sourceId}`,
      duplicateMarker: false,
      embeddedMediaCount: galleryMedia.length,
      sourceOrder: convertedWorkFiles,
      extension: "gallery",
    });
  }

  // 3) 归档包：先处理最大的（第四届破晓.rar），其余重复成员按内容哈希跳过。
  const archives = inventory
    .filter(
      (entry) =>
        entry.skipReason === null && (entry.extension === "rar" || entry.extension === "zip"),
    )
    .sort((a, b) => b.byteSize - a.byteSize || a.sourceId.localeCompare(b.sourceId, "en"));

  for (const entry of archives) {
    let buffer: Uint8Array;
    try {
      buffer = await readFile(join(root, entry.sourceId));
    } catch {
      markSkipped(entry.sourceId, "unsupported_type");
      continue;
    }
    let extraction;
    try {
      extraction = await extractArchive(buffer, entry.sourceId);
    } catch (error) {
      if (isConversionError(error)) markSkipped(entry.sourceId, error.reason);
      else markSkipped(entry.sourceId, "unsupported_type");
      continue;
    }

    let newContent = false;
    for (const member of extraction.members) {
      if (!isConvertibleArchiveMember(member.path)) continue;
      const extension = archiveExtension(member.path);
      if (extension === "png" || extension === "jpg" || extension === "jpeg") continue;
      const memberSourceId = `${entry.sourceId}::${member.path}`;
      const memberHash = sha256Hex(member.data);
      if (extension === "xlsx") {
        try {
          const sheet = await convertSource({
            sourceId: memberSourceId,
            fileName: basename(member.path),
            extension,
            buffer: member.data,
            fallbackTitle: extractWorkTitle(basename(member.path)),
          });
          if (sheet.kind === "sheet") {
            handleSheet(memberSourceId, sheet, {
              edition: entry.edition,
              trackHint: parseTrackHint(member.path) ?? entry.trackHint,
              fileName: basename(member.path),
            });
          }
        } catch {
          // 归档内表格失败不影响整包。
        }
        continue;
      }
      const processed = await processCandidate({
        sourceId: memberSourceId,
        fileName: basename(member.path),
        extension,
        buffer: member.data,
        bytesHash: memberHash,
        edition: entry.edition,
        trackHint: parseTrackHint(member.path) ?? entry.trackHint,
        roundCode: parseRoundCode(member.path) ?? entry.roundCode,
        synthetic: true,
      });
      if (processed) newContent = true;
    }
    markSkipped(entry.sourceId, newContent ? "converted_source" : "duplicate_package");
  }

  // 4) 版本择一与跨届精确去重：先完成全部转换，再按确定性规则剔除。
  const versionSelections: BundleDuplicateSelection[] = [];
  const contentHashSelections: BundleDuplicateSelection[] = [];
  const titleDisambiguations: BundleTitleDisambiguation[] = [];
  const similarTitleGroups: BundleSimilarTitleGroup[] = [];
  const inventorySourceIds = new Set(inventory.map((entry) => entry.sourceId));

  const removeWorks = (removedWorkIds: ReadonlySet<string>): void => {
    if (removedWorkIds.size === 0) return;
    for (let index = works.length - 1; index >= 0; index -= 1) {
      const work = works[index];
      if (work !== undefined && removedWorkIds.has(work.id)) works.splice(index, 1);
    }
    for (let index = workAuthors.length - 1; index >= 0; index -= 1) {
      const link = workAuthors[index];
      if (link !== undefined && removedWorkIds.has(link.workId)) workAuthors.splice(index, 1);
    }
    for (let index = submissions.length - 1; index >= 0; index -= 1) {
      const submission = submissions[index];
      if (submission !== undefined && removedWorkIds.has(submission.workId)) {
        submissions.splice(index, 1);
      }
    }
    for (let index = workTexts.length - 1; index >= 0; index -= 1) {
      const work = workTexts[index];
      if (work !== undefined && removedWorkIds.has(work.id)) workTexts.splice(index, 1);
    }
    for (const workId of removedWorkIds) htmlByWorkId.delete(workId);
    for (let index = media.length - 1; index >= 0; index -= 1) {
      const item = media[index];
      if (item === undefined || !removedWorkIds.has(item.ownerId)) continue;
      const remainingOwner = works.find((work) =>
        work.mediaSourceIds.includes(item.legacySourceId),
      );
      if (remainingOwner !== undefined) {
        const reassigned = { ...item, ownerId: remainingOwner.id };
        media[index] = reassigned;
        mediaPaths.delete(`${item.ownerId}:${item.bundlePath}`);
        mediaPaths.set(`${remainingOwner.id}:${item.bundlePath}`, reassigned);
      } else {
        media.splice(index, 1);
        mediaPaths.delete(`${item.ownerId}:${item.bundlePath}`);
        if (!media.some((other) => other.bundlePath === item.bundlePath)) {
          mediaBytes.delete(item.bundlePath);
        }
      }
    }
    for (let index = authors.length - 1; index >= 0; index -= 1) {
      const author = authors[index];
      if (
        author !== undefined &&
        author.legacySourceId.startsWith("owner:") &&
        !workAuthors.some((link) => link.authorId === author.id)
      ) {
        authors.splice(index, 1);
        authorIds.delete(author.id);
      }
    }
    for (const [workId, extension] of workClassByWorkId) {
      if (!removedWorkIds.has(workId)) continue;
      workClassByWorkId.delete(workId);
      const next = (workClasses[extension] ?? 1) - 1;
      if (next <= 0) delete workClasses[extension];
      else workClasses[extension] = next;
    }
  };

  const titleGroups = new Map<string, BundleWork[]>();
  for (const work of works) {
    if (work.eventId === null) continue;
    const normalized = normalizeTitle(work.title);
    if (normalized.length === 0) continue;
    const key = `${work.eventId}:${normalized}`;
    const bucket = titleGroups.get(key) ?? [];
    bucket.push(work);
    titleGroups.set(key, bucket);
  }
  for (const group of titleGroups.values()) {
    if (group.length < 2) continue;
    const ranked = [...group].sort((left, right) =>
      compareWorkVersions(left, right, workVersionMetadata),
    );
    const kept: BundleWork[] = [];
    const removed = new Set<string>();
    for (const candidate of ranked) {
      const candidateHash = workVersionMetadata.get(candidate.legacySourceId)?.contentHash ?? "";
      const duplicate = kept.find((canonical) => {
        const canonicalHash = workVersionMetadata.get(canonical.legacySourceId)?.contentHash ?? "";
        if (candidateHash.length > 0 && candidateHash === canonicalHash) return true;
        if (!sourceContextCompatible(candidate, canonical)) return false;
        const hasVersionEvidence =
          hasExplicitVersionEvidence(candidate.legacySourceId) ||
          hasExplicitVersionEvidence(canonical.legacySourceId);
        return (
          hasVersionEvidence && contentSimilarity(candidate.plainText, canonical.plainText) >= 0.8
        );
      });
      if (duplicate === undefined) {
        kept.push(candidate);
        continue;
      }
      removed.add(candidate.id);
      versionSelections.push({
        sourceId: candidate.legacySourceId,
        canonicalSourceId: duplicate.legacySourceId,
        eventId: candidate.eventId,
        normalizedTitle: normalizeTitle(candidate.title),
        contentHash: candidateHash,
        reason:
          candidateHash.length > 0 &&
          candidateHash === (workVersionMetadata.get(duplicate.legacySourceId)?.contentHash ?? "")
            ? "duplicate_content_hash"
            : duplicateRejectionReason(candidate, duplicate, workVersionMetadata),
      });
      if (inventorySourceIds.has(candidate.legacySourceId)) {
        markSkipped(candidate.legacySourceId, "duplicate_work");
      }
    }
    removeWorks(removed);
    if (kept.length < 2) continue;
    const usedLabels = new Set<string>();
    for (const work of kept) {
      const originalTitle = originalTitleByWorkId.get(work.id) ?? work.title;
      const baseLabel = sourceDisambiguationLabel(work.legacySourceId);
      let label = baseLabel;
      if (usedLabels.has(label)) label = `${baseLabel}-${shortHash8(work.legacySourceId)}`;
      usedLabels.add(label);
      const displayTitle = `${originalTitle}（${label}）`;
      const index = works.findIndex((item) => item.id === work.id);
      if (index >= 0) works[index] = { ...work, title: displayTitle };
      const textIndex = workTexts.findIndex((item) => item.id === work.id);
      if (textIndex >= 0 && workTexts[textIndex] !== undefined) {
        workTexts[textIndex] = { ...workTexts[textIndex]!, title: displayTitle };
      }
      titleDisambiguations.push({
        sourceId: work.legacySourceId,
        eventId: work.eventId,
        originalTitle,
        displayTitle,
        reason: sourceContextCompatible(kept[0]!, work)
          ? "same_title_distinct_content"
          : "same_title_distinct_context",
      });
    }
  }

  const sameEventContentGroups = new Map<string, BundleWork[]>();
  for (const work of works) {
    if (work.eventId === null) continue;
    const contentHash = workVersionMetadata.get(work.legacySourceId)?.contentHash ?? "";
    if (contentHash.length === 0) continue;
    const key = `${work.eventId}\u0000${contentHash}`;
    const bucket = sameEventContentGroups.get(key) ?? [];
    bucket.push(work);
    sameEventContentGroups.set(key, bucket);
  }
  for (const group of sameEventContentGroups.values()) {
    if (group.length < 2) continue;
    const byTitle = new Map<string, BundleWork[]>();
    for (const work of group) {
      const normalizedTitle = normalizeTitle(originalTitleByWorkId.get(work.id) ?? work.title);
      const key = normalizedTitle.length > 0 ? `title:${normalizedTitle}` : `source:${work.id}`;
      const bucket = byTitle.get(key) ?? [];
      bucket.push(work);
      byTitle.set(key, bucket);
    }
    for (const titleGroup of byTitle.values()) {
      if (titleGroup.length < 2) continue;
      const ranked = [...titleGroup].sort((left, right) =>
        compareWorkVersions(left, right, workVersionMetadata),
      );
      const canonical = ranked[0];
      if (canonical === undefined) continue;
      const removed = new Set<string>();
      for (const rejected of ranked.slice(1)) {
        removed.add(rejected.id);
        versionSelections.push({
          sourceId: rejected.legacySourceId,
          canonicalSourceId: canonical.legacySourceId,
          eventId: rejected.eventId,
          normalizedTitle: normalizeTitle(originalTitleByWorkId.get(rejected.id) ?? rejected.title),
          contentHash: workVersionMetadata.get(rejected.legacySourceId)?.contentHash ?? "",
          reason: "duplicate_content_hash",
        });
        if (inventorySourceIds.has(rejected.legacySourceId)) {
          markSkipped(rejected.legacySourceId, "duplicate_work");
        }
      }
      removeWorks(removed);
      if (removed.size > 0) {
        const canonicalTitle = originalTitleByWorkId.get(canonical.id) ?? canonical.title;
        const workIndex = works.findIndex((work) => work.id === canonical.id);
        if (workIndex >= 0 && works[workIndex] !== undefined) {
          works[workIndex] = { ...works[workIndex]!, title: canonicalTitle };
        }
        const textIndex = workTexts.findIndex((work) => work.id === canonical.id);
        if (textIndex >= 0 && workTexts[textIndex] !== undefined) {
          workTexts[textIndex] = { ...workTexts[textIndex]!, title: canonicalTitle };
        }
        for (let index = titleDisambiguations.length - 1; index >= 0; index -= 1) {
          if (titleDisambiguations[index]?.sourceId === canonical.legacySourceId) {
            titleDisambiguations.splice(index, 1);
          }
        }
      }
    }
    const remaining = group.filter((work) => works.some((item) => item.id === work.id));
    if (
      new Set(
        remaining.map((work) => normalizeTitle(originalTitleByWorkId.get(work.id) ?? work.title)),
      ).size < 2
    ) {
      continue;
    }
    const ranked = [...remaining].sort((left, right) =>
      compareWorkVersions(left, right, workVersionMetadata),
    );
    const canonical = ranked[0];
    if (canonical === undefined) continue;
    for (const rejected of ranked.slice(1)) {
      contentHashSelections.push({
        sourceId: rejected.legacySourceId,
        canonicalSourceId: canonical.legacySourceId,
        eventId: rejected.eventId,
        normalizedTitle: normalizeTitle(rejected.title),
        contentHash: workVersionMetadata.get(rejected.legacySourceId)?.contentHash ?? "",
        reason: "duplicate_content_hash",
      });
    }
  }
  const remainingSourceIds = new Set(works.map((work) => work.legacySourceId));
  for (let index = titleDisambiguations.length - 1; index >= 0; index -= 1) {
    const item = titleDisambiguations[index];
    if (item !== undefined && !remainingSourceIds.has(item.sourceId)) {
      titleDisambiguations.splice(index, 1);
    }
  }

  // 同一届次内的跨活动重复归档：历届「冬活/夏活原稿」与「预赛/第 N 轮」常是同一份稿件
  // 被复制到两个目录，正文 hash 完全一致。此时保留一个 work，把其余作品的投稿改挂到它名下
  // （event_submissions 允许一稿多活动），跨届（edition 不同）与同名不同正文都不受影响。
  // 若被合并作品与保留作品在同一活动下已各有投稿，保守跳过，避免丢失评议绑定。
  const editionContentGroups = new Map<string, BundleWork[]>();
  for (const work of works) {
    if (work.eventId === null) continue;
    const edition = eventById.get(work.eventId)?.editionNumber ?? null;
    if (edition === null) continue;
    const contentHash = workVersionMetadata.get(work.legacySourceId)?.contentHash ?? "";
    if (contentHash.length === 0) continue;
    const key = `${edition}\u0000${contentHash}`;
    const bucket = editionContentGroups.get(key) ?? [];
    bucket.push(work);
    editionContentGroups.set(key, bucket);
  }
  for (const group of editionContentGroups.values()) {
    if (group.length < 2) continue;
    const ranked = [...group].sort((left, right) =>
      compareWorkVersions(left, right, workVersionMetadata),
    );
    const canonical = ranked[0];
    if (canonical === undefined) continue;
    const mergedMediaSourceIds = new Set(canonical.mediaSourceIds);
    const removed = new Set<string>();
    for (const rejected of ranked.slice(1)) {
      const rejectedSubmissions = submissions.filter((item) => item.workId === rejected.id);
      const hasEventConflict = rejectedSubmissions.some((item) =>
        submissions.some(
          (other) => other.workId === canonical.id && other.eventId === item.eventId,
        ),
      );
      if (hasEventConflict) continue;
      removed.add(rejected.id);
      for (const sourceId of rejected.mediaSourceIds) mergedMediaSourceIds.add(sourceId);
      for (const submission of rejectedSubmissions) {
        submissionByEventWork.delete(`${submission.eventId}\u0000${rejected.id}`);
        const index = submissions.indexOf(submission);
        if (index < 0) continue;
        submissions[index] = { ...submission, workId: canonical.id };
        submissionByEventWork.set(
          `${submission.eventId}\u0000${canonical.id}`,
          submissions[index]!,
        );
      }
      versionSelections.push({
        sourceId: rejected.legacySourceId,
        canonicalSourceId: canonical.legacySourceId,
        eventId: rejected.eventId,
        normalizedTitle: normalizeTitle(originalTitleByWorkId.get(rejected.id) ?? rejected.title),
        contentHash: workVersionMetadata.get(rejected.legacySourceId)?.contentHash ?? "",
        reason: "duplicate_content_hash",
      });
      if (inventorySourceIds.has(rejected.legacySourceId)) {
        markSkipped(rejected.legacySourceId, "duplicate_work");
      }
    }
    if (removed.size === 0) continue;
    const canonicalIndex = works.findIndex((work) => work.id === canonical.id);
    const current = canonicalIndex >= 0 ? works[canonicalIndex] : undefined;
    if (current !== undefined) {
      works[canonicalIndex] = { ...current, mediaSourceIds: [...mergedMediaSourceIds] };
    }
    removeWorks(removed);
  }

  const contentGroups = new Map<string, BundleWork[]>();
  for (const work of works) {
    if (work.eventId === null) continue;
    const contentHash = workVersionMetadata.get(work.legacySourceId)?.contentHash ?? "";
    if (contentHash.length === 0) continue;
    const bucket = contentGroups.get(contentHash) ?? [];
    bucket.push(work);
    contentGroups.set(contentHash, bucket);
  }
  for (const group of contentGroups.values()) {
    if (group.length < 2 || new Set(group.map((work) => work.eventId)).size < 2) continue;
    const ranked = [...group].sort((left, right) =>
      compareWorkVersions(left, right, workVersionMetadata),
    );
    const canonical = ranked[0];
    if (canonical === undefined) continue;
    for (const rejected of ranked.slice(1)) {
      contentHashSelections.push({
        sourceId: rejected.legacySourceId,
        canonicalSourceId: canonical.legacySourceId,
        eventId: rejected.eventId,
        normalizedTitle: normalizeTitle(rejected.title),
        contentHash: workVersionMetadata.get(rejected.legacySourceId)?.contentHash ?? "",
        reason: "duplicate_content_hash",
      });
    }
  }

  const similarParents = works.map((_, index) => index);
  const findParent = (index: number): number => {
    let current = index;
    while (similarParents[current] !== current) {
      current = similarParents[current] ?? current;
    }
    return current;
  };
  const union = (left: number, right: number): void => {
    const leftParent = findParent(left);
    const rightParent = findParent(right);
    if (leftParent !== rightParent) similarParents[rightParent] = leftParent;
  };
  for (let leftIndex = 0; leftIndex < works.length; leftIndex += 1) {
    const left = works[leftIndex];
    if (left === undefined || left.eventId === null) continue;
    const leftTitle = normalizeTitle(left.title);
    if (leftTitle.length < 4) continue;
    for (let rightIndex = leftIndex + 1; rightIndex < works.length; rightIndex += 1) {
      const right = works[rightIndex];
      if (right === undefined || right.eventId === null || right.eventId === left.eventId) {
        continue;
      }
      const rightTitle = normalizeTitle(right.title);
      if (rightTitle.length < 4) continue;
      if (titleSimilarity(leftTitle, rightTitle) >= 0.9) union(leftIndex, rightIndex);
    }
  }
  const similarBuckets = new Map<number, BundleWork[]>();
  for (const [index, work] of works.entries()) {
    const parent = findParent(index);
    const bucket = similarBuckets.get(parent) ?? [];
    bucket.push(work);
    similarBuckets.set(parent, bucket);
  }
  for (const bucket of similarBuckets.values()) {
    if (bucket.length < 2) continue;
    const sorted = [...bucket].sort((left, right) =>
      left.legacySourceId.localeCompare(right.legacySourceId, "en"),
    );
    let similarity = 1;
    for (let leftIndex = 0; leftIndex < sorted.length; leftIndex += 1) {
      for (let rightIndex = leftIndex + 1; rightIndex < sorted.length; rightIndex += 1) {
        const left = sorted[leftIndex];
        const right = sorted[rightIndex];
        if (left === undefined || right === undefined) continue;
        similarity = Math.min(
          similarity,
          titleSimilarity(normalizeTitle(left.title), normalizeTitle(right.title)),
        );
      }
    }
    similarTitleGroups.push({
      similarity,
      works: sorted.map((work) => ({
        sourceId: work.legacySourceId,
        eventId: work.eventId,
        title: work.title,
      })),
    });
  }
  similarTitleGroups.sort((left, right) =>
    (left.works[0]?.sourceId ?? "").localeCompare(right.works[0]?.sourceId ?? "", "en"),
  );
  versionSelections.sort((left, right) =>
    `${left.eventId}:${left.sourceId}`.localeCompare(`${right.eventId}:${right.sourceId}`, "en"),
  );
  contentHashSelections.sort((left, right) =>
    `${left.eventId}:${left.sourceId}`.localeCompare(`${right.eventId}:${right.sourceId}`, "en"),
  );
  titleDisambiguations.sort((left, right) =>
    `${left.eventId}:${left.sourceId}`.localeCompare(`${right.eventId}:${right.sourceId}`, "en"),
  );

  // 5) WXR（源目录当前缺失 → 空数组）。
  const wxrEntry = inventory.find(
    (entry) => entry.extension === "xml" && /网站残骸/u.test(entry.sourceId),
  );
  const wxrPath = wxrEntry ? join(root, wxrEntry.sourceId) : join(root, "网站残骸.xml");
  const wxrXml = await readOptional(wxrPath);
  if (wxrXml !== null) {
    const workRefs: WxrWorkRef[] = works.map((work) => ({
      id: work.id,
      slug: work.slug,
      title: work.title,
    }));
    const parsed = parseWxr(wxrXml, workRefs);
    const commentIds = new Set(comments.map((comment) => comment.id));
    for (const comment of parsed.comments) {
      if (!commentIds.has(comment.id)) {
        commentIds.add(comment.id);
        comments.push(comment);
      }
    }
    const salonIds = new Set(salonPosts.map((post) => post.id));
    for (const post of parsed.salonPosts) {
      if (!salonIds.has(post.id)) {
        salonIds.add(post.id);
        salonPosts.push(post);
      }
    }
    const redirectPaths = new Set(redirects.map((redirect) => redirect.oldPath));
    for (const redirect of parsed.redirects) {
      if (!redirectPaths.has(redirect.oldPath)) {
        redirectPaths.add(redirect.oldPath);
        redirects.push(redirect);
      }
    }
    if (wxrEntry) markSkipped(wxrEntry.sourceId, "converted_source");
  }

  // 4.5) 历史评议：在全部作品/投稿落定后做同届标题映射，保持 deterministic id。
  const reviewRows: BundleReview[] = [];
  const reviewPostscripts: BundleReviewPostscript[] = [];
  const eventJudges: BundleEventJudge[] = [];
  const unresolvedReviews: BundleUnresolvedReview[] = [];
  let sameEditionBindings = 0;
  const pendingAuthorReplies: {
    sourceId: string;
    entry: SheetReviewEntry;
    work: BundleWork;
    event: BundleEvent;
    track: { id: string; slug: string };
  }[] = [];
  const eventJudgeByKey = new Map<string, BundleEventJudge>();
  const reviewTitleKeys = (title: string): string[] => {
    const cleaned = extractWorkTitle(title).replace(
      /^(?:原名|原题|作品名|题目|篇名)\s*[:：]\s*/u,
      "",
    );
    const forms = [
      cleaned,
      ...cleaned.split(/(?:又名|原名|原题|别名|[\/／])/u).map((part) => part.trim()),
    ];
    return [...new Set(forms.map(normalizeTitle).filter((key) => key.length > 0))];
  };
  const isSubstantiveReviewText = (text: string): boolean => {
    const trimmed = text.trim();
    if (trimmed.length === 0) return false;
    if (!/[\p{L}\p{N}]/u.test(trimmed)) return false;
    if (
      ARITHMETIC_FORMULA_REVIEW_PATTERN.test(trimmed) ||
      EXCEL_ERROR_REVIEW_PATTERN.test(trimmed) ||
      /^(?:作品|题目|篇名)[\/／\s]*(?:评委|评议人|评论人)/u.test(trimmed) ||
      /^(?:说明|规则|备注|评分|投票|晋级|组别|分组|作品|题目|篇名|评委|评议人|评论人|编号|序号|名单|结果|总分|票数|名次|奖项|一等奖|二等奖|三等奖|优秀奖|原作|原稿|改写稿|改编作)(?:[:：]|$)/u.test(
        trimmed,
      ) ||
      /^(?:\d+(?:\.\d+)?分?|通过|不通过|晋级|淘汰|弃权|[★☆]+)$/u.test(trimmed) ||
      /^(?:[A-Z]\d+(?:\s+[A-Z]\d+)*\s*)?晋级/u.test(trimmed) ||
      /^(?:胜者组|败者组|四强|半决赛|决赛|三进二|二进一).*(?:总票数|弃权|晋级)/u.test(trimmed) ||
      /^(?:总票数|票数|弃权|晋级|淘汰)(?:[:：]|$)/u.test(trimmed) ||
      /^(?:大众评审得分|评审得分|总分|评分规则|选择规则|系数评定|说明|备注)(?:[:：]|$)/u.test(
        trimmed,
      )
    ) {
      return false;
    }
    return true;
  };
  const uniqueWorks = (buckets: readonly (BundleWork | readonly BundleWork[])[]): BundleWork[] => {
    const byId = new Map<string, BundleWork>();
    for (const bucket of buckets) {
      const items = Array.isArray(bucket) ? bucket : [bucket];
      for (const work of items) byId.set(work.id, work);
    }
    return [...byId.values()];
  };
  const worksByEventTitle = new Map<string, BundleWork[]>();
  const worksByTitle = new Map<string, BundleWork[]>();
  for (const work of works) {
    const titles = new Set([work.title, originalTitleByWorkId.get(work.id) ?? work.title]);
    const keys = new Set([...titles].flatMap(reviewTitleKeys));
    for (const key of keys) {
      if (key.length === 0) continue;
      const globalBucket = worksByTitle.get(key) ?? [];
      globalBucket.push(work);
      worksByTitle.set(key, globalBucket);
      if (work.eventId === null) continue;
      const eventKey = `${work.eventId}:${key}`;
      const eventBucket = worksByEventTitle.get(eventKey) ?? [];
      eventBucket.push(work);
      worksByEventTitle.set(eventKey, eventBucket);
    }
  }
  const workTitleKeys = (work: BundleWork): string[] =>
    reviewTitleKeys(work.title).concat(
      reviewTitleKeys(originalTitleByWorkId.get(work.id) ?? work.title),
    );
  /** 届次事件族：同一 root（父事件）下的父事件与全部轮次子事件共享作品标题空间。 */
  const eventFamily = (eventId: string): string[] => {
    const event = eventById.get(eventId);
    const root = event?.parentEventId ?? eventId;
    const ids = [root];
    for (const [id, candidate] of eventById) {
      if (candidate.parentEventId === root) ids.push(id);
    }
    return ids;
  };
  const findWorkByTitle = (
    title: string,
    eventId: string,
    trackHint?: string | null,
  ): BundleWork | null => {
    const keys = reviewTitleKeys(title);
    if (keys.length === 0) return null;
    const family = eventFamily(eventId);
    const exact = uniqueWorks(
      keys.flatMap((key) => family.map((id) => worksByEventTitle.get(`${id}:${key}`) ?? [])),
    );
    if (exact.length === 1) return exact[0] ?? null;
    if (exact.length > 1) {
      if (trackHint === undefined || trackHint === null) return null;
      const event = catalog.eventById.get(eventId);
      const byHint = exact.filter((work) => {
        if (event === undefined) return false;
        const hintedTrack = resolveTrackForSource(
          catalog,
          event.editionNumber ?? 0,
          work.legacySourceId,
          trackHint,
        );
        return hintedTrack?.slug === work.trackId;
      });
      return byHint.length === 1 ? (byHint[0] ?? null) : null;
    }
    // 同届跨活动回退：同一届次中「预赛 / 正式活动 / 友谊赛」分处独立事件，
    // 但作品源文件可被 canonicalSourceId 归并到另一活动。标题在本届内唯一时，
    // 视为同一作品，并由评议事件补建该届投稿（event_submissions 允许一稿多事件）。
    const localEvent = eventById.get(eventId);
    const localEdition = localEvent?.editionNumber ?? null;
    if (localEdition !== null) {
      const sameEdition = uniqueWorks(keys.map((key) => worksByTitle.get(key) ?? [])).filter(
        (work) => {
          if (work.eventId === null) return false;
          const workEvent = eventById.get(work.eventId);
          return (workEvent?.editionNumber ?? null) === localEdition;
        },
      );
      if (sameEdition.length === 1) {
        sameEditionBindings += 1;
        return sameEdition[0] ?? null;
      }
    }
    if (keys.some((key) => key.length < 4)) return null;
    let candidates = works.filter((work) => work.eventId !== null && family.includes(work.eventId));
    if (trackHint !== undefined && trackHint !== null) {
      const event = catalog.eventById.get(eventId);
      const hinted = candidates.filter((work) => {
        if (event === undefined) return false;
        return (
          resolveTrackForSource(catalog, event.editionNumber ?? 0, work.legacySourceId, trackHint)
            ?.slug === work.trackId
        );
      });
      if (hinted.length > 0) candidates = hinted;
    }
    let bestDelta = Number.POSITIVE_INFINITY;
    let best: BundleWork[] = [];
    for (const work of candidates) {
      const deltas = workTitleKeys(work).flatMap((candidate) =>
        keys.flatMap((key) => {
          if (candidate.length === 0 || key.length === 0) return [];
          if (!candidate.includes(key) && !key.includes(candidate)) return [];
          const shortest = Math.min(candidate.length, key.length);
          const longest = Math.max(candidate.length, key.length);
          if (shortest < 4 || shortest / longest < 0.6) return [];
          return [Math.abs(candidate.length - key.length)];
        }),
      );
      if (deltas.length === 0) continue;
      const delta = Math.min(...deltas);
      if (delta < bestDelta) {
        bestDelta = delta;
        best = [work];
      } else if (delta === bestDelta) {
        best.push(work);
      }
    }
    return best.length === 1 ? (best[0] ?? null) : null;
  };
  const titleCandidateAudit = (
    title: string,
    eventId: string,
  ): { exactEvent: BundleWork[]; exactGlobal: BundleWork[]; substring: BundleWork[] } => {
    const keys = reviewTitleKeys(title);
    const family = eventFamily(eventId);
    const exactEvent = uniqueWorks(
      keys.flatMap((key) => family.map((id) => worksByEventTitle.get(`${id}:${key}`) ?? [])),
    );
    const exactGlobal = uniqueWorks(keys.map((key) => worksByTitle.get(key) ?? []));
    const substring = uniqueWorks(
      keys.length === 0
        ? []
        : works
            .filter((work) => work.eventId !== null && family.includes(work.eventId))
            .filter((work) =>
              workTitleKeys(work).some((candidate) =>
                keys.some(
                  (key) =>
                    candidate.length > 0 &&
                    key.length > 0 &&
                    (candidate.includes(key) || key.includes(candidate)),
                ),
              ),
            ),
    );
    return { exactEvent, exactGlobal, substring };
  };
  const judgeFor = (
    event: BundleEvent,
    label: string,
    anonymous: boolean,
    sourceId: string,
    sheetName: string,
    cellKey: string,
  ): BundleEventJudge => {
    let legacySourceId: string;
    let judgePersonaAlias: string;
    if (anonymous) {
      const slot = stableAnonymousSlot(label, sourceId, sheetName, cellKey);
      legacySourceId = `${event.slug}:anon_judge:${slot}`;
      judgePersonaAlias = `匿名校验员${String(slot).padStart(2, "0")}`;
    } else {
      judgePersonaAlias = label.trim().length > 0 ? label.trim() : "评议人";
      legacySourceId = `${event.slug}:judge:${judgePersonaAlias}`;
    }
    const mapKey = `${event.id}:${legacySourceId}`;
    const existing = eventJudgeByKey.get(mapKey);
    if (existing) return existing;
    const judge: BundleEventJudge = {
      id: deterministicId("event_judge", legacySourceId),
      eventId: event.id,
      legacySourceId,
      judgePersonaAlias,
      ...(anonymous &&
      (!isGenericJudgeLabel(label) ||
        label.trim().length === 0 ||
        /^(?:评委ID|评委名|DOCX评议|评审投票理由)$/u.test(label.trim()))
        ? {}
        : { legacyReviewerLabel: label }),
      sortOrder: eventJudges.length + 1,
    };
    eventJudges.push(judge);
    eventJudgeByKey.set(mapKey, judge);
    return judge;
  };
  const ensureRoundChild = (baseEvent: BundleEvent, roundCode: string): BundleEvent => {
    const key = `${baseEvent.id}\u0000${roundCode}`;
    const existing = roundChildByKey.get(key);
    if (existing !== undefined) return existing;
    const roundOrder: Readonly<Record<string, number>> = { hard_sf: 1, soft_sf: 2, fantasy: 3 };
    const child = buildRoundChildEvent(
      baseEvent,
      roundCode,
      baseEvent.sortOrder + 1000 + (roundOrder[roundCode] ?? 99),
    );
    events.push(child);
    eventById.set(child.id, child);
    roundChildByKey.set(key, child);
    for (const track of child.tracks) trackById.set(track.slug, track);
    return child;
  };
  const ensureRoundSubmission = (
    event: BundleEvent,
    track: BundleEventTrack,
    work: BundleWork,
    edition: number,
  ): BundleSubmission => {
    const key = `${event.id}\u0000${work.id}`;
    const existing = submissionByEventWork.get(key);
    if (existing !== undefined) return existing;
    const submission: BundleSubmission = {
      id: deterministicId("submission", key),
      eventId: event.id,
      trackId: track.slug,
      workId: work.id,
      initialSubmittedAt: editionSubmittedAt(edition),
      advancementStatus: "none",
      sortOrder: submissions.length,
    };
    submissions.push(submission);
    submissionByEventWork.set(key, submission);
    return submission;
  };
  for (const raw of rawReviewSheets) {
    if (raw.edition === null) continue;
    const localEvent =
      resolveEventForSource(catalog, raw.edition, raw.sourceId) ??
      catalog.eventByEdition.get(raw.edition) ??
      null;
    if (localEvent === null) continue;
    for (const entry of raw.entries) {
      if (!isSubstantiveReviewText(entry.text)) continue;
      const sheetTrackHint = /科幻组/u.test(entry.sheetName)
        ? "科幻组"
        : /奇幻组/u.test(entry.sheetName)
          ? "奇幻组"
          : /文学组/u.test(entry.sheetName)
            ? "文学组"
            : /友谊赛/u.test(entry.sheetName)
              ? "友谊赛"
              : null;
      const sheetHint = /外场/u.test(entry.sheetName) ? "外场" : (sheetTrackHint ?? raw.trackHint);
      const work = findWorkByTitle(entry.workTitle, localEvent.id, sheetHint);
      if (work === null) {
        const audit = titleCandidateAudit(entry.workTitle, localEvent.id);
        const candidates = uniqueWorks([audit.exactEvent, audit.exactGlobal, audit.substring]);
        const ambiguous =
          audit.exactEvent.length > 1 || audit.exactGlobal.length > 1 || audit.substring.length > 1;
        const normalizedBody = entry.text.trim();
        unresolvedReviews.push({
          sourceId: raw.sourceId,
          sheetName: entry.sheetName,
          cellKey: entry.cellKey,
          workTitle: entry.workTitle,
          reason: ambiguous ? "ambiguous_title" : "unmatched_title",
          bodyExcerpt: normalizedBody.slice(0, 240),
          bodyText: normalizedBody,
          bodySha256: sha256Hex(normalizedBody),
          eventId: localEvent.id,
          trackHint: sheetHint,
          candidateCount: candidates.length,
          candidateTitles: candidates.slice(0, 12).map((candidate) => candidate.title),
          detail: `event_exact=${audit.exactEvent.length};global_exact=${audit.exactGlobal.length};event_substring=${audit.substring.length};keys=${reviewTitleKeys(entry.workTitle).join("|")}`,
        });
      }
      const sourceRoundEvent = localEvent.parentEventId !== null ? localEvent : null;
      const event =
        sourceRoundEvent ??
        (work?.eventId !== null && work?.eventId !== undefined
          ? catalog.eventById.get(work.eventId)
          : null) ??
        localEvent;
      const workTrack =
        work?.trackId !== null && work?.trackId !== undefined
          ? (catalog.trackById.get(work.trackId) ?? null)
          : null;
      const track =
        workTrack ??
        resolveTrackForSource(catalog, event.editionNumber ?? 0, raw.sourceId, sheetHint) ??
        catalog.tracksByEvent.get(event.id)?.[0];
      if (track === null || track === undefined) continue;
      if (entry.isWorkAuthorReply === true) {
        if (work !== null)
          pendingAuthorReplies.push({ sourceId: raw.sourceId, entry, work, event, track });
        continue;
      }
      const split = splitReviewPostscripts(entry.text);
      const reviewerLabel = entry.reviewerLabel.trim();
      const titleRoundCode =
        resolveLongReviewRoundCode(entry.workTitle) ??
        resolveLongReviewRoundCode(work?.title ?? "");
      const thematicRoundCode =
        sourceRoundEvent === null &&
        event.category === "powlshaw_main" &&
        event.parentEventId === null &&
        split.body.length > 10_000
          ? work === null
            ? resolveLongReviewRoundCode(split.body)
            : titleRoundCode
          : null;
      const reviewEvent =
        sourceRoundEvent ??
        (thematicRoundCode === null ? event : ensureRoundChild(event, thematicRoundCode));
      const isRoundReview = reviewEvent.parentEventId !== null;
      const reviewTrack = !isRoundReview
        ? track
        : (reviewEvent.tracks.find((candidate) => candidate.slug === track.slug) ??
          reviewEvent.tracks[0] ??
          track);
      const freeSignature = /^(?:原作者|作者|原作)评议$/u.test(reviewerLabel);
      const noiseLabel = isNonJudgeNoiseLabel(reviewerLabel);
      const bindJudge =
        !freeSignature &&
        !noiseLabel &&
        ((reviewEvent.editionNumber ?? 0) <= 3 || isGenericJudgeLabel(reviewerLabel));
      const judge = bindJudge
        ? judgeFor(reviewEvent, reviewerLabel, true, raw.sourceId, entry.sheetName, entry.cellKey)
        : null;
      const reviewId = deterministicId(
        "review",
        `${raw.sourceId}:${entry.sheetName}:${entry.cellKey}`,
      );
      const legacySourceId = `${raw.sourceId}::${entry.sheetName}::${entry.cellKey}`;
      const submissionId = work
        ? isRoundReview
          ? ensureRoundSubmission(reviewEvent, reviewTrack, work, reviewEvent.editionNumber ?? 0).id
          : (submissionByEventWork.get(`${event.id}\u0000${work.id}`)?.id ??
            ensureRoundSubmission(event, reviewTrack, work, event.editionNumber ?? 0).id)
        : null;
      const judgeKey = judge?.id ?? `free:${entry.reviewerLabel.trim()}`;
      const importDedupHash = sha256Hex(
        submissionId !== null
          ? `${reviewEvent.id}\u0000${reviewTrack.slug}\u0000${work?.id ?? ""}\u0000${judgeKey}\u0000${judge === null ? split.body : ""}`
          : `${reviewEvent.id}\u0000${reviewTrack.slug}\u0000${judgeKey}\u0000${split.body}`,
      );
      const publishedDateLabel = `${2016 + (reviewEvent.editionNumber ?? 0)}-01-01`;
      reviewRows.push({
        id: reviewId,
        legacySourceId,
        eventId: reviewEvent.id,
        trackId: reviewTrack.slug,
        submissionId,
        judgeId: judge?.id ?? null,
        judgeDisplayName:
          judge?.judgePersonaAlias ??
          (noiseLabel ? "历史评议" : reviewerLabel.length > 0 ? reviewerLabel : "历史评议"),
        bodyMarkdown: split.body,
        passVote: null,
        isLongReview: countWords(split.body) >= 240 ? 1 : 0,
        importDedupHash,
        reviewerUserId: null,
        publishedDateLabel,
        secondsCount: 0,
      });
      for (const [index, postscript] of split.postscripts.entries()) {
        reviewPostscripts.push({
          id: deterministicId(
            "review_postscript",
            `${reviewId}:${index}:${postscript.displayAlias}`,
          ),
          reviewId,
          legacySourceId: `${legacySourceId}::postscript:${index}`,
          displayAlias: postscript.displayAlias,
          contentText: postscript.contentText,
          isWorkAuthor: 0,
          createdAt: `${publishedDateLabel}T00:00:00.000Z`,
        });
      }
    }
  }
  const reviewDedupGroups = new Map<string, BundleReview[]>();
  for (const review of reviewRows) {
    const bucket = reviewDedupGroups.get(review.importDedupHash) ?? [];
    bucket.push(review);
    reviewDedupGroups.set(review.importDedupHash, bucket);
  }
  const discardedReviewIds = new Set<string>();
  for (const bucket of reviewDedupGroups.values()) {
    if (bucket.length < 2) continue;
    const ranked = [...bucket].sort(
      (left, right) =>
        right.bodyMarkdown.length - left.bodyMarkdown.length ||
        left.legacySourceId.localeCompare(right.legacySourceId, "en"),
    );
    for (const duplicate of ranked.slice(1)) discardedReviewIds.add(duplicate.id);
  }
  if (discardedReviewIds.size > 0) {
    for (let index = reviewRows.length - 1; index >= 0; index -= 1) {
      const review = reviewRows[index];
      if (review !== undefined && discardedReviewIds.has(review.id)) reviewRows.splice(index, 1);
    }
    for (let index = reviewPostscripts.length - 1; index >= 0; index -= 1) {
      const postscript = reviewPostscripts[index];
      if (postscript !== undefined && discardedReviewIds.has(postscript.reviewId)) {
        reviewPostscripts.splice(index, 1);
      }
    }
  }
  const reviewsBySubmission = new Map<string, BundleReview[]>();
  for (const review of reviewRows) {
    if (review.submissionId === null) continue;
    const bucket = reviewsBySubmission.get(review.submissionId) ?? [];
    bucket.push(review);
    reviewsBySubmission.set(review.submissionId, bucket);
  }
  for (const pending of pendingAuthorReplies) {
    const rootEventId = pending.event.parentEventId ?? pending.event.id;
    const candidateSubmissions = submissions.filter((submission) => {
      if (submission.workId !== pending.work.id) return false;
      const submissionEvent = eventById.get(submission.eventId);
      return (submissionEvent?.parentEventId ?? submission.eventId) === rootEventId;
    });
    const candidates = candidateSubmissions.flatMap(
      (submission) => reviewsBySubmission.get(submission.id) ?? [],
    );
    const target = [...candidates].sort(
      (left, right) =>
        right.bodyMarkdown.length - left.bodyMarkdown.length ||
        left.legacySourceId.localeCompare(right.legacySourceId, "en"),
    )[0];
    const publishedDateLabel = `${2016 + (pending.event.editionNumber ?? 0)}-01-01`;
    const submissionId =
      submissionByEventWork.get(`${pending.event.id}\u0000${pending.work.id}`)?.id ?? null;
    if (target === undefined) {
      const reviewId = deterministicId(
        "review",
        `${pending.sourceId}:${pending.entry.sheetName}:${pending.entry.cellKey}`,
      );
      const displayAlias = pending.entry.reviewerLabel.trim() || "原作者";
      const body = pending.entry.text.trim();
      reviewRows.push({
        id: reviewId,
        legacySourceId: `${pending.sourceId}::${pending.entry.sheetName}::${pending.entry.cellKey}`,
        eventId: pending.event.id,
        trackId: pending.track.slug,
        submissionId,
        judgeId: null,
        judgeDisplayName: displayAlias,
        bodyMarkdown: body,
        passVote: null,
        isLongReview: countWords(body) >= 240 ? 1 : 0,
        importDedupHash: sha256Hex(
          `${pending.event.id}\u0000${pending.track.slug}\u0000${pending.work.id}\u0000free:${displayAlias}\u0000${body}`,
        ),
        reviewerUserId: null,
        publishedDateLabel,
        secondsCount: 0,
      });
      continue;
    }
    reviewPostscripts.push({
      id: deterministicId(
        "review_postscript",
        `${pending.sourceId}:${pending.entry.sheetName}:${pending.entry.cellKey}:work-author`,
      ),
      reviewId: target.id,
      legacySourceId: `${pending.sourceId}::${pending.entry.sheetName}::${pending.entry.cellKey}::work-author`,
      displayAlias: pending.entry.reviewerLabel.trim() || "原作者",
      isWorkAuthor: 1,
      contentText: pending.entry.text,
      createdAt: `${publishedDateLabel}T00:00:00.000Z`,
    });
  }
  eventJudges.sort(
    (left, right) =>
      left.eventId.localeCompare(right.eventId, "en") ||
      left.legacySourceId.localeCompare(right.legacySourceId, "en", { numeric: true }),
  );
  for (const [index, judge] of eventJudges.entries()) {
    eventJudges[index] = { ...judge, sortOrder: index + 1 };
  }
  const topQuarterReviewIds = new Set<string>();
  const reviewsByRound = new Map<string, BundleReview[]>();
  for (const review of reviewRows) {
    const key = `${review.eventId}:${review.trackId}`;
    const bucket = reviewsByRound.get(key) ?? [];
    bucket.push(review);
    reviewsByRound.set(key, bucket);
  }
  for (const bucket of reviewsByRound.values()) {
    const topCount = Math.ceil(bucket.length * 0.25);
    const ranked = [...bucket].sort(
      (left, right) =>
        countWords(right.bodyMarkdown) - countWords(left.bodyMarkdown) ||
        left.id.localeCompare(right.id),
    );
    for (const review of ranked.slice(0, topCount)) topQuarterReviewIds.add(review.id);
  }
  const reviews: BundleReview[] = reviewRows.map((review) => ({
    ...review,
    isLongReview:
      countWords(review.bodyMarkdown) >= 240 || topQuarterReviewIds.has(review.id) ? 1 : 0,
  }));

  // 5) 文学时钟。
  const literaryClock: LiteraryClockEntry[] = mineLiteraryClock(workTexts);

  // 6) 清扫未处理的源文件（xml/未知扩展），保证清单可对账。
  for (const entry of inventory) {
    if (entry.skipReason !== null || skipped.has(entry.sourceId)) continue;
    if (
      ["docx", "doc", "rtf", "txt", "pdf", "xlsx", "png", "jpg", "jpeg", "rar", "zip"].includes(
        entry.extension,
      )
    ) {
      continue;
    }
    markSkipped(entry.sourceId, "unsupported_type");
  }

  // Prune unused pre-seeded `official:*` editorial authors so 0-work orphans never pollute `authors`.
  const referencedAuthorIds = new Set(workAuthors.map((link) => link.authorId));
  for (let index = authors.length - 1; index >= 0; index -= 1) {
    const author = authors[index];
    if (
      author !== undefined &&
      author.legacySourceId.startsWith("official:") &&
      !referencedAuthorIds.has(author.id)
    ) {
      authors.splice(index, 1);
      authorIds.delete(author.id);
    }
  }

  const normalizedInventory: InventoryEntry[] = inventory.map((entry) => ({
    ...entry,
    skipReason: skipped.get(entry.sourceId) ?? entry.skipReason,
  }));

  const allFindings = [...piiFindings.values()];
  const uniqueMasked = allFindings.filter((finding) => finding.kind !== "real_name").length;
  const residualScan = countPii(
    workTexts
      .map((work) => work.text)
      .join("\n")
      .slice(0, 5_000_000),
  );
  const pii: PiiReport = {
    highRiskFindings: residualPii + residualScan.qq + residualScan.phone + residualScan.email,
    lowRiskMasked: uniqueMasked,
    findings: allFindings,
  };

  // [option-a] 末端折叠：把轮次子事件并入其父事件，最终产物只保留单层届次事件。
  {
    const parentOfChild = new Map<string, string>();
    for (const event of events) {
      if (event.parentEventId !== null && event.parentEventId !== undefined) {
        parentOfChild.set(event.id, event.parentEventId);
      }
    }
    if (parentOfChild.size > 0) {
      const eventsById = new Map(events.map((event) => [event.id, event]));
      const droppedTrackIds = new Map<string, string>();
      const extraTracks = new Map<string, BundleEventTrack[]>();
      for (const [childId, parentId] of parentOfChild) {
        const child = eventsById.get(childId);
        const parent = eventsById.get(parentId);
        if (child === undefined || parent === undefined) continue;
        const merged = extraTracks.get(parentId) ?? [];
        for (const track of child.tracks) {
          const existing = parent.tracks.find((candidate) => candidate.slug === track.slug);
          if (existing !== undefined) {
            droppedTrackIds.set(track.id, existing.id);
          } else {
            merged.push(track);
          }
        }
        extraTracks.set(parentId, merged);
      }
      for (let index = 0; index < events.length; index += 1) {
        const event = events[index]!;
        const extra = extraTracks.get(event.id);
        if (extra !== undefined && extra.length > 0) {
          events[index] = { ...event, tracks: [...event.tracks, ...extra] };
        }
      }
      for (let index = 0; index < works.length; index += 1) {
        const work = works[index]!;
        const parentId = work.eventId === null ? undefined : parentOfChild.get(work.eventId);
        if (parentId !== undefined) works[index] = { ...work, eventId: parentId };
      }
      for (let index = 0; index < submissions.length; index += 1) {
        const submission = submissions[index]!;
        const parentId = parentOfChild.get(submission.eventId);
        const trackId = droppedTrackIds.get(submission.trackId) ?? submission.trackId;
        if (parentId !== undefined || trackId !== submission.trackId) {
          submissions[index] = { ...submission, eventId: parentId ?? submission.eventId, trackId };
        }
      }
      // [option-a] 折叠后同一作品在同一届次只能有 1 条投稿（uniq_event_submission）。
      // 优先保留评议最多的投稿，平局取较小的 sortOrder，其余投稿的评议改挂保留稿。
      const reviewCountBySubmission = new Map<string, number>();
      for (const { submissionId } of reviews) {
        if (submissionId !== null) {
          reviewCountBySubmission.set(
            submissionId,
            (reviewCountBySubmission.get(submissionId) ?? 0) + 1,
          );
        }
      }
      const submissionKey = ({ eventId, workId }: BundleSubmission) => `${eventId}\u0000${workId}`;
      const keptSubmissionByEventWork = new Map<string, BundleSubmission>();
      for (const submission of submissions) {
        const key = submissionKey(submission);
        const kept = keptSubmissionByEventWork.get(key);
        const reviewCount = reviewCountBySubmission.get(submission.id) ?? 0;
        const keptCount = kept === undefined ? 0 : (reviewCountBySubmission.get(kept.id) ?? 0);
        if (
          kept === undefined ||
          reviewCount > keptCount ||
          (reviewCount === keptCount && submission.sortOrder < kept.sortOrder)
        ) {
          keptSubmissionByEventWork.set(key, submission);
        }
      }
      const submissionRemap = new Map<string, BundleSubmission>();
      const foldedSubmissions: BundleSubmission[] = [];
      for (const submission of submissions) {
        const kept = keptSubmissionByEventWork.get(submissionKey(submission))!;
        if (kept.id === submission.id) foldedSubmissions.push(submission);
        else submissionRemap.set(submission.id, kept);
      }
      if (submissionRemap.size > 0) {
        console.log(
          `[option-a] deduped ${submissionRemap.size} duplicate submissions (kept by review count)`,
        );
        submissions.splice(0, submissions.length, ...foldedSubmissions);
      }
      for (let index = 0; index < reviews.length; index += 1) {
        const review = reviews[index]!;
        const parentId = parentOfChild.get(review.eventId);
        const trackId = droppedTrackIds.get(review.trackId) ?? review.trackId;
        const remappedSubmission =
          review.submissionId === null ? undefined : submissionRemap.get(review.submissionId);
        if (
          parentId !== undefined ||
          trackId !== review.trackId ||
          remappedSubmission !== undefined
        ) {
          reviews[index] = {
            ...review,
            eventId: remappedSubmission?.eventId ?? parentId ?? review.eventId,
            trackId: remappedSubmission?.trackId ?? trackId,
            submissionId: remappedSubmission?.id ?? review.submissionId,
          };
        }
      }
      for (let index = 0; index < eventJudges.length; index += 1) {
        const judgeRow = eventJudges[index]!;
        const parentId = parentOfChild.get(judgeRow.eventId);
        if (parentId !== undefined) eventJudges[index] = { ...judgeRow, eventId: parentId };
      }
      // [option-a] 折叠把多轮评议并入同一 `event:track` 桶，长评四分位必须按折叠后的桶重算，
      // 否则 verify 的 is_long_review 不变量会与 manifest 不一致。
      const foldedTopQuarter = new Set<string>();
      const foldedBuckets = new Map<string, BundleReview[]>();
      for (const review of reviews) {
        const key = `${review.eventId}:${review.trackId}`;
        const bucket = foldedBuckets.get(key) ?? [];
        bucket.push(review);
        foldedBuckets.set(key, bucket);
      }
      for (const bucket of foldedBuckets.values()) {
        const ranked = [...bucket].sort(
          (left, right) =>
            countWords(right.bodyMarkdown) - countWords(left.bodyMarkdown) ||
            left.id.localeCompare(right.id),
        );
        for (const review of ranked.slice(0, Math.ceil(bucket.length * 0.25))) {
          foldedTopQuarter.add(review.id);
        }
      }
      for (let index = 0; index < reviews.length; index += 1) {
        const review = reviews[index]!;
        const isLongReview =
          countWords(review.bodyMarkdown) >= 240 || foldedTopQuarter.has(review.id) ? 1 : 0;
        if (review.isLongReview !== isLongReview) reviews[index] = { ...review, isLongReview };
      }
      for (let index = events.length - 1; index >= 0; index -= 1) {
        if (parentOfChild.has(events[index]!.id)) events.splice(index, 1);
      }
      console.log(`[option-a] collapsed ${parentOfChild.size} round children into parents`);
    }
  }
  const manifest: BundleManifest = {
    version: 1,
    generatedAt: generatedAt(),
    sourceRootHash: computeSourceRootHash(inventory),
    inventory: normalizedInventory,
    events,
    authors,
    works,
    workAuthors,
    submissions,
    reviews,
    eventJudges,
    reviewPostscripts,
    versionSelections,
    contentHashSelections,
    titleDisambiguations,
    similarTitleGroups,
    unresolvedReviews,
    comments,
    salonPosts,
    redirects,
    media,
    literaryClock,
    pii,
    skipped: [...skipped.entries()].map(([sourceId, reason]) => ({ sourceId, reason })),
  };

  const clockPath =
    options.clockPath ?? resolve(process.cwd(), "apps/web/src/lib/server/literary-clock.json");
  let bundleBytes = 0;
  for (const html of htmlByWorkId.values()) bundleBytes += Buffer.byteLength(html, "utf8");
  for (const bytes of mediaBytes.values()) bundleBytes += bytes.byteLength;
  const manifestJson = `${JSON.stringify(manifest, null, 2)}\n`;
  bundleBytes += Buffer.byteLength(manifestJson, "utf8");

  if (options.write !== false) {
    const htmlDir = join(outDir, "html");
    const mediaDir = join(outDir, "media");
    await rm(htmlDir, { recursive: true, force: true });
    await rm(mediaDir, { recursive: true, force: true });
    await mkdir(htmlDir, { recursive: true });
    await mkdir(mediaDir, { recursive: true });
    for (const [workId, html] of htmlByWorkId) {
      await writeFile(join(htmlDir, `${workId}.html`), html, "utf8");
    }
    for (const [bundlePath, bytes] of mediaBytes) {
      await writeFile(join(outDir, bundlePath), bytes);
    }
    await writeFile(join(outDir, "manifest.json"), manifestJson, "utf8");
    await writeLiteraryClock(clockPath, literaryClock);
  }

  return {
    manifest,
    stats: {
      inventory: inventory.length,
      events: events.length,
      authors: authors.length,
      works: works.length,
      workAuthors: workAuthors.length,
      submissions: submissions.length,
      reviews: reviews.length,
      unresolvedReviews: unresolvedReviews.length,
      sameEditionBindings,
      versionSelections: versionSelections.length,
      contentHashSelections: contentHashSelections.length,
      titleDisambiguations: titleDisambiguations.length,
      similarTitleGroups: similarTitleGroups.length,
      comments: comments.length,
      salonPosts: salonPosts.length,
      redirects: redirects.length,
      media: media.length,
      literaryClock: literaryClock.length,
      skipped: skipped.size,
      skipCounts,
      workClasses,
      pii,
      bundleBytes,
      limitReached,
    },
    htmlByWorkId,
    mediaBytes,
  };
}

/** 仅重写 bundle 产物（不重新转换），供测试/重放使用。 */
export async function writeBundleArtifacts(
  result: BundleBuildResult,
  outDir: string,
  clockPath?: string,
): Promise<void> {
  const target = resolve(outDir);
  const htmlDir = join(target, "html");
  const mediaDir = join(target, "media");
  await rm(htmlDir, { recursive: true, force: true });
  await rm(mediaDir, { recursive: true, force: true });
  await mkdir(htmlDir, { recursive: true });
  await mkdir(mediaDir, { recursive: true });
  for (const [workId, html] of result.htmlByWorkId) {
    await writeFile(join(htmlDir, `${workId}.html`), html, "utf8");
  }
  for (const [bundlePath, bytes] of result.mediaBytes) {
    await writeFile(join(target, bundlePath), bytes);
  }
  await writeFile(
    join(target, "manifest.json"),
    `${JSON.stringify(result.manifest, null, 2)}\n`,
    "utf8",
  );
  if (clockPath !== undefined) {
    await writeLiteraryClock(clockPath, result.manifest.literaryClock);
  }
}
