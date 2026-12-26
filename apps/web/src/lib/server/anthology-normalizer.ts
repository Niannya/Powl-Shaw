/**
 * P3 — 09 §3 R2 / D21 / D50 合订本归一化（纯函数，无 I/O）。
 *
 * 查询层负责从数据库取行与署名（`server/queries/anthology.ts`），本模块只决定
 * 单篇作品如何变成可排入 A5 合订本的无损内容：
 * - 仅允许 `visibility = 'published'` 进入合订本（纵深防御：非公开输入直接抛错，
 *   绝不把草稿/封存/会员稿内容带进导出流）；
 * - 剥离单篇自由 CSS：`<style>`、`<link rel="stylesheet">`、全部 `style="…"`
 *   内联属性，事件属性与 `javascript:` URL 交由 `sanitizeWorkHtml` 清除；
 * - `quiet_poetry` 竖排稿纸归一化为居中横排诗行（`<p class="anthology-poem-line"
 *   data-orientation="horizontal">`），`<br>` 连打与换行拆成独立诗行，超长行按
 *   120 个码点确定性切分，防止打印分页溢出；
 * - `stage_script` / `pdf_spread` / `parallel_columns` 等版式统一收敛为 `classic_book`
 *   流式正文；`long_gallery` 为纯文字合订本，直接丢弃插图与图注外壳；
 * - 未揭面时丢弃姓名，只接受从一致署名行投影、格式有效的阶段码；无效值回落
 *   `佚名`，本模块不接触用户账号名或评议人身份。
 */

import type { AnthologyExportWorkDto } from "@powlshaw/contracts";

import { sanitizeWorkHtml } from "./workskin-sandbox.ts";

/** 合订本建书篮上限（09 §3 R2）。 */
export const ANTHOLOGY_MAX_WORKS = 50 as const;
/** A5 单页可容纳的 CJK 字数预算。 */
export const ANTHOLOGY_A5_CHARS_PER_PAGE = 1200 as const;
/** 每篇作品在 A5 拼版中预留的题名/扉页附加页。 */
export const ANTHOLOGY_A5_FRONT_MATTER_PAGES = 2 as const;
/** A5 合订本最小页数（含封面/版权页留白）。 */
export const ANTHOLOGY_MIN_A5_PAGES = 4 as const;
/** 单行诗最大码点数，超出按确定性切分。 */
export const ANTHOLOGY_POEM_LINE_MAX_CHARS = 120 as const;
/** 横排诗行类名。 */
export const ANTHOLOGY_POEM_LINE_CLASS = "anthology-poem-line" as const;
/** 诗行/正文统一的横排标记值。 */
export const ANTHOLOGY_HORIZONTAL_ORIENTATION = "horizontal" as const;
/** 未揭面作品的匿名署名。 */
export const ANTHOLOGY_ANONYMOUS_BYLINE = "佚名" as const;

export type AnthologyNormalizationErrorCode = "not_published";

/** 合订本归一化拒绝输入（仅非公开作品会触发）。 */
export class AnthologyNormalizationError extends Error {
  readonly code: AnthologyNormalizationErrorCode;

  constructor(code: AnthologyNormalizationErrorCode, message: string) {
    super(message);
    this.name = "AnthologyNormalizationError";
    this.code = code;
  }
}

export interface NormalizeAnthologyWorkInput {
  readonly slug: string;
  readonly title: string;
  readonly bylineText: string;
  readonly contentHtml: string;
  readonly layoutPreset: string;
  readonly wordCount: number;
  readonly initialPublishedAt: string | null;
  readonly visibility: string;
  readonly bylineRevealed: boolean;
  /** 来自服务端一致署名行，而非建书篮或正文提供的自由文本。 */
  readonly stageAliasCode?: string | null;
}

/** 合订本排版流：诗笺归一化或经典书页流。 */
export type AnthologyFlow = "quiet_poetry" | "classic_book";

/**
 * 版式 → 合订本排版流。仅 `quiet_poetry` 需要逐行改写；其余版式
 * （含 `stage_script`、`pdf_spread`、`parallel_columns`、`long_gallery`）统一走
 * `classic_book` 流式正文，避免把舞台本/跨页/多栏结构带进 A5 单栏。
 */
export function anthologyFlowForLayout(layoutPreset: string): AnthologyFlow {
  return layoutPreset === "quiet_poetry" ? "quiet_poetry" : "classic_book";
}

/**
 * 估算 A5 合订本页数：`ceil(总字数 / 1200) + 篇数 * 2`，最少 4 页。
 * `wordCount` 为 CJK 字数口径（`countWorkskinWords` 同源）。
 */
export function estimateA5Pages(works: readonly { readonly wordCount: number }[]): number {
  let totalChars = 0;
  for (const work of works) {
    totalChars += normalizeWordCount(work.wordCount);
  }
  const contentPages = Math.ceil(totalChars / ANTHOLOGY_A5_CHARS_PER_PAGE);
  const frontMatterPages = works.length * ANTHOLOGY_A5_FRONT_MATTER_PAGES;
  return Math.max(ANTHOLOGY_MIN_A5_PAGES, contentPages + frontMatterPages);
}

