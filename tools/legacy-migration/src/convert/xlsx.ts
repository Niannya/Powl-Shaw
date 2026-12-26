/**
 * XLSX 分类：词频表 / D73 规则表 / 评议表 / 普通数据表。
 *
 * P3 不导入评议内容；评议表只用于发现作品标题、PII 扫描与文学时钟取句。
 * 词频表（Noun/ProperNoun/Foreign/Adj/JJ/Adv/Verb 表头）与规则类表格必须跳过。
 */
import ExcelJS from "exceljs";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { extractWorkTitle } from "../catalog.js";
import { ConversionError } from "../errors.js";
import { mergePiiReports, redactPii, type PiiFinding } from "../pii.js";
import { countWords, normalizeWhitespace } from "../text.js";
import type { LayoutPreset, PiiReport } from "../types.js";

export type SheetKind = "word_frequency" | "rule_sheet" | "review" | "data";

export interface SheetComment {
  readonly workTitle: string;
  readonly text: string;
}

export interface SheetReviewEntry {
  readonly workTitle: string;
  readonly reviewerLabel: string;
  readonly text: string;
  readonly sheetName: string;
  /** 单元格稳定定位键（sheet:R:C），用于幂等去重。 */
  readonly cellKey: string;
  /** 原作者对改编的回复应落 review_postscripts，而非伪评委 review。 */
  readonly isWorkAuthorReply?: boolean;
  readonly originalWorkTitle?: string;
}

export interface ConvertedSheet {
  readonly kind: SheetKind;
  readonly html: string;
  readonly title: string;
  readonly wordCount: number;
  readonly layoutPreset: LayoutPreset;
  readonly piiFindings: readonly PiiFinding[];
  readonly text: string;
  readonly report: PiiReport;
  readonly workTitles: readonly string[];
  readonly comments: readonly SheetComment[];
  readonly reviewEntries: readonly SheetReviewEntry[];
}

const WORD_FREQUENCY_HEADERS = new Set([
  "noun",
  "propernoun",
  "foreign",
  "adj",
  "jj",
  "adv",
  "verb",
]);

const RULE_FILE_PATTERN = /规则|猜词|猜作者|地图|对决|接龙|世界观|条目表/u;
const REVIEW_FILE_PATTERN = /评议|评论|打分|评分|评语|审稿/u;
const REVIEW_SHEET_NAME_PATTERN = /评议|评论|评语|评审/u;
const REVIEWER_HEADER_PATTERN =
  /评论人|评审|评委|评议人|编辑|组员|原作者评议|原作者回复|作者回复|原作回应|附言/u;
const REVIEW_ROW_LABEL_PATTERN =
  /原作者评议|原作者回复|作者回复|原作回应|附言|评议|评论|评语|评审|评分|评委|评价/u;
const NON_REVIEW_SHEET_NAME_PATTERN =
  /收集|猜作者|猜原作|颁奖|奖励|晋级|排名|总分|点子|条目|规则|地图/u;
const NON_REVIEW_SHEET_HEADER_PATTERN =
  /编号|QQ|联系方式|手机|邮箱|收集|猜作者|猜原作|点子|提供者|颁奖|奖励/u;
const NON_REVIEW_COLUMN_HEADER_PATTERN =
  /^(?:编号|序号|作品|作品名|文章名|文章题目|题目|改写后文章|原文章|原作|原点子|原稿|改后文章|分组|组别|评议|评论|评语|评审|作者|联系方式|QQ|QQ号|手机|邮箱|票数|总分|名次|排名|是否晋级|晋级|评分|分数|投票|结果|赛况|备注|说明|规则|类型|限制|条目名称|条目效果|赋分值)(?:[→>➜]+)?$/u;
const ARITHMETIC_FORMULA_REVIEW_PATTERN =
  /^\s*\d+(?:\.\d+)?(?:\s*[+\-*/×÷]\s*\d+(?:\.\d+)?)+\s*=\s*\d+(?:\.\d+)?\s*$/u;
const EXCEL_ERROR_CELL_PATTERN = /^#(?:REF!|VALUE!|NAME\?|N\/A|DIV\/0!|NUM!|NULL!)$/iu;
const NON_WORK_HEADERS = new Set([
  "分组",
  "作品",
  "序号",
  "组别",
  "编号",
  "未命名稿件",
  "无题",
  "无名",
  "说明",
  "规则",
  "评分",
  "分数",
  "投票",
  "票数",
  "晋级名单",
  "是否晋级",
  "备注",
  "类型",
  "限制",
  "条目名称",
  "条目效果",
  "赋分值",
]);
const WORK_TITLE_HEADER_PATTERN =
  /^(?:作品|作品名|文章名|文章题目|题目|篇名|改写后文章|改后文章|改编作|原文|原文章|原作|原稿)$/u;
