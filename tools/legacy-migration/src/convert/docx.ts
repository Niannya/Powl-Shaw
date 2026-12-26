/**
 * DOCX（OOXML）转换：正文段落 + `w:txbxContent` 文本框 + `m:oMath` 公式 + 脚注。
 *
 * 元数据 `docProps/core.xml` 中的真实姓名（`dc:creator` / `cp:lastModifiedBy`）
 * 一律不进入 HTML 或 bundle，仅记一条 `real_name` 审计发现。
 */
import { unzipSync } from "fflate";
import mammoth from "mammoth";
import { ConversionError } from "../errors.js";
import { deterministicId, sha256Hex } from "../ids.js";
import {
  applyParagraphLanguages,
  decodeHtmlEntities,
  escapeHtml,
  htmlToPlainText,
  realNameFinding,
  redactPii,
  sanitizeHtml,
  type PiiFinding,
} from "../pii.js";
import { cleanExtractedText, countWords, normalizeWhitespace, truncateChars } from "../text.js";
import type { LayoutPreset, PiiReport } from "../types.js";
import {
  childNamed,
  findAll,
  nodeAttr,
  nodeChildren,
  nodeName,
  nodeText,
  parseOrderedXml,
  type XmlNode,
} from "../xml.js";
import type { SheetReviewEntry } from "./xlsx.js";
import { extractDocxTextReviewEntries } from "./review-text.js";

export interface DocxInlineImage {
  readonly id: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly byteSize: number;
  readonly sha256: string;
  readonly data: Uint8Array;
}

export interface ConvertedDocument {
  readonly html: string;
  readonly title: string;
  readonly wordCount: number;
  readonly layoutPreset: LayoutPreset;
  readonly piiFindings: readonly PiiFinding[];
  readonly text: string;
  readonly report: PiiReport;
  /** DOCX 评议表或正文分节中抽取的历史评议；普通作品为空数组。 */
  readonly reviewEntries?: readonly SheetReviewEntry[];
  /** DOCX 内联图片的原始字节与稳定元数据，供 bundle 注册媒体。 */
  readonly inlineImages?: readonly DocxInlineImage[];
}

interface RawParagraph {
  readonly text: string;
  readonly heading: boolean;
  readonly textbox: boolean;
  readonly math: boolean;
}

function decodeEntry(zip: Record<string, Uint8Array>, path: string): string | null {
  const bytes = zip[path];
  if (!bytes) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    throw new ConversionError("unsupported_type", `DOCX 中的 ${path} 不是有效的 UTF-8`);
  }
}

