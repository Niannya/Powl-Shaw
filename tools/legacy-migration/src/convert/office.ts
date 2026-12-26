/**
 * `.doc` / `.rtf` → LibreOffice Portable headless → `.docx` → DOCX 转换器。
 * LibreOffice 缺失或超时时只跳过该文件（`unsupported_type`），绝不终止整轮。
 */
import { spawn } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ConversionError } from "../errors.js";
import { sha256Hex } from "../ids.js";
import type { ConvertedDocument } from "./docx.js";
import { convertDocx } from "./docx.js";

const DEFAULT_SOFFICE =
  "C:/Users/DZxya/AppData/Local/Programs/LibreOfficePortable/App/libreoffice/program/soffice.exe";
const CONVERT_TIMEOUT_MS = 180_000;
const WORK_DIR = join(process.cwd(), ".local-data", "migration-tmp");

const cache = new Map<string, Promise<ConvertedDocument>>();

export function resetOfficeConversionCache(): void {
  cache.clear();
}

export function sofficePath(): string {
  return process.env.LIBREOFFICE_SOFFICE ?? DEFAULT_SOFFICE;
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

interface ProcessResult {
  readonly code: number | null;
  readonly stderr: string;
  readonly timedOut: boolean;
}

function runProcess(
  command: string,
  args: readonly string[],
  timeoutMs: number,
): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...args], { windowsHide: true });
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
      if (stderr.length > 8000) stderr = stderr.slice(-8000);
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stderr, timedOut });
    });
  });
}

async function convertToDocx(buffer: Uint8Array, extension: string): Promise<Uint8Array> {
  const soffice = sofficePath();
  if (!(await fileExists(soffice))) {
    throw new ConversionError("unsupported_type", "LibreOffice 不可用，无法转换 .doc/.rtf");
  }

  await mkdir(WORK_DIR, { recursive: true });
  const workDir = await mkdtemp(join(WORK_DIR, "office-"));
  const outputDir = join(workDir, "out");
  const profileDir = join(workDir, "profile");
  await mkdir(outputDir, { recursive: true });
  await mkdir(profileDir, { recursive: true });
  const inputPath = join(workDir, `source.${extension}`);
  await writeFile(inputPath, buffer);

  try {
    const result = await runProcess(
      soffice,
      [
        "--headless",
        "--norestore",
        "--nolockcheck",
        `-env:UserInstallation=${pathToFileURL(profileDir).href}`,
        "--convert-to",
        "docx:Office Open XML Text",
        "--outdir",
        outputDir,
        inputPath,
      ],
      CONVERT_TIMEOUT_MS,
    );
    const converted = join(outputDir, "source.docx");
    if (result.timedOut || result.code !== 0 || !(await fileExists(converted))) {
      throw new ConversionError(
        "unsupported_type",
        `LibreOffice 转换失败: code=${String(result.code)} ${result.stderr.trim().slice(0, 300)}`,
      );
    }
    return await readFile(converted);
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export interface OfficeOptions {
  readonly sourceId: string;
  readonly fileName: string;
  readonly fallbackTitle: string;
}

/** 转换 `.doc`/`.rtf`；`.docx` 伪装或 ZIP 直接走 DOCX 路径。 */
export async function convertOffice(
  buffer: Uint8Array,
  options: OfficeOptions,
): Promise<ConvertedDocument> {
  const extension = options.fileName.split(".").at(-1)?.toLowerCase() ?? "doc";
  const isZip = buffer[0] === 0x50 && buffer[1] === 0x4b;
  if (isZip) {
    return convertDocx(buffer, {
      sourceId: options.sourceId,
      fallbackTitle: options.fallbackTitle,
    });
  }

  const key = `${sha256Hex(buffer)}:${extension}:${options.fallbackTitle}`;
  const cached = cache.get(key);
  if (cached) return cached;

  const pending = (async (): Promise<ConvertedDocument> => {
    if (extension !== "doc" && extension !== "rtf") {
      throw new ConversionError("unsupported_type", `不支持的 Office 类型: ${options.fileName}`);
    }
    const docx = await convertToDocx(buffer, extension);
    return convertDocx(docx, {
      sourceId: options.sourceId,
      fallbackTitle: options.fallbackTitle,
    });
  })();

  cache.set(key, pending);
  try {
    return await pending;
  } catch (error) {
    cache.delete(key);
    throw error;
  }
}

/** 供测试/诊断：当前临时工作目录。 */
export function officeWorkDir(): string {
  return WORK_DIR || tmpdir();
}