const HORIZONTAL_WORK_TITLE_HEADER_PATTERN =
  /^(?:作品|作品名|文章名|文章题目|题目|篇名|改写后文章|改后文章|改编作|原文|原文章|原作|原稿)[\/／](?:科幻组|奇幻组|文学组|外场).*$/u;
const PREFERRED_WORK_TITLE_HEADER_PATTERN =
  /^(?:作品|作品名|文章名|文章题目|题目|篇名|改写后文章|改后文章|改编作)$/u;
const REVIEW_AREA_PATTERN = /评议区|评论区|评语区|评分区|评委名及篇名|作品名及评委/u;
const METADATA_COLUMN_HEADER_PATTERN =
  /^(?:编号|序号|分组|组别|作者|联系方式|QQ|手机|邮箱|票数|总分|名次|是否晋级|晋级|评分|分数|投票|结果|赛况|备注|说明|规则|类型|限制|条目名称|条目效果|赋分值)(?:[→>➜]+)?$/u;

interface ReviewHeader {
  readonly index: number;
  readonly workTitleColumnIndex: number;
  readonly reviewerColumnIndexes: readonly number[];
  readonly blocks?: readonly {
    readonly workTitleColumnIndex: number;
    readonly reviewerColumnIndexes: readonly number[];
  }[];
}

/**
 * 腾讯文档/旧版 WPS 导出的 XLSX 常带两个 ExcelJS 解析缺陷：
 * - `docProps/app.xml` 使用 `properties:` 前缀，导致读取 `company` 时崩溃；
 * - 工作表里的 `<sortState>` 节点不被 ExcelJS 识别。
 * 这里只在内存里修补 ZIP 成员，不改源文件、不引入新依赖。
 */
export function repairXlsxZip(buffer: Uint8Array): Uint8Array {
  let zip: Record<string, Uint8Array>;
  try {
    zip = unzipSync(buffer);
  } catch {
    return buffer;
  }
  let changed = false;

  const appKey = "docProps/app.xml";
  const appXml = zip[appKey];
  if (appXml !== undefined) {
    const repaired = strFromU8(appXml)
      .replace(/<(\/?)properties:/gu, "<$1")
      .replace(/<(\/?)vt:/gu, "<$1");
    if (repaired !== strFromU8(appXml)) {
      zip[appKey] = strToU8(repaired);
      changed = true;
    }
  }

  for (const key of Object.keys(zip)) {
    if (!/^xl\/.*\.xml$/u.test(key)) continue;
    const member = zip[key];
    if (member === undefined) continue;
    const xml = strFromU8(member);
    const repaired = xml
      .replace(/<sortState\b[^>]*\/>/gu, "")
      .replace(/<sortState\b[^>]*>[\s\S]*?<\/sortState>/gu, "");
    if (repaired !== xml) {
      zip[key] = strToU8(repaired);
      changed = true;
    }
  }

  return changed ? zipSync(zip) : buffer;
}

function cellToText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (Array.isArray(value)) {
    return value
      .map((part) => {
        if (typeof part === "string") return part;
        return typeof part === "object" && part !== null && "text" in part ? String(part.text) : "";
      })
      .join("");
  }
  if (typeof value === "object") {
    if ("richText" in value && Array.isArray(value.richText)) {
      return value.richText.map((part) => part.text).join("");
    }
    if ("text" in value && typeof value.text === "string") return value.text;
    if ("result" in value) {
      const result = value.result;
      if (typeof result === "string" || typeof result === "number") return String(result);
    }
    if ("error" in value) return "";
  }
  return "";
}

export function sheetMatrix(
  worksheet: ExcelJS.Worksheet,
  maxRows = 6000,
  maxColumns = 200,
): string[][] {
  const matrix: string[][] = [];
  const rowCount = Math.min(worksheet.rowCount, maxRows);
  const columnCount = Math.min(worksheet.columnCount, maxColumns);
  for (let rowIndex = 1; rowIndex <= rowCount; rowIndex += 1) {
    const row = worksheet.getRow(rowIndex);
    const values: string[] = [];
    for (let columnIndex = 1; columnIndex <= columnCount; columnIndex += 1) {
      values.push(normalizeWhitespace(cellToText(row.getCell(columnIndex).value)));
    }
    matrix.push(values);
  }
  return matrix;
}

