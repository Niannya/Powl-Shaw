/**
 * RAR / ZIP 内存解包（node-unrar-js + fflate）。
 *
 * 源目录中存在加密 RAR（`.rar.hxd`）与嵌套 zip：加密包整包跳过，
 * 嵌套 zip 在内存中展开；同名同内容文件由 bundle 阶段按内容哈希去重。
 */
import { unzipSync } from "fflate";
import { createExtractorFromData, type Extractor } from "node-unrar-js";
import { ConversionError } from "../errors.js";

export interface ArchiveMember {
  /** 归档内相对路径（POSIX，已解码）。 */
  readonly path: string;
  readonly data: Uint8Array;
}

export interface ArchiveSkip {
  readonly path: string;
  readonly reason: "encrypted_archive" | "unsupported_type" | "too_large";
}

export interface ArchiveExtraction {
  readonly members: readonly ArchiveMember[];
  readonly skipped: readonly ArchiveSkip[];
}

const MAX_MEMBER_BYTES = 64 * 1024 * 1024;
const MAX_TOTAL_BYTES = 512 * 1024 * 1024;
const MAX_NESTING = 2;

function latin1Bytes(value: string): Uint8Array | null {
  const bytes = new Uint8Array(value.length);
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code > 0xff) return null;
    bytes[index] = code;
  }
  return bytes;
}

/**
 * 老式 Windows 中文压缩包文件名常被按 Latin-1/CP437 读取成乱码。
 * 先尝试 UTF-8，再尝试 GB18030；已是中文或纯 ASCII 时原样返回。
 */
export function decodeLegacyArchiveName(raw: string): string {
  if (/[\u4e00-\u9fff]/u.test(raw)) return raw;
  if (!/[\u0080-\u00ff]/u.test(raw)) return raw;
  const bytes = latin1Bytes(raw);
  if (bytes === null) return raw;
  try {
    const utf8 = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (/[\u4e00-\u9fff]/u.test(utf8)) return utf8;
  } catch {
    // 继续尝试 GB18030。
  }
  try {
    const gb = new TextDecoder("gb18030").decode(bytes);
    if (gb.length > 0 && gb !== raw) return gb;
  } catch {
    // 保留原字符串。
  }
  return raw;
}

export function normalizeArchivePath(raw: string): string {
  const decoded = decodeLegacyArchiveName(raw).replace(/\\/gu, "/");
  const segments: string[] = [];
  for (const segment of decoded.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  return segments.join("/");
}

export function archiveExtension(path: string): string {
  const base = path.split("/").at(-1) ?? path;
  const dot = base.lastIndexOf(".");
  return dot <= 0 ? "" : base.slice(dot + 1).toLowerCase();
}

function toArrayBuffer(buffer: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(buffer.byteLength);
  copy.set(buffer);
  return copy.buffer;
}

export async function extractRar(
  buffer: Uint8Array,
  options: { readonly sourceId: string } = { sourceId: "archive.rar" },
): Promise<ArchiveExtraction> {
  let extractor: Extractor<Uint8Array>;
  try {
    extractor = await createExtractorFromData({ data: toArrayBuffer(buffer) });
  } catch (error) {
    throw new ConversionError(
      "unsupported_type",
      `RAR 打开失败 ${options.sourceId}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  let fileHeaders: ReturnType<typeof extractor.getFileList>["fileHeaders"];
  try {
    fileHeaders = extractor.getFileList().fileHeaders;
  } catch (error) {
    throw new ConversionError(
      "unsupported_type",
      `RAR 文件列表失败 ${options.sourceId}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const headers = [...fileHeaders];
  if (headers.some((header) => header.flags.encrypted)) {
    throw new ConversionError("encrypted_archive", `RAR 加密 ${options.sourceId}`);
  }
  if (headers.length === 0) {
    throw new ConversionError("empty_document", `RAR 为空 ${options.sourceId}`);
  }

  const members: ArchiveMember[] = [];
  const skipped: ArchiveSkip[] = [];
  const extracted = extractor.extract({
    files: (header) => !header.flags.directory && !header.flags.encrypted,
  });
  let totalBytes = 0;
  for (const file of extracted.files) {
    const path = normalizeArchivePath(file.fileHeader.name);
    if (file.fileHeader.flags.directory) continue;
    if (file.fileHeader.flags.encrypted || file.extraction === undefined) {
      skipped.push({ path, reason: "encrypted_archive" });
      continue;
    }
    const data = file.extraction;
    if (data.byteLength > MAX_MEMBER_BYTES) {
      skipped.push({ path, reason: "too_large" });
      continue;
    }
    totalBytes += data.byteLength;
    if (totalBytes > MAX_TOTAL_BYTES) {
      skipped.push({ path, reason: "too_large" });
      break;
    }
    members.push({ path, data });
  }

  return { members, skipped };
}

function expandZip(
  data: Uint8Array,
  parentPath: string,
  depth: number,
  members: ArchiveMember[],
  skipped: ArchiveSkip[],
): void {
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(data);
  } catch {
    skipped.push({ path: parentPath, reason: "unsupported_type" });
    return;
  }
  for (const [name, content] of Object.entries(entries)) {
    const path = normalizeArchivePath(`${parentPath}/${name}`);
    if (path.endsWith("/")) continue;
    if (archiveExtension(path) === "zip" && depth < MAX_NESTING) {
      expandZip(content, path, depth + 1, members, skipped);
      continue;
    }
    if (content.byteLength > MAX_MEMBER_BYTES) {
      skipped.push({ path, reason: "too_large" });
      continue;
    }
    members.push({ path, data: content });
  }
}

/** 解包任意 `.rar`/`.zip`；嵌套 zip 展开，加密/损坏项记入 skipped。 */
export async function extractArchive(
  buffer: Uint8Array,
  sourceId: string,
): Promise<ArchiveExtraction> {
  const extension = archiveExtension(sourceId);
  if (extension === "rar") {
    const rar = await extractRar(buffer, { sourceId });
    const members: ArchiveMember[] = [];
    const skipped: ArchiveSkip[] = [...rar.skipped];
    for (const member of rar.members) {
      if (archiveExtension(member.path) === "zip") {
        expandZip(member.data, member.path, 1, members, skipped);
      } else {
        members.push(member);
      }
    }
    return { members, skipped };
  }
  if (extension === "zip") {
    const members: ArchiveMember[] = [];
    const skipped: ArchiveSkip[] = [];
    expandZip(buffer, sourceId, 0, members, skipped);
    return { members, skipped };
  }
  throw new ConversionError("unsupported_type", `不支持的归档类型: ${sourceId}`);
}

/** 归档内文件是否值得继续转换（文本/图片/PDF 类）。 */
export function isConvertibleArchiveMember(path: string): boolean {
  const extension = archiveExtension(path);
  return ["docx", "doc", "rtf", "txt", "xlsx", "pdf", "png", "jpg", "jpeg"].includes(extension);
}
