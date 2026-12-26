/**
 * PDF：登记为媒体 + `pdf_spread` 作品，并抽取纯文本供 FTS5（10 §R1）。
 *
 * 抽取优先调用系统 `pdftotext`（xpdf/poppler 均可，经临时文件）。当输出呈现
 * 明显乱码时，改用 PDF.js 并通过本地 HTTP 服务提供 bundled CMaps/标准字体；
 * 最后才退回 fflate 内容流解析。扫描版 PDF 没有文本层时保持空文本。
 */
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { inflateSync } from "fflate";

import { redactPii } from "../pii.js";
import { cleanExtractedText, countWords } from "../text.js";
import type { LayoutPreset } from "../types.js";
import type { ConvertedDocument } from "./docx.js";

export interface PdfOptions {
  readonly sourceId: string;
  readonly fallbackTitle: string;
}

const PDFTOTEXT_TIMEOUT_MS = 30_000;
const PDFJS_WEB_PACKAGE = new URL("../../../../apps/web/package.json", import.meta.url);
const SUSPICIOUS_PDF_SYMBOLS = /[¢£¤¦¨ª«¬®¯¶¸¹º»¼½¾¿ˇ˛˜˚]/gu;
const SUSPICIOUS_PDF_RUN = /[¢£¤¦¨ª«¬®¯¶¸¹º»¼½¾¿ˇ˛˜˚]{3,}/gu;
const REPLACEMENT_CHARACTERS = /\uFFFD/gu;
const PRIVATE_USE_CHARACTERS = /[\uE000-\uF8FF]/gu;

interface PdfjsLoadOptions {
  readonly data: Uint8Array;
  readonly cMapUrl: string;
  readonly cMapPacked: true;
  readonly standardFontDataUrl: string;
  readonly useSystemFonts: false;
  readonly useWorkerFetch: true;
  readonly verbosity: 0;
}

interface PdfjsDocument {
  readonly numPages: number;
  getPage(pageNumber: number): Promise<{
    getTextContent(): Promise<{ readonly items: readonly unknown[] }>;
  }>;
  cleanup(): Promise<void>;
}

interface PdfjsLoadingTask {
  readonly promise: Promise<PdfjsDocument>;
  destroy(): Promise<void>;
}

interface PdfjsModule {
  getDocument(options: PdfjsLoadOptions): PdfjsLoadingTask;
}

function countMatches(text: string, pattern: RegExp): number {
  return text.match(pattern)?.length ?? 0;
}

/** pdftotext 在缺失 CMap 时常把中文映射成批量的拉丁符号。 */
export function isLowQualityPdfText(text: string): boolean {
  if (text.length === 0) return false;
  const suspicious = countMatches(text, SUSPICIOUS_PDF_SYMBOLS);
  const replacements = countMatches(text, REPLACEMENT_CHARACTERS);
  const privateUse = countMatches(text, PRIVATE_USE_CHARACTERS);
  const noisy = suspicious + replacements + privateUse;
  if (noisy < 24 || noisy / text.length < 0.0002) return false;
  const suspiciousRuns = countMatches(text, SUSPICIOUS_PDF_RUN);
  return suspiciousRuns >= 2 || replacements >= 8 || privateUse >= 8 || suspicious >= 64;
}

function runPdftotext(buffer: Uint8Array): string | null {
  if (process.env["POWLSHAW_PDFTOTEXT"] === "0") return null;
  const binary = process.env["POWLSHAW_PDFTOTEXT"] ?? "pdftotext";
  const dir = mkdtempSync(join(tmpdir(), "powlshaw-pdf-"));
  const file = join(dir, "input.pdf");
  try {
    writeFileSync(file, buffer);
    const result = spawnSync(binary, ["-enc", "UTF-8", "-layout", file, "-"], {
      encoding: "utf8",
      timeout: PDFTOTEXT_TIMEOUT_MS,
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true,
    });
    if (result.status === 0 && typeof result.stdout === "string") {
      return result.stdout;
    }
    return null;
  } catch {
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function resolvePdfjs(): { readonly moduleUrl: string; readonly packageRoot: string } | null {
  try {
    const requireFromWeb = createRequire(PDFJS_WEB_PACKAGE);
    const packageJson = requireFromWeb.resolve("pdfjs-dist/package.json");
    const modulePath = requireFromWeb.resolve("pdfjs-dist/legacy/build/pdf.mjs");
    return {
      moduleUrl: pathToFileURL(modulePath).href,
      packageRoot: dirname(packageJson),
    };
  } catch {
    return null;
  }
}

async function withPdfjsAssetServer<T>(
  packageRoot: string,
  run: (baseUrl: string) => Promise<T>,
): Promise<T> {
  const cmapRoot = resolve(packageRoot, "cmaps");
  const fontRoot = resolve(packageRoot, "standard_fonts");
  const server = createServer((request, response) => {
    void (async () => {
      try {
        const requestUrl = new URL(request.url ?? "/", "http://127.0.0.1");
        const relativePath = decodeURIComponent(requestUrl.pathname).replace(/^\/+/, "");
        const filePath = resolve(packageRoot, relativePath);
        if (
          !filePath.startsWith(`${cmapRoot}${sep}`) &&
          !filePath.startsWith(`${fontRoot}${sep}`)
        ) {
          response.writeHead(404);
          response.end();
          return;
        }
        const data = await readFile(filePath);
        response.writeHead(200, { "Content-Type": "application/octet-stream" });
        response.end(data);
      } catch {
        response.writeHead(404);
        response.end();
      }
    })();
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", rejectListen);
      resolveListen();
    });
  });

  try {
    const address = server.address();
    if (address === null || typeof address === "string") {
      throw new Error("PDF.js asset server did not expose a TCP port");
    }
    return await run(`http://127.0.0.1:${address.port}/`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolveClose, rejectClose) => {
      server.close((error) => {
        if (error) rejectClose(error);
        else resolveClose();
      });
    });
  }
}