/** 单篇作品 → 合订本导出 DTO（`sidenotes` 由查询层回填）。 */
export function normalizeAnthologyWork(input: NormalizeAnthologyWorkInput): AnthologyExportWorkDto {
  if (input.visibility !== "published") {
    throw new AnthologyNormalizationError(
      "not_published",
      `合订本仅收录已发布作品：${input.slug} 当前为 ${input.visibility}`,
    );
  }

  const sanitized = sanitizeWorkHtml(stripFreeFormCss(input.contentHtml ?? ""), input.slug).html;
  const horizontal = stripVerticalWriting(sanitized);
  const html =
    anthologyFlowForLayout(input.layoutPreset) === "quiet_poetry"
      ? normalizeQuietPoetry(horizontal)
      : stripGalleryMedia(horizontal, input.layoutPreset);

  return {
    slug: input.slug,
    title: typeof input.title === "string" ? input.title.trim() : "",
    bylineText: resolveBylineText(input),
    normalizedHorizontalHtml: html,
    sidenotes: [],
    wordCount: normalizeWordCount(input.wordCount),
    publishedYearMonth: toPublishedYearMonth(input.initialPublishedAt),
  };
}

// A stage label and its four-character random suffix, e.g. #W26-7K3M or #R1-G1-7K3M.
const STAGE_ALIAS_PATTERN = /^#[A-Z][A-Z0-9]{0,7}(?:-[A-Z][A-Z0-9]{0,7}){0,2}-[A-Z0-9]{4}$/u;

function resolveBylineText(input: NormalizeAnthologyWorkInput): string {
  if (input.bylineRevealed !== true) {
    const code = input.stageAliasCode;
    return typeof code === "string" && STAGE_ALIAS_PATTERN.test(code)
      ? code
      : ANTHOLOGY_ANONYMOUS_BYLINE;
  }
  const text = typeof input.bylineText === "string" ? input.bylineText.trim() : "";
  return text.length > 0 ? text : ANTHOLOGY_ANONYMOUS_BYLINE;
}

function normalizeWordCount(value: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.floor(value));
}

function toPublishedYearMonth(value: string | null): string | null {
  if (typeof value !== "string" || value.trim().length === 0) return null;
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return null;
  const date = new Date(time);
  const month = `${date.getUTCMonth() + 1}`.padStart(2, "0");
  return `${date.getUTCFullYear()}-${month}`;
}

const STYLE_BLOCK_PATTERN = /<style\b[^>]*>[\s\S]*?<\/style\s*>/gi;
const STYLESHEET_LINK_PATTERN = /<link\b[^>]*>/gi;
const INLINE_STYLE_ATTRIBUTE_PATTERN = /\sstyle\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;

/** 纵深防御：剥离自由 CSS（`<style>`、样式表 link、内联 style 属性）。 */
function stripFreeFormCss(html: string): string {
  return html
    .replace(STYLE_BLOCK_PATTERN, "")
    .replace(STYLESHEET_LINK_PATTERN, "")
    .replace(INLINE_STYLE_ATTRIBUTE_PATTERN, "");
}

const VERTICAL_WRITING_TOKEN = /vertical|tategaki|upright/i;
const CLASS_ATTRIBUTE_PATTERN = /(\s)class="([^"]*)"/g;

/**
 * 移除残余的竖排标识类名。写入管线会剥掉 style，但历史稿可能带
 * `vertical-rl` / `tategaki` / `upright` 一类类名；类名没有配套 CSS 时无渲染
 * 效果，仍应清除以免打印层误读。
 */
function stripVerticalWriting(html: string): string {
  return html.replace(CLASS_ATTRIBUTE_PATTERN, (_match: string, space: string, value: string) => {
    const kept = value
      .split(/\s+/)
      .filter((token) => token.length > 0 && !VERTICAL_WRITING_TOKEN.test(token));
    return kept.length > 0 ? `${space}class="${kept.join(" ")}"` : "";
  });
}

const GALLERY_MEDIA_PATTERNS: readonly RegExp[] = [
  /<img\b[^>]*>/gi,
  /<\/?figure\b[^>]*>/gi,
  /<\/?figcaption\b[^>]*>/gi,
];

/** `long_gallery` 为纯文字合订本：删掉插图与图注外壳，保留文字。 */
function stripGalleryMedia(html: string, layoutPreset: string): string {
  if (layoutPreset !== "long_gallery") return html;
  return GALLERY_MEDIA_PATTERNS.reduce((next, pattern) => next.replace(pattern, ""), html);
}

const POEM_INLINE_TAGS = new Set([
  "a",
  "b",
  "code",
  "del",
  "em",
  "i",
  "ins",
  "mark",
  "rp",
  "rt",
  "ruby",
  "s",
  "small",
  "span",
  "strong",
  "sub",
  "sup",
  "u",
]);

const POEM_BOUNDARY_TAGS = new Set([
  "article",
  "blockquote",
  "caption",
  "div",
  "figcaption",
  "figure",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "hr",
  "li",
  "ol",
  "p",
  "pre",
  "section",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "tr",
  "ul",
]);

