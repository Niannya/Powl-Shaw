/** 从历史“编辑评价 / 评议”TXT 中抽取标题与评语，避免整份文件被当作作品正文。 */
import type { SheetReviewEntry } from "./xlsx.js";

const TITLE_LINE = /^(?:\[[^\]\r\n]+\]\s*)?《([^》\r\n]+)》\s*$/u;
const SIMPLE_REVIEW = /【\s*简评\s*[：:]\s*([\s\S]*?)\s*】/gu;
const APPENDIX_SEPARATOR = "─── [破晓附栏] ───";
const POSTSCRIPT_LINE = /^〔附言〕([^：\r\n]+)：([\s\S]*)$/u;

export interface SplitReviewPostscript {
  readonly displayAlias: string;
  readonly contentText: string;
}

/** 仅在附栏全部由合法附言组成时拆分；含引述等未知内容时原样保留，避免丢文。 */
export function splitReviewPostscripts(text: string): {
  body: string;
  postscripts: readonly SplitReviewPostscript[];
} {
  const frameIndex = text.lastIndexOf(APPENDIX_SEPARATOR);
  if (frameIndex < 0) return { body: text, postscripts: [] };
  const appendix = text.slice(frameIndex + APPENDIX_SEPARATOR.length).trim();
  if (appendix.length === 0) return { body: text.slice(0, frameIndex).trimEnd(), postscripts: [] };
  const postscripts: SplitReviewPostscript[] = [];
  for (const entry of appendix.split(/\n{2,}/u)) {
    const match = POSTSCRIPT_LINE.exec(entry.trim());
    if (!match?.[1] || match[2] === undefined) return { body: text, postscripts: [] };
    postscripts.push({ displayAlias: match[1].trim(), contentText: match[2].trim() });
  }
  return { body: text.slice(0, frameIndex).trimEnd(), postscripts };
}

function reviewerFromFileName(fileName: string): string {
  return fileName
    .replace(/\.(?:txt|md)$/iu, "")
    .replace(/^[^_\-—]*?(?:编辑评价|评议|评审|评语|审稿)\s*[_\-—\s]*/u, "")
    .trim();
}

/**
 * 支持两类真实历史格式：
 * - `[赛道]《标题》` + `【简评：……】`；
 * - `《标题》` + 多段自由评议，直到下一个标题行。
 */
export function extractTxtReviewEntries(
  text: string,
  sourceId: string,
  fileName: string,
): SheetReviewEntry[] {
  const reviewerLabel = reviewerFromFileName(fileName);
  const lines = text
    .replace(/^\uFEFF/u, "")
    .replace(/\r\n?/gu, "\n")
    .split("\n");
  const headings: { readonly index: number; readonly workTitle: string }[] = [];
  for (const [index, line] of lines.entries()) {
    const match = TITLE_LINE.exec(line.trim());
    if (match?.[1]) headings.push({ index, workTitle: match[1].trim() });
  }

  const entries: SheetReviewEntry[] = [];
  for (const [headingIndex, heading] of headings.entries()) {
    const nextIndex = headings[headingIndex + 1]?.index ?? lines.length;
    const segment = lines
      .slice(heading.index + 1, nextIndex)
      .join("\n")
      .trim();
    if (segment.length === 0) continue;
    const simple = [...segment.matchAll(SIMPLE_REVIEW)].at(-1)?.[1]?.trim();
    const body = simple && simple.length > 0 ? simple : segment;
    if (body.length === 0) continue;
    entries.push({
      sheetName: "TXT评议",
      cellKey: `line:${heading.index + 1}`,
      workTitle: heading.workTitle,
      reviewerLabel,
      text: body,
    });
  }
  return entries;
}

const NAMED_REVIEWER_HEADING = /^第[0-9一二三四五六七八九十百]+位特邀评委\s*[：:]?$/u;
const REVIEW_COMMENT_HEADING = /^评语\s*[：:]?$/u;
const VOTE_RESULT_HEADING = /^投票结果\s*[：:]?$/u;
const TITLE_COMMENT_LINE = /^《([^》]+)》\s*[：:]\s*(.*)$/u;
const SIMPLE_TITLE_LINE = /^《([^》]+)》\s*[：:]?\s*(.*)$/u;
const EDITOR_WORK_HEADING = /^\[[^\]\r\n]+\]\s*《([^》]+)》\s*$/u;
const EDITOR_COMMENT_START = /^([^：:【】\s]{1,20})\s*[：:]\s*【(.*)$/u;
const LETTERED_WORK_HEADING =
  /^([A-Da-d]\d?)\s*(?:《([^》]+)》|([^《\s][^（）]*?))\s*(?:[（(]晋级[）)])?\s*$/u;
