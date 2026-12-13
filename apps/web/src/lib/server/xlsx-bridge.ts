/**
 * P4 — 06 §4 dual-track review workbook bridge.
 *
 * Reader track: a portable, public `评议` sheet with no account identifiers.
 * Editorial track: the same sheet plus a `_ps_meta` workbook sheet that carries
 * only review/track/work refs, versions and export time — never a user id.
 *
 * Every text cell is escaped against spreadsheet formula injection on export
 * and symmetrically unescaped on import. The citation/postscript appendix is
 * carried inside the body cell behind the `─── [破晓附栏] ───` separator.
 */
import ExcelJS from "exceljs";

import { REVIEW_EXCERPT_MAX_CHARS, type ReviewPassVote } from "@powlshaw/contracts";

export const APPENDIX_SEPARATOR = "─── [破晓附栏] ───";
export const REVIEW_SHEET_NAME = "评议";
export const EDITORIAL_SHEET_NAME = "编辑台";
export const META_SHEET_NAME = "_ps_meta";

const FORMULA_PREFIX = /^[=+\-@\t\r]/u;
const LEADING_WHITESPACE = /^[\s\u00a0\u200b]/u;

export interface ReviewWorkbookCitation {
  readonly judgeDisplayName: string;
  readonly workTitle: string;
  readonly fragment: string;
}

export interface ReviewWorkbookPostscript {
  readonly displayAlias: string;
  readonly contentText: string;
}

export interface ReviewWorkbookRecord {
  readonly reviewRef: string;
  readonly eventSlug: string;
  readonly eventTitle: string;
  readonly trackSlug: string;
  readonly trackName: string;
  readonly workSlug: string | null;
  readonly workTitle: string;
  readonly judgeDisplayName: string;
  readonly publishedDateLabel: string;
  readonly passVote: ReviewPassVote | null;
  readonly version: number;
  readonly bodyMarkdown: string;
  readonly citations: readonly ReviewWorkbookCitation[];
  readonly postscripts: readonly ReviewWorkbookPostscript[];
  readonly secondsCount: number;
}

export interface ReviewWorkbookOptions {
  readonly mode: "reader" | "editorial";
  readonly eventTitle: string;
  readonly exportedAt?: string;
}

export interface ParsedReviewWorkbook {
  readonly records: readonly ReviewWorkbookRecord[];
  readonly errors: readonly string[];
}

/** Prefix a dangerous leading character with `'` so Excel never evaluates it. */
export function escapeSpreadsheetCell(value: string): string {
  const cleaned = value.replace(/\u0000/gu, "");
  if (cleaned.startsWith("'") || FORMULA_PREFIX.test(cleaned) || LEADING_WHITESPACE.test(cleaned)) {
    return `'${cleaned}`;
  }
  return cleaned;
}

/** Strip exactly the guard added by escapeSpreadsheetCell. */
export function unescapeSpreadsheetCell(value: string): string {
  if (!value.startsWith("'")) return value;
  const rest = value.slice(1);
  if (rest.startsWith("'") || FORMULA_PREFIX.test(rest) || LEADING_WHITESPACE.test(rest))
    return rest;
  return value;
}

export function citationLine(citation: ReviewWorkbookCitation): string {
  const work = citation.workTitle.length > 0 ? `《${citation.workTitle}》` : "";
  return `> 引自 @${citation.judgeDisplayName}${work}：${escapeAppendixText(citation.fragment)}`;
}

const CITATION_LINE = /^> 引自 @([^《\r\n]+?)(?:《([^》\r\n]*)》)?：([\s\S]*)$/u;
const POSTSCRIPT_LINE = /^〔附言〕([^：\r\n]*)：([\s\S]*)$/u;