function unzipDocx(buffer: Uint8Array): Record<string, Uint8Array> {
  try {
    return unzipSync(buffer);
  } catch (error) {
    throw new ConversionError(
      "unsupported_type",
      `不是有效的 DOCX/ZIP: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

const HEADING_STYLE = /^(?:Heading|标题)\s*[1-6]?$/iu;

function isHeadingParagraph(paragraph: XmlNode): boolean {
  const pPr = childNamed(paragraph, "w:pPr");
  if (!pPr) return false;
  const style = childNamed(pPr, "w:pStyle");
  if (style) {
    const value = nodeAttr(style, "w:val") ?? "";
    if (HEADING_STYLE.test(value)) return true;
  }
  const outline = childNamed(pPr, "w:outlineLvl");
  if (outline) {
    const level = Number.parseInt(nodeAttr(outline, "w:val") ?? "", 10);
    if (Number.isFinite(level) && level >= 0 && level <= 1) return true;
  }
  return false;
}

interface ParagraphScan {
  text: string;
  math: boolean;
}

function scanParagraphRuns(node: XmlNode, state: ParagraphScan, skipTextboxes: boolean): void {
  const name = nodeName(node);
  if (name === null) {
    const text = node["#text"];
    if (typeof text === "string") state.text += text;
    return;
  }
  if (skipTextboxes && name === "w:txbxContent") return;
  if (name === "w:delText" || name === "w:instrText") return;
  if (name === "w:t" || name === "m:t") {
    const text = nodeText(node);
    state.text += text;
    if (name === "m:t" && text.trim().length > 0) state.math = true;
    return;
  }
  if (name === "w:tab") {
    state.text += " ";
    return;
  }
  if (name === "w:br" || name === "w:cr") {
    state.text += "\n";
    return;
  }
  if (name === "w:noBreakHyphen") {
    state.text += "-";
    return;
  }
  for (const child of nodeChildren(node)) {
    scanParagraphRuns(child, state, skipTextboxes);
  }
}

function parseParagraph(paragraph: XmlNode, textbox: boolean): RawParagraph {
  const state: ParagraphScan = { text: "", math: false };
  scanParagraphRuns(paragraph, state, true);
  return {
    text: normalizeWhitespace(state.text),
    heading: isHeadingParagraph(paragraph),
    textbox,
    math: state.math,
  };
}

function collectParagraphs(nodes: readonly XmlNode[]): {
  body: RawParagraph[];
  textboxes: RawParagraph[];
  nonTable: RawParagraph[];
} {
  const textboxNodes = new Set<XmlNode>();
  for (const holder of findAll(nodes, "w:txbxContent")) {
    for (const paragraph of findAll(nodeChildren(holder), "w:p")) {
      textboxNodes.add(paragraph);
    }
  }
  const tableParagraphNodes = new Set<XmlNode>();
  for (const table of findAll(nodes, "w:tbl")) {
    for (const paragraph of findAll(nodeChildren(table), "w:p")) {
      tableParagraphNodes.add(paragraph);
    }
  }

  const body: RawParagraph[] = [];
  const textboxes: RawParagraph[] = [];
  const nonTable: RawParagraph[] = [];
  for (const paragraph of findAll(nodes, "w:p")) {
    const isTextbox = textboxNodes.has(paragraph);
    const parsed = parseParagraph(paragraph, isTextbox);
    if (parsed.text.length === 0) continue;
    if (isTextbox) textboxes.push(parsed);
    else {
      body.push(parsed);
      if (!tableParagraphNodes.has(paragraph)) nonTable.push(parsed);
    }
  }
  return { body, textboxes, nonTable };
}

const REVIEW_DOCX_PATTERN = /评议|评论|评审|投票理由|评语|审稿/iu;
const REVIEW_TABLE_HEADERS = new Set(["作品", "作品名", "文章名", "题目", "评议", "评论", "评语"]);

function extractDocxReviewEntries(
  nodes: readonly XmlNode[],
  sourceId: string,
  nonTableParagraphs: readonly RawParagraph[],
): SheetReviewEntry[] {
  if (!REVIEW_DOCX_PATTERN.test(sourceId)) return [];
  const entries: SheetReviewEntry[] = [];
  const tables = findAll(nodes, "w:tbl");
  for (const [tableIndex, table] of tables.entries()) {
    const rows = findAll(nodeChildren(table), "w:tr");
    for (const [rowIndex, row] of rows.entries()) {
      const cells = findAll(nodeChildren(row), "w:tc").map((cell) =>
        normalizeWhitespace(nodeText(cell)),
      );
      let titleIndex: number;
      let commentIndex: number;
      if (cells.length >= 4) {
        titleIndex = 2;
        commentIndex = 3;
      } else if (cells.length === 3) {
        titleIndex = 1;
        commentIndex = 2;
      } else if (cells.length === 2) {
        titleIndex = 0;
        commentIndex = 1;
      } else {
        continue;
      }
      const workTitle = cells[titleIndex]?.trim() ?? "";
      const text = cells[commentIndex]?.trim() ?? "";
      if (workTitle.length === 0 || text.length === 0) continue;
      if (REVIEW_TABLE_HEADERS.has(workTitle) || REVIEW_TABLE_HEADERS.has(text)) continue;
      entries.push({
        sheetName: "DOCX评议",
        cellKey: `table:${tableIndex}:row:${rowIndex}:col:${commentIndex}`,
        workTitle,
        reviewerLabel: /投票理由/u.test(sourceId) ? "评审投票理由" : "DOCX评议",
        text,
      });
    }
  }
  entries.push(
    ...extractDocxTextReviewEntries(nonTableParagraphs.map((paragraph) => paragraph.text)),
  );
  return entries;
}

const INLINE_IMAGE_DATA_URI =
  /data:(image\/(?:png|jpe?g|gif|webp|bmp));base64,([A-Za-z0-9+/=]+)/giu;

function imageExtension(mimeType: string): string {
  switch (mimeType) {
    case "image/jpeg":
    case "image/jpg":
      return "jpg";
    default:
      return mimeType.slice("image/".length);
  }
}

function extractInlineImages(html: string, sourceId: string): DocxInlineImage[] {
  const images: DocxInlineImage[] = [];
  const seenHashes = new Set<string>();
  for (const match of html.matchAll(INLINE_IMAGE_DATA_URI)) {
    const mimeType = match[1]?.toLowerCase();
    const base64 = match[2];
    if (mimeType === undefined || base64 === undefined) continue;
    const data = new Uint8Array(Buffer.from(base64, "base64"));
    if (data.byteLength === 0) continue;
    const sha256 = sha256Hex(data);
    if (seenHashes.has(sha256)) continue;
    seenHashes.add(sha256);
    images.push({
      id: deterministicId("inline_media", `${sourceId}:${images.length}:${sha256}`),
      fileName: `inline-${sha256.slice(0, 12)}.${imageExtension(mimeType)}`,
      mimeType,
      byteSize: data.byteLength,
      sha256,
      data,
    });
  }
  return images;
}

function collectFootnotes(zip: Record<string, Uint8Array>): string[] {
  const xml = decodeEntry(zip, "word/footnotes.xml");
  if (xml === null) return [];
  const parsed = parseOrderedXml(xml);
  const notes: string[] = [];
  for (const footnote of findAll(parsed.nodes, "w:footnote")) {
    const id = nodeAttr(footnote, "w:id");
    if (id === "-1" || id === "0" || id === null) continue;
    const text = normalizeWhitespace(
      findAll(nodeChildren(footnote), "w:p")
        .map((paragraph) => {
          const state: ParagraphScan = { text: "", math: false };
          scanParagraphRuns(paragraph, state, true);
          return state.text;
        })
        .join(" "),
    );
    if (text.length > 0) notes.push(text);
  }
  return notes;
}

function coreMetadataFindings(zip: Record<string, Uint8Array>, sourceId: string): PiiFinding[] {
  const xml = decodeEntry(zip, "docProps/core.xml");
  if (xml === null) return [];
  const parsed = parseOrderedXml(xml);
  const findings: PiiFinding[] = [];
  for (const tag of ["dc:creator", "cp:lastModifiedBy"]) {
    for (const node of findAll(parsed.nodes, tag)) {
      if (nodeText(node).trim().length > 0) findings.push(realNameFinding(sourceId));
    }
  }
  return findings;
}

function renderParagraph(paragraph: RawParagraph, className?: string): string {
  const lang = applyParagraphLanguages(`<p>${escapeHtml(paragraph.text)}</p>`);
  if (className === undefined) return lang;
  return lang.replace(/^<p/iu, `<p class="${className}"`);
}

async function mammothHtml(buffer: Uint8Array): Promise<string> {
  try {
    const result = await mammoth.convertToHtml({ buffer: Buffer.from(buffer) });
    return result.value;
  } catch {
    return "";
  }
}

const POLLUTED_FIELD_HREF = /(?:&quot;|")(?:\s|\\t)+(?:&quot;|")/iu;
const ANCHOR_TAG = /<a\b([^>]*)>([\s\S]*?)<\/a>/giu;
const HREF_ATTRIBUTE = /(^|\s)href\s*=\s*("([^"]*)"|'([^']*)')/iu;

function repairMammothHyperlinks(html: string): string {
  return html.replace(ANCHOR_TAG, (full, attrs: string, inner: string) => {
    const href = HREF_ATTRIBUTE.exec(attrs);
    if (href === null) return full;
    const rawHref = href[3] ?? href[4] ?? "";
    if (!POLLUTED_FIELD_HREF.test(rawHref)) return full;

    const firstUrl = rawHref.split(/(?:&quot;|")/u, 1)[0]?.trim() ?? "";
    let url: URL;
    try {
      url = new URL(decodeHtmlEntities(firstUrl));
    } catch {
      return full;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") return full;

    const remainingAttrs = attrs
      .replace(href[0], "")
      .replace(/(^|\s)target\s*=\s*(?:"[^"]*"|'[^']*')/giu, "$1")
      .replace(/(^|\s)rel\s*=\s*(?:"[^"]*"|'[^']*')/giu, "$1");
    return `<a${remainingAttrs} href="${escapeHtml(url.toString())}" target="_blank" rel="noopener noreferrer nofollow">${inner}</a>`;
  });
}

export interface DocxOptions {
  readonly sourceId: string;
  readonly fallbackTitle: string;
}

export async function convertDocx(
  buffer: Uint8Array,
  options: DocxOptions,
): Promise<ConvertedDocument> {
  const zip = unzipDocx(buffer);
  const documentXml = decodeEntry(zip, "word/document.xml");
  if (documentXml === null) {
    throw new ConversionError("unsupported_type", "DOCX 缺少 word/document.xml");
  }

  const parsed = parseOrderedXml(documentXml);
  const { body, textboxes, nonTable } = collectParagraphs(parsed.nodes);
  const footnotes = collectFootnotes(zip);
  const metadataFindings = coreMetadataFindings(zip, options.sourceId);
  const reviewEntries = extractDocxReviewEntries(parsed.nodes, options.sourceId, nonTable).map(
    (entry) => {
      const workTitle = redactPii(entry.workTitle, options.sourceId).text;
      const reviewerLabel = redactPii(entry.reviewerLabel, options.sourceId).text;
      const text = redactPii(entry.text, options.sourceId).text;
      return { ...entry, workTitle, reviewerLabel, text };
    },
  );

  const rawText = normalizeWhitespace(
    [
      ...body.map((p) => p.text),
      ...textboxes.map((p) => p.text),
      ...footnotes.map((note) => `[注] ${note}`),
    ].join("\n\n"),
  );
  if (countWords(rawText) === 0 && htmlToPlainText(await mammothHtml(buffer)).trim().length === 0) {
    throw new ConversionError("empty_document", "DOCX 无有效正文");
  }

  const textRedaction = redactPii(rawText, options.sourceId);
  const baseHtmlRaw = sanitizeHtml(
    applyParagraphLanguages(cleanExtractedText(repairMammothHyperlinks(await mammothHtml(buffer)))),
  );
  const baseRedaction = redactPii(baseHtmlRaw, options.sourceId);
  const baseHtml = baseRedaction.text;

  const existingText = normalizeWhitespace(htmlToPlainText(baseHtml));
  const extras: string[] = [];
  for (const paragraph of [...textboxes, ...body.filter((p) => p.math)]) {
    if (paragraph.text.length === 0) continue;
    if (existingText.includes(paragraph.text)) continue;
    extras.push(renderParagraph(paragraph, "legacy-textbox"));
  }
  for (const note of footnotes) {
    extras.push(
      renderParagraph(
        { text: `[注] ${note}`, heading: false, textbox: false, math: false },
        "legacy-footnote",
      ),
    );
  }

  let html = baseHtml;
  if (htmlToPlainText(html).trim().length === 0) {
    html = body
      .map((paragraph) => {
        const rendered = renderParagraph(paragraph);
        if (!paragraph.heading) return rendered;
        return rendered.replace(/^<p/iu, "<h2").replace(/<\/p>\s*$/iu, "</h2>");
      })
      .join("\n");
  }
  if (extras.length > 0) html = `${html}\n${extras.join("\n")}`;
  html = sanitizeHtml(html);

  // 最终护栏：对所有段落再补 lang，并重新扫描 HTML 纯文本。
  html = applyParagraphLanguages(html);
  const finalRedaction = redactPii(html, options.sourceId);
  html = finalRedaction.text;

  const heading = body.find((paragraph) => paragraph.heading);
  const title = truncateChars(
    normalizeWhitespace(heading?.text ?? options.fallbackTitle) || options.fallbackTitle,
    120,
  );

  const report: PiiReport = {
    highRiskFindings:
      textRedaction.report.highRiskFindings +
      baseRedaction.report.highRiskFindings +
      finalRedaction.report.highRiskFindings,
    lowRiskMasked:
      textRedaction.report.lowRiskMasked +
      baseRedaction.report.lowRiskMasked +
      finalRedaction.report.lowRiskMasked,
    findings: [
      ...textRedaction.report.findings,
      ...baseRedaction.report.findings,
      ...finalRedaction.report.findings,
      ...metadataFindings,
    ],
  };

  return {
    html,
    title,
    wordCount: countWords(textRedaction.text),
    layoutPreset: "classic_book",
    piiFindings: report.findings,
    text: textRedaction.text,
    report,
    reviewEntries,
    inlineImages: extractInlineImages(baseHtmlRaw, options.sourceId),
  };
}