const POEM_VOID_TAGS = new Set(["br", "col", "hr", "img", "source", "wbr"]);
const TAG_TOKEN_PATTERN = /<\/?([a-zA-Z][a-zA-Z0-9:-]*)\b[^>]*>/g;
const CLOSING_TAG_PATTERN = /^<\//;
const TAG_NAME_PATTERN = /^<\/?([a-zA-Z][a-zA-Z0-9:-]*)/;

interface Token {
  readonly kind: "tag" | "text";
  readonly raw: string;
  readonly name: string;
  readonly closing: boolean;
}

function tokenizeHtml(html: string): Token[] {
  const tokens: Token[] = [];
  let cursor = 0;
  TAG_TOKEN_PATTERN.lastIndex = 0;
  for (
    let match = TAG_TOKEN_PATTERN.exec(html);
    match !== null;
    match = TAG_TOKEN_PATTERN.exec(html)
  ) {
    if (match.index > cursor) {
      tokens.push({ kind: "text", raw: html.slice(cursor, match.index), name: "", closing: false });
    }
    const nameMatch = TAG_NAME_PATTERN.exec(match[0]);
    tokens.push({
      kind: "tag",
      raw: match[0],
      name: (nameMatch?.[1] ?? "").toLowerCase(),
      closing: CLOSING_TAG_PATTERN.test(match[0]),
    });
    cursor = match.index + match[0].length;
  }
  if (cursor < html.length) {
    tokens.push({ kind: "text", raw: html.slice(cursor), name: "", closing: false });
  }
  return tokens;
}

function stripTags(html: string): string {
  return html.replace(/<[^>]*>/g, "");
}

function closeInlineTag(openingTag: string): string {
  const name = TAG_NAME_PATTERN.exec(openingTag)?.[1] ?? "";
  return `</${name.toLowerCase()}>`;
}

/**
 * 竖排诗 → 独立诗行。`<br>`/换行/段落边界都切行；跨行未闭合的行内标签
 * （`<em>`、`<strong>` 等）在行尾闭合、下一行重新打开，保证每段 HTML 合法。
 */
function splitPoemLines(html: string): string[] {
  const lines: string[] = [];
  let current: string[] = [];
  const inlineStack: string[] = [];

  const flush = (): void => {
    if (current.length === 0 && inlineStack.length === 0) return;
    const closers = [...inlineStack].reverse().map(closeInlineTag).join("");
    const line = `${current.join("")}${closers}`.trim();
    if (stripTags(line).trim().length > 0 || /<img\b/i.test(line)) {
      lines.push(line);
    }
    current = [...inlineStack];
  };

  for (const token of tokenizeHtml(html)) {
    if (token.kind === "text") {
      const segments = token.raw.split("\n");
      for (let index = 0; index < segments.length; index += 1) {
        current.push(segments[index] ?? "");
        if (index < segments.length - 1) flush();
      }
      continue;
    }
    if (token.name === "br") {
      flush();
      continue;
    }
    if (POEM_BOUNDARY_TAGS.has(token.name)) {
      flush();
      continue;
    }
    if (token.name === "img" || POEM_VOID_TAGS.has(token.name)) {
      current.push(token.raw);
      continue;
    }
    if (POEM_INLINE_TAGS.has(token.name)) {
      if (token.closing) {
        const openIndex = findOpenInlineTag(inlineStack, token.name);
        if (openIndex >= 0) inlineStack.splice(openIndex, 1);
      } else if (!token.closing) {
        inlineStack.push(token.raw);
      }
    }
    current.push(token.raw);
  }
  flush();
  return lines;
}

function findOpenInlineTag(inlineStack: readonly string[], name: string): number {
  for (let index = inlineStack.length - 1; index >= 0; index -= 1) {
    const entry = inlineStack[index] ?? "";
    if ((TAG_NAME_PATTERN.exec(entry)?.[1] ?? "").toLowerCase() === name) return index;
  }
  return -1;
}

function splitPoemLineByChars(line: string): string[] {
  const plain = stripTags(line).trim();
  const chars = Array.from(plain);
  if (chars.length <= ANTHOLOGY_POEM_LINE_MAX_CHARS) return [line];
  const chunks: string[] = [];
  for (let index = 0; index < chars.length; index += ANTHOLOGY_POEM_LINE_MAX_CHARS) {
    const chunk = chars
      .slice(index, index + ANTHOLOGY_POEM_LINE_MAX_CHARS)
      .join("")
      .trim();
    if (chunk.length > 0) chunks.push(chunk);
  }
  return chunks;
}

function wrapPoemLine(line: string): string {
  return `<p class="${ANTHOLOGY_POEM_LINE_CLASS}" data-orientation="${ANTHOLOGY_HORIZONTAL_ORIENTATION}">${line}</p>`;
}

/** `quiet_poetry` → 居中横排诗行（每行一个 `<p>`，带横排标记，120 码点硬上限）。 */
function normalizeQuietPoetry(html: string): string {
  return splitPoemLines(html).flatMap(splitPoemLineByChars).map(wrapPoemLine).join("\n");
}