// The exporter owns the two framing newlines; preceding whitespace belongs
// to the payload. Legacy workbooks may use CRLF or single-LF entry breaks.
const APPENDIX_FRAME = /(?:\n\n|\r\n\r\n)─── \[破晓附栏\] ───\r?\n/gu;
const APPENDIX_ENTRY = /(?:^|\n\n|\r\n\r\n|\r?\n)(?=> 引自 @|〔附言〕)/gu;
const BODY_MARKER = /^\\*─── \[破晓附栏\] ───(?=\r?$)/gmu;
const ESCAPED_BODY_MARKER = /^\\(?=\\*─── \[破晓附栏\] ───\r?$)/gmu;
const APPENDIX_TEXT_MARKER = /^\\*(?:> 引自 @|〔附言〕|─── \[破晓附栏\] ───(?=\r?$))/gmu;
const ESCAPED_APPENDIX_TEXT_MARKER = /^\\(?=\\*(?:> 引自 @|〔附言〕|─── \[破晓附栏\] ───\r?$))/gmu;

function escapeAppendixText(text: string): string {
  return text.replace(APPENDIX_TEXT_MARKER, (prefix) => `\\${prefix}`);
}

export function splitAppendices(cell: string): {
  body: string;
  citations: ReviewWorkbookCitation[];
  postscripts: ReviewWorkbookPostscript[];
} {
  const plain = () => ({
    body: cell.replace(ESCAPED_BODY_MARKER, ""),
    citations: [],
    postscripts: [],
  });
  const frame = Array.from(cell.matchAll(APPENDIX_FRAME)).at(-1);
  if (frame === undefined) return plain();

  const appendix = cell.slice(frame.index + frame[0].length);
  const starts = [...appendix.matchAll(APPENDIX_ENTRY)];
  if (starts.length === 0 || appendix.slice(0, starts[0]!.index).trim() !== "") return plain();
  const citations: ReviewWorkbookCitation[] = [];
  const postscripts: ReviewWorkbookPostscript[] = [];
  for (const [index, start] of starts.entries()) {
    const entry = appendix.slice(start.index + start[0].length, starts[index + 1]?.index);
    const citation = CITATION_LINE.exec(entry);
    if (citation) {
      citations.push({
        judgeDisplayName: citation[1]!,
        workTitle: citation[2] ?? "",
        fragment: citation[3]!.replace(ESCAPED_APPENDIX_TEXT_MARKER, ""),
      });
      continue;
    }
    const postscript = POSTSCRIPT_LINE.exec(entry);
    if (!postscript) return plain();
    postscripts.push({
      displayAlias: postscript[1]!,
      contentText: postscript[2]!.replace(ESCAPED_APPENDIX_TEXT_MARKER, ""),
    });
  }
  return {
    body: cell.slice(0, frame.index).replace(ESCAPED_BODY_MARKER, ""),
    citations,
    postscripts,
  };
}

export function composeBodyCell(record: ReviewWorkbookRecord): string {
  const parts = [record.bodyMarkdown.replace(BODY_MARKER, (line) => `\\${line}`)];
  if (record.citations.length > 0 || record.postscripts.length > 0) parts.push(APPENDIX_SEPARATOR);
  for (const citation of record.citations) parts.push(citationLine(citation));
  for (const postscript of record.postscripts) {
    parts.push(`〔附言〕${postscript.displayAlias}：${escapeAppendixText(postscript.contentText)}`);
  }
  return parts.join("\n\n");
}

function passVoteLabel(value: ReviewPassVote | null): string {
  if (value === "pass") return "支持";
  if (value === "fail") return "反对";
  if (value === "abstain") return "弃权";
  return "";
}

function parsePassVote(value: string): ReviewPassVote | null {
  const normalized = value.trim();
  if (normalized === "支持" || normalized === "pass" || normalized === "✓") return "pass";
  if (normalized === "反对" || normalized === "fail" || normalized === "✗") return "fail";
  if (normalized === "弃权" || normalized === "abstain") return "abstain";
  return null;
}

function asBuffer(bytes: Uint8Array): ExcelJS.Buffer {
  return Buffer.from(bytes) as unknown as ExcelJS.Buffer;
}

function styleHeader(row: ExcelJS.Row): void {
  row.font = { bold: true };
  row.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FF1F1A17" },
  };
  row.font = { bold: true, color: { argb: "FFF6F0E6" } };
}