async function extractWithPdfjs(buffer: Uint8Array): Promise<string | null> {
  const resolved = resolvePdfjs();
  if (resolved === null) return null;
  try {
    return await withPdfjsAssetServer(resolved.packageRoot, async (baseUrl) => {
      const pdfjs = (await import(resolved.moduleUrl)) as PdfjsModule;
      const loadingTask = pdfjs.getDocument({
        data: new Uint8Array(buffer),
        cMapUrl: `${baseUrl}cmaps/`,
        cMapPacked: true,
        standardFontDataUrl: `${baseUrl}standard_fonts/`,
        useSystemFonts: false,
        useWorkerFetch: true,
        verbosity: 0,
      });
      const document = await loadingTask.promise;
      try {
        const pages: string[] = [];
        for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
          const page = await document.getPage(pageNumber);
          const content = await page.getTextContent();
          const parts: string[] = [];
          for (const item of content.items) {
            if (
              typeof item !== "object" ||
              item === null ||
              !("str" in item) ||
              typeof item.str !== "string"
            ) {
              continue;
            }
            parts.push(item.str);
            parts.push("hasEOL" in item && item.hasEOL === true ? "\n" : " ");
          }
          pages.push(parts.join("").trimEnd());
        }
        return pages.join("\n\f\n");
      } finally {
        await document.cleanup();
        await loadingTask.destroy();
      }
    });
  } catch {
    return null;
  }
}

/** Minimal fallback for text PDFs: inflate FlateDecode streams, read Tj/TJ. */
function extractWithFflate(buffer: Uint8Array): string {
  const text = Buffer.from(buffer).toString("latin1");
  const parts: string[] = [];
  const streamPattern = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let match: RegExpExecArray | null;
  while ((match = streamPattern.exec(text)) !== null) {
    const raw = Buffer.from(match[1] ?? "", "latin1");
    let decoded: Buffer;
    try {
      decoded = Buffer.from(inflateSync(raw));
    } catch {
      continue;
    }
    const content = decoded.toString("latin1");
    const literal = /\(((?:\\.|[^()\\])*)\)\s*Tj/g;
    let literalMatch: RegExpExecArray | null;
    while ((literalMatch = literal.exec(content)) !== null) {
      parts.push(unescapePdfLiteral(literalMatch[1] ?? ""));
    }
    const array = /\[((?:\.|[^\]])*)\]\s*TJ/g;
    let arrayMatch: RegExpExecArray | null;
    while ((arrayMatch = array.exec(content)) !== null) {
      const inner = arrayMatch[1] ?? "";
      const stringPattern = /\(((?:\\.|[^()\\])*)\)/g;
      let stringMatch: RegExpExecArray | null;
      while ((stringMatch = stringPattern.exec(inner)) !== null) {
        parts.push(unescapePdfLiteral(stringMatch[1] ?? ""));
      }
    }
  }
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

function unescapePdfLiteral(value: string): string {
  return value
    .replace(/\n/g, "\n")
    .replace(/\r/g, "\r")
    .replace(/\t/g, "\t")
    .replace(/\\([()\\])/g, "$1")
    .replace(/\\([0-7]{1,3})/g, (_all, octal: string) =>
      String.fromCharCode(Number.parseInt(octal, 8)),
    );
}

export async function extractPdfText(buffer: Uint8Array): Promise<string> {
  const external = runPdftotext(buffer);
  if (external !== null && external.trim().length > 0 && !isLowQualityPdfText(external)) {
    return cleanExtractedText(external).trim();
  }

  const pdfjs = await extractWithPdfjs(buffer);
  if (pdfjs !== null && pdfjs.trim().length > 0 && !isLowQualityPdfText(pdfjs)) {
    return cleanExtractedText(pdfjs).trim();
  }
  if (external !== null && external.trim().length > 0) {
    return cleanExtractedText(external).trim();
  }
  return cleanExtractedText(extractWithFflate(buffer)).trim();
}

export async function convertPdf(
  buffer: Uint8Array,
  options: PdfOptions,
  extractText: (bytes: Uint8Array) => string | Promise<string> = extractPdfText,
): Promise<ConvertedDocument> {
  const extracted = cleanExtractedText(await extractText(buffer)).trim();
  // 提取器的编码缺损不能进入 FTS；正常正文仅清理转换残留。
  const redaction = redactPii(extracted, options.sourceId);
  const text = redaction.text;
  return {
    html: "",
    title: options.fallbackTitle,
    wordCount: countWords(text),
    layoutPreset: "pdf_spread" satisfies LayoutPreset,
    piiFindings: redaction.report.findings,
    text,
    report: redaction.report,
  };
}
