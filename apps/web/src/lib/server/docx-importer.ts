import type { CssSandboxWarningDto } from "@powlshaw/contracts";
import { countWorkskinWords } from "./workskin-sandbox.ts";

/**
 * `.docx` → HTML importer for the works studio (04 §4 R2).
 *
 * Mammoth produces the structural HTML (headings, emphasis, tables). It never
 * sanitises author markup, so this module is deliberately the last line of the
 * import stage: inline `style` attributes and `<script>` / `<style>` /
 * `<iframe>` blocks are stripped here, while the full HTML policy (classes,
 * links, media routes, …) is applied later by `sanitizeWorkHtml` in the publish
 * pipeline. Keeping the two stages apart avoids importing the stylesheet
 * sandbox into the importer and vice versa.
 */

import mammoth from "mammoth";

/** Hard ceiling for an uploaded `.docx` archive (20 MB). */
export const DOCX_IMPORT_MAX_BYTES = 20 * 1024 * 1024;

/** Mammoth can emit one warning per paragraph; keep DTOs bounded. */
const MAX_DOCX_MESSAGES = 50;
const MAX_WARNING_MESSAGE_CHARS = 500;

const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

const stripControlChars = (value: string): string => value.replace(CONTROL_CHARS, "");

const makeWarning = (
  code: string,
  severity: CssSandboxWarningDto["severity"],
  message: string,
): CssSandboxWarningDto => ({ code, severity, line: null, column: null, message });

export type DocxImportErrorCode = "docx_empty" | "docx_too_large" | "docx_invalid";

/** Thrown for every rejected archive; `code` is safe to branch on. */
export class DocxImportError extends Error {
  readonly code: DocxImportErrorCode;

  constructor(code: DocxImportErrorCode, message: string) {
    super(message);
    this.name = "DocxImportError";
    this.code = code;
  }
}

export interface DocxImportResult {
  html: string;
  plainText: string;
  wordCount: number;
  warnings: CssSandboxWarningDto[];
}

export interface DocxImportOptions {
  readonly maxBytes?: number;
}

export interface DocxMarkupGuardResult {
  readonly html: string;
  readonly warnings: CssSandboxWarningDto[];
}

const BLOCKED_TAGS: ReadonlyArray<{
  readonly tag: string;
  readonly code: string;
  readonly label: string;
}> = [
  { tag: "script", code: "docx_script", label: "<script>" },
  { tag: "style", code: "docx_style_tag", label: "<style>" },
  { tag: "iframe", code: "docx_iframe", label: "<iframe>" },
];

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  apos: "'",
  gt: ">",
  lt: "<",
  nbsp: " ",
  quot: '"',
};

const isScalarCodePoint = (value: number): boolean =>
  Number.isInteger(value) && value >= 0 && value <= 0x10ffff;

const decodeEntities = (value: string): string =>
  value.replace(/&(#\d+|#x[0-9a-fA-F]+|[a-zA-Z]+);/g, (match, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const codePoint = Number.parseInt(body.slice(2), 16);
      return isScalarCodePoint(codePoint) ? String.fromCodePoint(codePoint) : match;
    }
    if (body.startsWith("#")) {
      const codePoint = Number.parseInt(body.slice(1), 10);
      return isScalarCodePoint(codePoint) ? String.fromCodePoint(codePoint) : match;
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? match;
  });

const toPlainText = (html: string): string =>
  decodeEntities(html.replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();

/**
 * Strip the raw-markup escape hatches Mammoth could pass through. Exported so
 * the guard can be exercised directly (a real `.docx` cannot carry raw tags:
 * Mammoth escapes document text).
 */
export function stripDocxUnsafeMarkup(rawHtml: string): DocxMarkupGuardResult {
  const warnings: CssSandboxWarningDto[] = [];
  let html = stripControlChars(rawHtml ?? "");

  for (const blocked of BLOCKED_TAGS) {
    const before = html;
    const paired = new RegExp(`<${blocked.tag}\\b[^>]*>[\\s\\S]*?<\\/${blocked.tag}\\s*>`, "gi");
    const selfClosing = new RegExp(`<${blocked.tag}\\b[^>]*\\/?>`, "gi");
    html = html.replace(paired, "").replace(selfClosing, "");
    if (html !== before) {
      warnings.push(makeWarning(blocked.code, "stripped", `${blocked.label} 已从导入内容中剥离`));
    }
  }

  const beforeStyle = html;
  html = html.replace(/\sstyle\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  if (html !== beforeStyle) {
    warnings.push(
      makeWarning("docx_inline_style", "stripped", "内联 style 已剥离；请把样式写入作品 CSS"),
    );
  }

  return { html, warnings };
}

const toBuffer = (input: Uint8Array | ArrayBuffer | Buffer): Buffer => {
  if (input instanceof ArrayBuffer) return Buffer.from(input);
  if (Buffer.isBuffer(input)) return input;
  return Buffer.from(input);
};

const isZipArchive = (bytes: Buffer): boolean =>
  bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const readMammothWarnings = (
  messages: readonly { readonly message: string }[],
): CssSandboxWarningDto[] =>
  messages
    .slice(0, MAX_DOCX_MESSAGES)
    .map((entry) => stripControlChars(entry.message).trim())
    .filter((message) => message.length > 0)
    .map((message) =>
      makeWarning("docx_message", "warning", message.slice(0, MAX_WARNING_MESSAGE_CHARS)),
    );

/**
 * Convert a Word document to sandbox-ready HTML. Never returns rejected markup:
 * empty/oversized/broken archives throw a `DocxImportError`.
 */
export async function importDocxToHtml(
  input: Uint8Array | ArrayBuffer | Buffer,
  options?: DocxImportOptions,
): Promise<DocxImportResult> {
  const buffer = toBuffer(input);
  if (buffer.byteLength === 0) {
    throw new DocxImportError("docx_empty", "DOCX 文件为空");
  }
  const maxBytes = options?.maxBytes ?? DOCX_IMPORT_MAX_BYTES;
  if (buffer.byteLength > maxBytes) {
    throw new DocxImportError("docx_too_large", `DOCX 超过 ${maxBytes} 字节上限`);
  }
  if (!isZipArchive(buffer)) {
    throw new DocxImportError("docx_invalid", "DOCX 不是有效的 ZIP 容器");
  }

  let conversion: Awaited<ReturnType<typeof mammoth.convertToHtml>>;
  try {
    conversion = await mammoth.convertToHtml({ buffer });
  } catch (error) {
    throw new DocxImportError("docx_invalid", `DOCX 解析失败：${errorMessage(error)}`);
  }

  const guarded = stripDocxUnsafeMarkup(conversion.value);
  const warnings = [...readMammothWarnings(conversion.messages), ...guarded.warnings];
  const html = guarded.html;

  return {
    html,
    plainText: toPlainText(html),
    wordCount: countWorkskinWords(html),
    warnings,
  };
}