/**
 * Build a workbook for either track. `_ps_meta` is written only for editorial
 * exports; its rows are plain refs and versions so an import can enforce CAS.
 */
export async function buildReviewWorkbook(
  records: readonly ReviewWorkbookRecord[],
  options: ReviewWorkbookOptions,
): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "破晓 PowlShaw";
  workbook.created = new Date();
  const sheet = workbook.addWorksheet(
    options.mode === "editorial" ? EDITORIAL_SHEET_NAME : REVIEW_SHEET_NAME,
    { views: [{ state: "frozen", ySplit: 1 }] },
  );
  const headers = ["评议编号", "作品", "赛道", "评议人", "日期", "投票", "正文", "附议"];
  sheet.addRow(headers.map(escapeSpreadsheetCell));
  styleHeader(sheet.getRow(1));
  sheet.columns = [
    { width: 22 },
    { width: 28 },
    { width: 14 },
    { width: 18 },
    { width: 14 },
    { width: 8 },
    { width: 80 },
    { width: 8 },
  ];
  for (const record of records) {
    const row = sheet.addRow([
      escapeSpreadsheetCell(record.reviewRef),
      escapeSpreadsheetCell(record.workTitle),
      escapeSpreadsheetCell(record.trackName || record.trackSlug),
      escapeSpreadsheetCell(record.judgeDisplayName),
      escapeSpreadsheetCell(record.publishedDateLabel),
      escapeSpreadsheetCell(passVoteLabel(record.passVote)),
      escapeSpreadsheetCell(composeBodyCell(record)),
      String(record.secondsCount),
    ]);
    row.getCell(7).alignment = { wrapText: true, vertical: "top" };
    row.getCell(2).alignment = { wrapText: true, vertical: "top" };
  }
  sheet.autoFilter = { from: "A1", to: "H1" };

  if (options.mode === "editorial") {
    const meta = workbook.addWorksheet(META_SHEET_NAME);
    meta.addRow(["review_ref", "event_slug", "track_slug", "work_slug", "version", "exported_at"]);
    styleHeader(meta.getRow(1));
    for (const record of records) {
      meta.addRow([
        escapeSpreadsheetCell(record.reviewRef),
        escapeSpreadsheetCell(record.eventSlug),
        escapeSpreadsheetCell(record.trackSlug),
        escapeSpreadsheetCell(record.workSlug ?? ""),
        String(record.version),
        escapeSpreadsheetCell(options.exportedAt ?? new Date().toISOString()),
      ]);
    }
  }

  const buffer = await workbook.xlsx.writeBuffer();
  return new Uint8Array(buffer as ArrayBuffer);
}

export function reviewExcerptCell(record: ReviewWorkbookRecord): string {
  return Array.from(record.bodyMarkdown.replace(/\s+/gu, " ").trim())
    .slice(0, REVIEW_EXCERPT_MAX_CHARS)
    .join("");
}

function cellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (Array.isArray(value)) {
    return value
      .map((part) =>
        typeof part === "string"
          ? part
          : typeof part === "object" && part !== null && "text" in part
            ? String(part.text)
            : "",
      )
      .join("");
  }
  if (typeof value === "object" && "richText" in value && Array.isArray(value.richText)) {
    return value.richText.map((part) => part.text).join("");
  }
  return "";
}

const HEADER_ALIASES: Readonly<Record<string, string>> = {
  评议编号: "reviewRef",
  review_ref: "reviewRef",
  作品: "workTitle",
  作品名: "workTitle",
  赛道: "trackName",
  评议人: "judgeDisplayName",
  评论人: "judgeDisplayName",
  评委: "judgeDisplayName",
  日期: "publishedDateLabel",
  投票: "passVote",
  正文: "body",
  评语: "body",
  附议: "secondsCount",
};

function headerKey(value: string): string | null {
  return HEADER_ALIASES[value.trim()] ?? null;
}