const EVALUATION_MARKER = /^评价\s*(\d+)\s*[：:]?\s*(.*)$/u;
const GROUP_HEADING = /^(?:科幻组|奇幻组)[^：:]*[：:]\s*$/u;
const SCORE_LINE = /^(?:大众|评审|总分|得分|评分|分数)\s*[：:]/u;
const RATING_LINE = /(?:^|\s)[一二三四五六七八九十\d]+\s*星(?:\s|$)/u;

function normalizeReviewLines(paragraphs: readonly string[]): string[] {
  return paragraphs
    .flatMap((paragraph) =>
      paragraph
        .replace(/^\uFEFF/u, "")
        .replace(/\r\n?/gu, "\n")
        .split("\n"),
    )
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function isSkippableReviewLine(line: string): boolean {
  return (
    NAMED_REVIEWER_HEADING.test(line) ||
    REVIEW_COMMENT_HEADING.test(line) ||
    VOTE_RESULT_HEADING.test(line) ||
    GROUP_HEADING.test(line) ||
    SCORE_LINE.test(line) ||
    RATING_LINE.test(line) ||
    EVALUATION_MARKER.test(line)
  );
}

function makeDocxReviewEntry(
  workTitle: string,
  reviewerLabel: string,
  textLines: readonly string[],
  cellKey: string,
): SheetReviewEntry | null {
  const title = workTitle.trim();
  const text = textLines.join("\n").trim();
  if (title.length === 0 || text.length === 0) return null;
  return { sheetName: "DOCX评议", cellKey, workTitle: title, reviewerLabel, text };
}

function reviewerNameFromBio(line: string): string {
  const match = /^([^，。：:\s]{1,20})[，。：:]/u.exec(line);
  if (match?.[1]) return match[1].trim();
  return line.split(/\s+/u)[0]?.trim() ?? "";
}

function extractNamedReviewerEntries(lines: readonly string[]): SheetReviewEntry[] {
  const entries: SheetReviewEntry[] = [];
  let index = 0;
  while (index < lines.length) {
    if (!NAMED_REVIEWER_HEADING.test(lines[index] ?? "")) {
      index += 1;
      continue;
    }
    let cursor = index + 1;
    let reviewerLabel = "";
    while (
      cursor < lines.length &&
      !REVIEW_COMMENT_HEADING.test(lines[cursor] ?? "") &&
      !NAMED_REVIEWER_HEADING.test(lines[cursor] ?? "") &&
      !VOTE_RESULT_HEADING.test(lines[cursor] ?? "")
    ) {
      if (reviewerLabel.length === 0) reviewerLabel = reviewerNameFromBio(lines[cursor] ?? "");
      cursor += 1;
    }
    if (!REVIEW_COMMENT_HEADING.test(lines[cursor] ?? "")) {
      index = cursor;
      continue;
    }
    cursor += 1;
    let current: {
      readonly title: string;
      readonly textLines: string[];
      readonly line: number;
    } | null = null;
    const flush = (): void => {
      if (current === null) return;
      const entry = makeDocxReviewEntry(
        current.title,
        reviewerLabel,
        current.textLines,
        `paragraph:${current.line + 1}`,
      );
      if (entry !== null) entries.push(entry);
      current = null;
    };
    while (cursor < lines.length) {
      const line = lines[cursor] ?? "";
      if (NAMED_REVIEWER_HEADING.test(line) || VOTE_RESULT_HEADING.test(line)) break;
      const titleMatch = TITLE_COMMENT_LINE.exec(line);
      if (titleMatch) {
        flush();
        const inline = titleMatch[2]?.trim() ?? "";
        current = {
          title: titleMatch[1]?.trim() ?? "",
          textLines: inline.length > 0 ? [inline] : [],
          line: cursor,
        };
      } else if (current !== null && !isSkippableReviewLine(line)) {
        current.textLines.push(line);
      }
      cursor += 1;
    }
    flush();
    index = cursor;
  }
  return entries;
}

function extractEditorEntries(lines: readonly string[]): SheetReviewEntry[] {
  const entries: SheetReviewEntry[] = [];
  let index = 0;
  while (index < lines.length) {
    const heading = EDITOR_WORK_HEADING.exec(lines[index] ?? "");
    if (!heading) {
      index += 1;
      continue;
    }
    const workTitle = heading[1]?.trim() ?? "";
    const headingIndex = index;
    let cursor = index + 1;
    while (cursor < lines.length && !EDITOR_WORK_HEADING.test(lines[cursor] ?? "")) {
      const comment = EDITOR_COMMENT_START.exec(lines[cursor] ?? "");
      if (!comment) {
        cursor += 1;
        continue;
      }
      const reviewerLabel = comment[1]?.trim() ?? "";
      let text = comment[2] ?? "";
      let end = cursor + 1;
      while (
        !text.includes("】") &&
        end < lines.length &&
        !EDITOR_WORK_HEADING.test(lines[end] ?? "")
      ) {
        text += `\n${lines[end] ?? ""}`;
        end += 1;
      }
      const closingIndex = text.indexOf("】");
      if (closingIndex >= 0) text = text.slice(0, closingIndex);
      const entry = makeDocxReviewEntry(
        workTitle,
        reviewerLabel,
        text.split("\n"),
        `paragraph:${headingIndex + 1}:${reviewerLabel}`,
      );
      if (entry !== null) entries.push(entry);
      cursor = end;
    }
    index = cursor;
  }
  return entries;
}

function extractLetteredEvaluationEntries(lines: readonly string[]): SheetReviewEntry[] {
  const entries: SheetReviewEntry[] = [];
  let index = 0;
  while (index < lines.length) {
    const heading = LETTERED_WORK_HEADING.exec(lines[index] ?? "");
    if (!heading) {
      index += 1;
      continue;
    }
    const workTitle = (heading[2] ?? heading[3] ?? "").trim();
    let cursor = index + 1;
    let current: {
      readonly number: string;
      readonly textLines: string[];
      readonly line: number;
    } | null = null;
    const flush = (): void => {
      if (current === null) return;
      const entry = makeDocxReviewEntry(
        workTitle,
        `评价${current.number}`,
        current.textLines,
        `paragraph:${current.line + 1}`,
      );
      if (entry !== null) entries.push(entry);
      current = null;
    };
    while (cursor < lines.length) {
      const line = lines[cursor] ?? "";
      if (LETTERED_WORK_HEADING.test(line) || GROUP_HEADING.test(line)) break;
      if (SCORE_LINE.test(line)) {
        cursor += 1;
        continue;
      }
      const evaluation = EVALUATION_MARKER.exec(line);
      if (evaluation) {
        flush();
        const inline = evaluation[2]?.trim() ?? "";
        current = {
          number: evaluation[1] ?? "",
          textLines: inline.length > 0 ? [inline] : [],
          line: cursor,
        };
      } else if (current !== null && !isSkippableReviewLine(line)) {
        current.textLines.push(line);
      }
      cursor += 1;
    }
    flush();
    index = cursor;
  }
  return entries;
}

function extractSimpleTitleEntries(lines: readonly string[]): SheetReviewEntry[] {
  const entries: SheetReviewEntry[] = [];
  let index = 0;
  while (index < lines.length) {
    const heading = SIMPLE_TITLE_LINE.exec(lines[index] ?? "");
    if (!heading) {
      index += 1;
      continue;
    }
    const workTitle = heading[1]?.trim() ?? "";
    const headingIndex = index;
    const inline = heading[2]?.trim() ?? "";
    const textLines = inline.length > 0 ? [inline] : [];
    let cursor = index + 1;
    while (cursor < lines.length && !SIMPLE_TITLE_LINE.test(lines[cursor] ?? "")) {
      const line = lines[cursor] ?? "";
      if (!isSkippableReviewLine(line)) textLines.push(line);
      cursor += 1;
    }
    const entry = makeDocxReviewEntry(
      workTitle,
      "DOCX评议",
      textLines,
      `paragraph:${headingIndex + 1}`,
    );
    if (entry !== null) entries.push(entry);
    index = cursor;
  }
  return entries;
}

/** DOCX 非表格评议：特邀评委分节、编号评价、编辑括号评语与纯标题评论。 */
export function extractDocxTextReviewEntries(paragraphs: readonly string[]): SheetReviewEntry[] {
  const lines = normalizeReviewLines(paragraphs);
  if (lines.length === 0) return [];
  const named = extractNamedReviewerEntries(lines);
  if (named.length > 0) return named;
  const editors = extractEditorEntries(lines);
  if (editors.length > 0) return editors;
  const lettered = extractLetteredEvaluationEntries(lines);
  if (lettered.length > 0) return lettered;
  return extractSimpleTitleEntries(lines);
}