export function looksLikeWordFrequency(matrix: readonly (readonly string[])[]): boolean {
  for (const row of matrix.slice(0, 5)) {
    const normalized = new Set(
      row.map((cell) => cell.replace(/\s+/gu, "").toLowerCase()).filter((cell) => cell.length > 0),
    );
    let hits = 0;
    for (const header of WORD_FREQUENCY_HEADERS) {
      if (normalized.has(header)) hits += 1;
    }
    if (hits >= 4) return true;
  }
  return false;
}

function isReviewerHeaderCell(value: string): boolean {
  return REVIEWER_HEADER_PATTERN.test(value);
}

function isReviewerNameCell(value: string): boolean {
  const compact = value.replace(/[\s　]+/gu, "");
  if (compact.length === 0 || compact.length > 40 || /^\d+$/u.test(compact)) return false;
  if (/^\[objectObject\]$/iu.test(compact) || /^(?:--|—|\/)$/u.test(compact)) return false;
  if (/^[《〈][^》〉]+[》〉]$/u.test(compact) || /^观众[\/／]热度$/u.test(compact)) return false;
  return !(
    WORK_TITLE_HEADER_PATTERN.test(compact) ||
    HORIZONTAL_WORK_TITLE_HEADER_PATTERN.test(compact) ||
    NON_REVIEW_COLUMN_HEADER_PATTERN.test(compact) ||
    METADATA_COLUMN_HEADER_PATTERN.test(compact) ||
    REVIEW_AREA_PATTERN.test(compact) ||
    NON_WORK_HEADERS.has(compact)
  );
}

function findHorizontalReviewHeader(matrix: readonly (readonly string[])[]): ReviewHeader | null {
  for (let rowIndex = 0; rowIndex < Math.min(matrix.length, 8); rowIndex += 1) {
    const row = matrix[rowIndex] ?? [];
    const compactRow = row.map((cell) => cell.replace(/[\s　]+/gu, ""));
    const titleColumnIndexes = compactRow.flatMap((cell, columnIndex) =>
      WORK_TITLE_HEADER_PATTERN.test(cell) || HORIZONTAL_WORK_TITLE_HEADER_PATTERN.test(cell)
        ? [columnIndex]
        : [],
    );
    const blockTitleColumnIndexes = titleColumnIndexes.filter((columnIndex) => {
      const header = compactRow[columnIndex] ?? "";
      return (
        PREFERRED_WORK_TITLE_HEADER_PATTERN.test(header) ||
        HORIZONTAL_WORK_TITLE_HEADER_PATTERN.test(header)
      );
    });
    let workTitleColumnIndex = blockTitleColumnIndexes[0];
    if (
      workTitleColumnIndex === undefined &&
      (compactRow[0] === "" || compactRow[0] === "--" || compactRow[0] === "—") &&
      compactRow.slice(1).filter((cell) => isReviewerHeaderCell(cell)).length >= 2
    ) {
      workTitleColumnIndex = 0;
      blockTitleColumnIndexes.push(0);
    }
    if (workTitleColumnIndex === undefined) continue;

    const blocks: { workTitleColumnIndex: number; reviewerColumnIndexes: number[] }[] = [];
    for (const titleColumnIndex of blockTitleColumnIndexes) {
      const titleHeader = compactRow[titleColumnIndex] ?? "";
      const syntheticTitleColumn =
        titleColumnIndex === 0 &&
        (titleHeader === "" || titleHeader === "--" || titleHeader === "—");
      if (
        !syntheticTitleColumn &&
        !PREFERRED_WORK_TITLE_HEADER_PATTERN.test(titleHeader) &&
        !HORIZONTAL_WORK_TITLE_HEADER_PATTERN.test(titleHeader)
      ) {
        continue;
      }
      const nextTitleColumnIndex = blockTitleColumnIndexes.find(
        (columnIndex) => columnIndex > titleColumnIndex,
      );
      const candidateColumnIndexes = compactRow.flatMap((_, columnIndex) =>
        columnIndex > titleColumnIndex &&
        (nextTitleColumnIndex === undefined || columnIndex < nextTitleColumnIndex)
          ? [columnIndex]
          : [],
      );
      let reviewerColumnIndexes = candidateColumnIndexes.filter((columnIndex) =>
        isReviewerNameCell(row[columnIndex] ?? ""),
      );
      if (reviewerColumnIndexes.length < 2 && REVIEW_AREA_PATTERN.test(compactRow.join("\u0000"))) {
        const reviewerHeaderRow = matrix[rowIndex + 1] ?? [];
        reviewerColumnIndexes = candidateColumnIndexes.filter((columnIndex) =>
          isReviewerNameCell(reviewerHeaderRow[columnIndex] ?? ""),
        );
      }
      if (reviewerColumnIndexes.length >= 1) {
        blocks.push({ workTitleColumnIndex: titleColumnIndex, reviewerColumnIndexes });
      }
    }
    if (blocks.length >= 1) {
      const hasExplicitReviewerHeader = blocks.some((block) =>
        block.reviewerColumnIndexes.some((columnIndex) =>
          isReviewerHeaderCell(row[columnIndex] ?? ""),
        ),
      );
      if (!hasExplicitReviewerHeader) {
        const hasReviewerRowBelow = matrix
          .slice(rowIndex + 1, Math.min(matrix.length, rowIndex + 7))
          .some((candidate) => {
            const label = (candidate[0] ?? "").replace(/[\s　]+/gu, "");
            return isReviewerHeaderCell(label) || REVIEW_ROW_LABEL_PATTERN.test(label);
          });
        if (hasReviewerRowBelow) continue;
      }
      const first = blocks[0];
      if (first === undefined) continue;
      return {
        index: rowIndex,
        workTitleColumnIndex: first.workTitleColumnIndex,
        reviewerColumnIndexes: first.reviewerColumnIndexes,
        blocks,
      };
    }
  }
  return null;
}