/** Parse both tracks. `_ps_meta` fills refs when the visible columns omit them. */
export async function parseReviewWorkbook(bytes: Uint8Array): Promise<ParsedReviewWorkbook> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(asBuffer(bytes));
  const meta = readMeta(workbook);
  const sheet =
    workbook.getWorksheet(EDITORIAL_SHEET_NAME) ??
    workbook.getWorksheet(REVIEW_SHEET_NAME) ??
    workbook.worksheets[0];
  const errors: string[] = [];
  if (!sheet) return { records: [], errors: ["empty_workbook"] };

  let headerRowIndex = 0;
  let mapping = new Map<number, string>();
  for (let rowIndex = 1; rowIndex <= Math.min(sheet.rowCount, 8); rowIndex += 1) {
    const candidate = new Map<number, string>();
    sheet.getRow(rowIndex).eachCell({ includeEmpty: false }, (cell, column) => {
      const key = headerKey(cellText(cell.value));
      if (key !== null && !candidate.has(column)) candidate.set(column, key);
    });
    if (candidate.size >= 3 && [...candidate.values()].includes("body")) {
      headerRowIndex = rowIndex;
      mapping = candidate;
      break;
    }
  }
  if (headerRowIndex === 0) return { records: [], errors: ["header_row_not_found"] };

  const records: ReviewWorkbookRecord[] = [];
  for (let rowIndex = headerRowIndex + 1; rowIndex <= sheet.rowCount; rowIndex += 1) {
    const row = sheet.getRow(rowIndex);
    const values = new Map<string, string>();
    for (const [column, key] of mapping) {
      values.set(key, unescapeSpreadsheetCell(cellText(row.getCell(column).value)));
    }
    const bodyCell = values.get("body") ?? "";
    if (bodyCell.trim().length === 0) continue;
    const reviewRef = values.get("reviewRef") || meta.byRow.get(rowIndex)?.reviewRef || "";
    if (reviewRef.length === 0) {
      errors.push(`row_${rowIndex}_missing_review_ref`);
      continue;
    }
    const appendix = splitAppendices(bodyCell);
    const metaRow = meta.byRef.get(reviewRef);
    records.push({
      reviewRef,
      eventSlug: metaRow?.eventSlug ?? "",
      eventTitle: "",
      trackSlug: metaRow?.trackSlug ?? "",
      trackName: values.get("trackName") ?? "",
      workSlug: metaRow?.workSlug ?? null,
      workTitle: values.get("workTitle") ?? "",
      judgeDisplayName: values.get("judgeDisplayName") ?? "",
      publishedDateLabel: values.get("publishedDateLabel") ?? "",
      passVote: parsePassVote(values.get("passVote") ?? ""),
      version: metaRow?.version ?? 1,
      bodyMarkdown: appendix.body,
      citations: appendix.citations,
      postscripts: appendix.postscripts,
      secondsCount: Number.parseInt(values.get("secondsCount") ?? "0", 10) || 0,
    });
  }
  return { records, errors };
}

interface MetaRow {
  reviewRef: string;
  eventSlug: string;
  trackSlug: string;
  workSlug: string | null;
  version: number;
}

function readMeta(workbook: ExcelJS.Workbook): {
  byRef: Map<string, MetaRow>;
  byRow: Map<number, MetaRow>;
} {
  const byRef = new Map<string, MetaRow>();
  const byRow = new Map<number, MetaRow>();
  const sheet = workbook.getWorksheet(META_SHEET_NAME);
  if (!sheet) return { byRef, byRow };
  for (let rowIndex = 2; rowIndex <= sheet.rowCount; rowIndex += 1) {
    const row = sheet.getRow(rowIndex);
    const reviewRef = unescapeSpreadsheetCell(cellText(row.getCell(1).value));
    if (reviewRef.length === 0) continue;
    const meta: MetaRow = {
      reviewRef,
      eventSlug: unescapeSpreadsheetCell(cellText(row.getCell(2).value)),
      trackSlug: unescapeSpreadsheetCell(cellText(row.getCell(3).value)),
      workSlug: unescapeSpreadsheetCell(cellText(row.getCell(4).value)) || null,
      version: Number.parseInt(cellText(row.getCell(5).value), 10) || 1,
    };
    byRef.set(reviewRef, meta);
    byRow.set(rowIndex, meta);
  }
  return { byRef, byRow };
}