function findTransposedReviewHeader(matrix: readonly (readonly string[])[]): ReviewHeader | null {
  for (let rowIndex = 0; rowIndex < Math.min(matrix.length, 8); rowIndex += 1) {
    const row = matrix[rowIndex] ?? [];
    const previousRow = matrix[rowIndex - 1] ?? [];
    const first = (row[0] ?? "").replace(/[\s　]+/gu, "");
    if (
      WORK_TITLE_HEADER_PATTERN.test(first) &&
      row.slice(1).filter((cell) => isReviewerHeaderCell(cell)).length >= 1
    ) {
      continue;
    }
    if (
      previousRow.some((cell) => WORK_TITLE_HEADER_PATTERN.test(cell.replace(/[\s　]+/gu, ""))) &&
      row.slice(1).filter((cell) => isReviewerHeaderCell(cell)).length >= 2
    ) {
      continue;
    }
    if (
      first.length > 0 &&
      !WORK_TITLE_HEADER_PATTERN.test(first) &&
      (NON_WORK_HEADERS.has(first) ||
        (!isReviewerHeaderCell(first) && !REVIEW_ROW_LABEL_PATTERN.test(first)))
    ) {
      continue;
    }
    const workTitleColumnIndexes: number[] = [];
    for (let columnIndex = 1; columnIndex < row.length; columnIndex += 1) {
      if (looksLikeWorkTitle(row[columnIndex] ?? "")) workTitleColumnIndexes.push(columnIndex);
    }
    if (workTitleColumnIndexes.length < 2) continue;
    const explicitReviewerHeader =
      first.length === 0 || isReviewerHeaderCell(first) || REVIEW_ROW_LABEL_PATTERN.test(first);
    const hasReviewerRow = matrix
      .slice(rowIndex + 1, Math.min(matrix.length, rowIndex + 6))
      .some((candidate) => {
        const label = (candidate[0] ?? "").trim();
        if (label.length === 0 || NON_WORK_HEADERS.has(label) || REVIEW_AREA_PATTERN.test(label)) {
          return false;
        }
        return explicitReviewerHeader
          ? !WORK_TITLE_HEADER_PATTERN.test(label)
          : REVIEW_ROW_LABEL_PATTERN.test(label);
      });
    if (!hasReviewerRow) continue;
    return {
      index: rowIndex,
      workTitleColumnIndex: 1,
      reviewerColumnIndexes: workTitleColumnIndexes,
    };
  }
  return null;
}

const SCORE_OR_ADVANCEMENT_HEADER_PATTERN =
  /^(?:大众票数|评审团票数|现场投票|评审组.*投票|大众票数|总票数|总分|弃权|晋级|淘汰|名次|票数|分数|评分|篇目|分组|组别)(?:[（(].*[）)])?$/u;

/** 纯数值单元格：评分格泄漏进评议列，一律不当作评语（数字/中文数字/分隔符）。 */
const NUMERAL_ONLY_CELL_PATTERN =
  /^[\s零〇一二三四五六七八九十百千万亿两0-9０-９.,，、/／．·\-—+＋%％:：分点]+$/u;

function isNumeralOnlyReviewText(text: string): boolean {
  const compact = text.replace(/\s+/gu, "");
  if (compact.length === 0 || compact.length > 4) return false;
  return NUMERAL_ONLY_CELL_PATTERN.test(compact);
}

function looksLikeScoreOrAdvancementMatrix(
  matrix: readonly (readonly string[])[],
  fileName: string,
): boolean {
  const headerCells = matrix
    .slice(0, 4)
    .flatMap((row) => row.map((cell) => cell.replace(/[\s　]+/gu, "")))
    .filter((cell) => cell.length > 0);
  const scoreHeaders = new Set(
    headerCells.filter(
      (cell) => SCORE_OR_ADVANCEMENT_HEADER_PATTERN.test(cell) || /投票（/u.test(cell),
    ),
  );
  if (scoreHeaders.size < 2) return false;
  const hasReviewerHeader = headerCells.some(
    (cell) => isReviewerHeaderCell(cell) && !SCORE_OR_ADVANCEMENT_HEADER_PATTERN.test(cell),
  );
  if (hasReviewerHeader) return false;
  return scoreHeaders.size >= 3 || /总分|晋级名单|结果表|获奖|颁奖|排名/u.test(fileName);
}

export function looksLikeReviewMatrix(
  matrix: readonly (readonly string[])[],
  fileName: string,
): boolean {
  if (looksLikeScoreOrAdvancementMatrix(matrix, fileName)) return false;
  if (findHorizontalReviewHeader(matrix) || findTransposedReviewHeader(matrix)) return true;
  if (!REVIEW_FILE_PATTERN.test(fileName)) return false;
  const header = matrix[0] ?? [];
  return header.some((cell) => isReviewerHeaderCell(cell));
}

function looksLikeReviewSheet(
  matrix: readonly (readonly string[])[],
  fileName: string,
  sheetName: string,
): boolean {
  if (NON_REVIEW_SHEET_NAME_PATTERN.test(sheetName)) return false;
  if (looksLikeScoreOrAdvancementMatrix(matrix, fileName)) return false;
  const hasStructuredHeader =
    findHorizontalReviewHeader(matrix) !== null || findTransposedReviewHeader(matrix) !== null;
  const header = matrix[0] ?? [];
  if (header.some((cell) => isReviewerHeaderCell(cell))) return true;
  if (!hasStructuredHeader && header.some((cell) => NON_REVIEW_SHEET_HEADER_PATTERN.test(cell))) {
    return false;
  }
  return looksLikeReviewMatrix(matrix, fileName);
}

function looksLikeWorkTitle(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 120) return false;
  if (NON_WORK_HEADERS.has(trimmed)) return false;
  if (/^第[一二三四五六七八九十0-9]+组$/u.test(trimmed)) return false;
  if (/^(?:大众评审|评审得分|总分|评分|规则|说明|备注|组别|分组)/u.test(trimmed)) return false;
  if (
    WORK_TITLE_HEADER_PATTERN.test(trimmed) ||
    HORIZONTAL_WORK_TITLE_HEADER_PATTERN.test(trimmed) ||
    NON_REVIEW_COLUMN_HEADER_PATTERN.test(trimmed) ||
    METADATA_COLUMN_HEADER_PATTERN.test(trimmed) ||
    /^\[objectObject\]$/iu.test(trimmed)
  ) {
    return false;
  }
  if (REVIEW_AREA_PATTERN.test(trimmed)) return false;
  if (/^\d+$/u.test(trimmed)) return false;
  if (/^[A-Za-z]\d{1,3}$/u.test(trimmed)) return false;
  return true;
}

function normalizeReviewerLabel(label: string, columnIndex: number): string {
  const trimmed = label
    .replace(/[\s　]+/gu, "")
    .replace(/[`*_#<>]/gu, "")
    .slice(0, 32);
  if (trimmed.length === 0) return `评议人${columnIndex}`;
  if (
    NON_WORK_HEADERS.has(trimmed) ||
    WORK_TITLE_HEADER_PATTERN.test(trimmed) ||
    NON_REVIEW_COLUMN_HEADER_PATTERN.test(trimmed) ||
    METADATA_COLUMN_HEADER_PATTERN.test(trimmed) ||
    REVIEW_AREA_PATTERN.test(trimmed) ||
    /^(?:列\d+|Column\d+|Unnamed(?::\d+)?|冬季限定版评议区|评委ID|评委名|评委名及篇名|QQ号|评语|描述|原作|原作者|文章名)$/iu.test(
      trimmed,
    )
  ) {
    return `评议人${columnIndex}`;
  }
  return trimmed;
}

/**
 * 把评议表结构化到单元格级：作品标题 / 评议人标签 / 评议正文。
 * 支持三种历史版面：
 * 1. 横向：首行是「作品 + 评议人列头」，每行首列是作品；
 * 2. 转置：首行是作品名，首列是评议人；
 * 3. 兜底：只有长文本单元格（评议人标签取列头或占位）。
 */
export function extractReviewEntries(
  matrix: readonly (readonly string[])[],
  fileName: string,
  sheetName: string,
): SheetReviewEntry[] {
  const entries: SheetReviewEntry[] = [];
  const seen = new Set<string>();
  const cleanReviewText = (rawText: string): string => {
    const lines = rawText
      .split(/\r?\n+/u)
      .map((line) => line.trim())
      .filter((line) => {
        const compact = line.replace(/[\s　]+/gu, "");
        if (compact.length === 0) return false;
        if (
          /^(?:说明|规则|备注|组别|分组|评分|分数|投票|票数|晋级名单|是否晋级|总分|名次|序号|编号|类型|限制|条目名称|条目效果|赋分值)[：:]/u.test(
            compact,
          )
        ) {
          return false;
        }
        if (
          /^(?:评分|分数|投票|票数|晋级|不晋级|是|否|未命名稿件|无题|无名|评委名及篇名|作品名及评委|作品\/评委名)[\s:：]*$/u.test(
            compact,
          )
        ) {
          return false;
        }
        if (/^第[一二三四五六七八九十0-9]+组$/u.test(compact)) return false;
        if (REVIEW_AREA_PATTERN.test(compact)) return false;
        return true;
      });
    return lines
      .join("\n")
      .replace(/^\s*(?:评分[:：]\s*)?\d+(?:\.\d+)?\s*分[。.、:：]?\s*/u, "")
      .trim();
  };
  const push = (
    workTitle: string,
    reviewerLabel: string,
    rawText: string,
    key: string,
    isWorkAuthorReply = false,
    originalWorkTitle = "",
  ): void => {
    const rawTitle = workTitle.trim();
    if (!looksLikeWorkTitle(rawTitle)) return;
    const title = extractWorkTitle(rawTitle);
    if (!looksLikeWorkTitle(title)) return;
    const trimmed = cleanReviewText(rawText);
    if (trimmed.length === 0) return;
    if (isNumeralOnlyReviewText(trimmed)) return;
    if (
      ARITHMETIC_FORMULA_REVIEW_PATTERN.test(trimmed) ||
      EXCEL_ERROR_CELL_PATTERN.test(trimmed) ||
      /^(?:[A-Z]\d+(?:\s+[A-Z]\d+)*\s*)?晋级/u.test(trimmed) ||
      /^(?:胜者组|败者组|四强|半决赛|决赛|三进二|二进一).*(?:总票数|弃权|晋级)/u.test(trimmed) ||
      /^(?:总票数|票数|弃权|晋级|淘汰)(?:[:：]|$)/u.test(trimmed) ||
      /^(?:大众评审得分|评审得分|总分|评分规则|选择规则|系数评定|说明|备注)(?:[:：]|$)/u.test(
        trimmed,
      )
    ) {
      return;
    }
    const dedup = `${title}\u0000${reviewerLabel}\u0000${isWorkAuthorReply ? "author" : "review"}\u0000${trimmed}`;
    if (seen.has(dedup)) return;
    seen.add(dedup);
    entries.push({
      workTitle: title,
      reviewerLabel,
      text: trimmed,
      sheetName,
      cellKey: key,
      ...(isWorkAuthorReply ? { isWorkAuthorReply: true, originalWorkTitle } : {}),
    });
  };

  const transposedHeader = findTransposedReviewHeader(matrix);
  const horizontalHeader = transposedHeader ? null : findHorizontalReviewHeader(matrix);
  if (transposedHeader) {
    const header = matrix[transposedHeader.index] ?? [];
    const headerLabel = (header[0] ?? "").trim();
    const restrictToReviewerRows =
      WORK_TITLE_HEADER_PATTERN.test(headerLabel) &&
      matrix
        .slice(transposedHeader.index + 1)
        .some((row) => REVIEW_ROW_LABEL_PATTERN.test(row[0] ?? ""));
    let externalSection = false;
    for (let rowIndex = transposedHeader.index + 1; rowIndex < matrix.length; rowIndex += 1) {
      const row = matrix[rowIndex];
      if (!row) continue;
      const rowLabel = (row[0] ?? "").trim();
      if (/^(?:以下为)?外场\s*[:：]?$/u.test(rowLabel.replace(/[\s　]+/gu, ""))) {
        externalSection = true;
        continue;
      }
      if (externalSection) {
        const title = extractWorkTitle(rowLabel);
        for (const columnIndex of transposedHeader.reviewerColumnIndexes) {
          push(
            title,
            normalizeReviewerLabel(extractWorkTitle(header[columnIndex] ?? ""), columnIndex + 1),
            row[columnIndex] ?? "",
            `${sheetName}:R${rowIndex + 1}C${columnIndex + 1}`,
          );
        }
        continue;
      }
      if (
        rowLabel.length === 0 ||
        NON_WORK_HEADERS.has(rowLabel) ||
        REVIEW_AREA_PATTERN.test(rowLabel)
      ) {
        continue;
      }
      if (restrictToReviewerRows && !REVIEW_ROW_LABEL_PATTERN.test(rowLabel)) continue;
      const reviewerLabel = normalizeReviewerLabel(rowLabel, rowIndex + 1);
      for (const columnIndex of transposedHeader.reviewerColumnIndexes) {
        push(
          header[columnIndex] ?? "",
          reviewerLabel,
          row[columnIndex] ?? "",
          `${sheetName}:R${rowIndex + 1}C${columnIndex + 1}`,
        );
      }
    }
    return entries;
  }

  // 横向：作品标题可能位于编号后的文章名列，也可能纵向合并；向下沿用最近的作品标题。
  const headerIndex = horizontalHeader?.index ?? -1;
  const header = headerIndex >= 0 ? (matrix[headerIndex] ?? []) : [];
  const blocks =
    horizontalHeader?.blocks ??
    (horizontalHeader === null
      ? [{ workTitleColumnIndex: 0, reviewerColumnIndexes: [] as readonly number[] }]
      : [
          {
            workTitleColumnIndex: horizontalHeader.workTitleColumnIndex,
            reviewerColumnIndexes: horizontalHeader.reviewerColumnIndexes,
          },
        ]);
  const originalTitleColumnIndex = header.findIndex((cell) => {
    const compact = cell.replace(/[\s　]+/gu, "");
    return /^(?:原文章|原作|原文|原稿)$/u.test(compact);
  });
  for (const block of blocks) {
    let currentWorkTitle = "";
    for (let rowIndex = headerIndex + 1; rowIndex < matrix.length; rowIndex += 1) {
      const row = matrix[rowIndex];
      if (!row) continue;
      const titleCell = (row[block.workTitleColumnIndex] ?? "").trim();
      const originalTitleCell =
        originalTitleColumnIndex >= 0 ? (row[originalTitleColumnIndex] ?? "").trim() : "";
      if (titleCell.length > 0) {
        if (!looksLikeWorkTitle(titleCell)) {
          currentWorkTitle = "";
          continue;
        }
        currentWorkTitle = extractWorkTitle(titleCell);
      } else if (originalTitleCell.length > 0) {
        currentWorkTitle = "";
      }
      const columnCount = Math.max(header.length, row.length);
      for (let columnIndex = 0; columnIndex < columnCount; columnIndex += 1) {
        if (columnIndex === block.workTitleColumnIndex) continue;
        if (
          block.reviewerColumnIndexes.length > 0 &&
          !block.reviewerColumnIndexes.includes(columnIndex)
        ) {
          continue;
        }
        const rawHeader = header[columnIndex] ?? "";
        const compactHeader = rawHeader.replace(/[\s　]+/gu, "");
        if (
          NON_WORK_HEADERS.has(rawHeader) ||
          WORK_TITLE_HEADER_PATTERN.test(compactHeader) ||
          HORIZONTAL_WORK_TITLE_HEADER_PATTERN.test(compactHeader) ||
          NON_REVIEW_COLUMN_HEADER_PATTERN.test(compactHeader) ||
          METADATA_COLUMN_HEADER_PATTERN.test(compactHeader)
        ) {
          continue;
        }
        const reviewerLabel = normalizeReviewerLabel(rawHeader, columnIndex + 1);
        const isWorkAuthorReply = /原作者回复|作者回复|原作回应|附言/u.test(compactHeader);
        push(
          isWorkAuthorReply ? currentWorkTitle || originalTitleCell : currentWorkTitle,
          reviewerLabel,
          row[columnIndex] ?? "",
          `${sheetName}:R${rowIndex + 1}C${columnIndex + 1}`,
          isWorkAuthorReply,
          originalTitleCell.length > 0 ? extractWorkTitle(originalTitleCell) : undefined,
        );
      }
    }
  }
  return entries;
}

function buildReviewHtml(titles: readonly string[], comments: readonly SheetComment[]): string {
  const parts: string[] = [];
  if (titles.length > 0) {
    parts.push("<h2>评议涉及作品</h2>");
    parts.push(`<ul>${titles.map((title) => `<li>${escapeText(title)}</li>`).join("")}</ul>`);
  }
  for (const comment of comments.slice(0, 500)) {
    const label = comment.workTitle.length > 0 ? `《${escapeText(comment.workTitle)}》` : "";
    parts.push(`<p>${label}${escapeText(comment.text)}</p>`);
  }
  return parts.join("\n");
}

function escapeText(text: string): string {
  return text
    .replace(/&/gu, "&amp;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;")
    .replace(/"/gu, "&quot;");
}

export interface XlsxOptions {
  readonly sourceId: string;
  readonly fileName: string;
  readonly fallbackTitle: string;
}

export async function convertXlsx(
  buffer: Uint8Array,
  options: XlsxOptions,
): Promise<ConvertedSheet> {
  const workbook = new ExcelJS.Workbook();
  try {
    const repaired = repairXlsxZip(buffer);
    const xlsxBuffer = Buffer.from(repaired) as unknown as Parameters<typeof workbook.xlsx.load>[0];
    await workbook.xlsx.load(xlsxBuffer);
  } catch (error) {
    throw new ConversionError(
      "unsupported_type",
      `XLSX 解析失败: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const matrices: string[][][] = [];
  workbook.eachSheet((worksheet) => {
    matrices.push(sheetMatrix(worksheet));
  });
  if (matrices.length === 0) {
    throw new ConversionError("empty_document", "XLSX 无工作表");
  }

  if (looksLikeWordFrequency(matrices.flat())) {
    return {
      kind: "word_frequency",
      html: "",
      title: options.fallbackTitle,
      wordCount: 0,
      layoutPreset: "classic_book",
      piiFindings: [],
      text: "",
      report: { highRiskFindings: 0, lowRiskMasked: 0, findings: [] },
      workTitles: [],
      comments: [],
      reviewEntries: [],
    };
  }

  const sheets = workbook.worksheets.map((worksheet, index) => ({
    worksheet,
    matrix: matrices[index] ?? [],
  }));
  const explicitReviewSheets = sheets.filter(({ worksheet }) =>
    REVIEW_SHEET_NAME_PATTERN.test(worksheet.name),
  );

  if (RULE_FILE_PATTERN.test(options.fileName) && explicitReviewSheets.length === 0) {
    return {
      kind: "rule_sheet",
      html: "",
      title: options.fallbackTitle,
      wordCount: 0,
      layoutPreset: "classic_book",
      piiFindings: [],
      text: "",
      report: { highRiskFindings: 0, lowRiskMasked: 0, findings: [] },
      workTitles: [],
      comments: [],
      reviewEntries: [],
    };
  }

  const reviewSheets =
    explicitReviewSheets.length > 0
      ? explicitReviewSheets
      : sheets.filter(({ matrix, worksheet }) =>
          sheets.length === 1
            ? looksLikeReviewMatrix(matrix, options.fileName)
            : looksLikeReviewSheet(matrix, options.fileName, worksheet.name),
        );
  if (reviewSheets.length === 0) {
    return {
      kind: "data",
      html: "",
      title: options.fallbackTitle,
      wordCount: 0,
      layoutPreset: "classic_book",
      piiFindings: [],
      text: "",
      report: { highRiskFindings: 0, lowRiskMasked: 0, findings: [] },
      workTitles: [],
      comments: [],
      reviewEntries: [],
    };
  }

  const reviewEntries = reviewSheets.flatMap(({ worksheet, matrix }) =>
    extractReviewEntries(matrix, options.fileName, worksheet.name),
  );
  const titles = [...new Set(reviewEntries.map((entry) => entry.workTitle).filter(Boolean))];
  const comments = reviewEntries.map((entry) => ({
    workTitle: entry.workTitle,
    text: entry.text,
  }));
  const rawText = normalizeWhitespace(
    [...titles, ...comments.map((comment) => comment.text)].join("\n"),
  );
  const redacted = redactPii(rawText, options.sourceId);
  const redactedAllSheets = redactPii(
    matrices.flat().flat().join("\n").slice(0, 200_000),
    options.sourceId,
  );
  const report = mergePiiReports([redacted.report, redactedAllSheets.report]);
  const redactedComments = comments.map((comment) => ({
    workTitle: comment.workTitle,
    text: redactPii(comment.text, options.sourceId).text,
  }));

  return {
    kind: "review",
    html: buildReviewHtml(titles, redactedComments),
    title: options.fallbackTitle,
    wordCount: countWords(redacted.text),
    layoutPreset: "classic_book",
    piiFindings: report.findings,
    text: redacted.text,
    report,
    workTitles: titles,
    comments: redactedComments,
    reviewEntries: reviewEntries.map((entry) => ({
      ...entry,
      text: redactPii(entry.text, options.sourceId).text,
    })),
  };
}
