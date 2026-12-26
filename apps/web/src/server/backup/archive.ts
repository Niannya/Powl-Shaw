import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import * as zlib from "node:zlib";
import { ageDecrypt, ageEncrypt } from "./crypto";

const BLOCK = 512;
const ZSTD_LEVEL = 19;

interface ZstdModule {
  zstdCompressSync(data: Uint8Array, options?: { params?: Record<number, number> }): Buffer;
  zstdDecompressSync(data: Uint8Array): Buffer;
}

function zstd(): ZstdModule {
  const mod = zlib as unknown as Partial<ZstdModule>;
  if (typeof mod.zstdCompressSync !== "function" || typeof mod.zstdDecompressSync !== "function") {
    throw new Error("this Node.js runtime lacks zlib zstd support (Node 24+ required)");
  }
  return mod as ZstdModule;
}

function octal(value: number, length: number): string {
  const text = value.toString(8);
  if (text.length > length - 1) throw new Error("tar field overflow");
  return text.padStart(length - 1, "0") + "\0";
}

function splitTarPath(path: string): { name: string; prefix: string } {
  if (Buffer.byteLength(path) <= 100) return { name: path, prefix: "" };
  for (let index = path.length - 1; index > 0; index--) {
    if (path[index] !== "/") continue;
    const prefix = path.slice(0, index);
    const name = path.slice(index + 1);
    if (Buffer.byteLength(name) <= 100 && Buffer.byteLength(prefix) <= 155) return { name, prefix };
  }
  throw new Error("tar path too long: " + path);
}

function tarHeader(input: {
  path: string;
  size: number;
  mode: number;
  mtimeSeconds: number;
}): Buffer {
  const header = Buffer.alloc(BLOCK, 0);
  const { name, prefix } = splitTarPath(input.path);
  header.write(name, 0, 100, "utf8");
  header.write(octal(input.mode, 8), 100, 8, "ascii");
  header.write(octal(0, 8), 108, 8, "ascii");
  header.write(octal(0, 8), 116, 8, "ascii");
  header.write(octal(input.size, 12), 124, 12, "ascii");
  header.write(octal(input.mtimeSeconds, 12), 136, 12, "ascii");
  header.write("        ", 148, 8, "ascii");
  header.write("0", 156, 1, "ascii");
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  header.write(prefix, 345, 155, "utf8");
  let checksum = 0;
  for (const byte of header) checksum += byte;
  header.write(octal(checksum, 7) + " ", 148, 8, "ascii");
  return header;
}

async function walkFiles(root: string, directory = root): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const absolute = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await walkFiles(root, absolute)));
    else if (entry.isFile()) files.push(relative(root, absolute));
  }
  return files;
}

export async function packTar(root: string, selectedFiles?: readonly string[]): Promise<Buffer> {
  const base = resolve(root);
  const files = selectedFiles ?? (await walkFiles(base));
  const blocks: Buffer[] = [];
  for (const file of files) {
    const absolute = join(base, file);
    const info = await stat(absolute);
    const body = await readFile(absolute);
    const portable = file.split(sep).join("/");
    blocks.push(
      tarHeader({
        path: portable,
        size: body.length,
        mode: 0o644,
        mtimeSeconds: Math.floor(info.mtimeMs / 1000),
      }),
      body,
    );
    const remainder = body.length % BLOCK;
    if (remainder !== 0) blocks.push(Buffer.alloc(BLOCK - remainder, 0));
  }
  blocks.push(Buffer.alloc(BLOCK * 2, 0));
  return Buffer.concat(blocks);
}

function readOctal(header: Buffer, offset: number, length: number): number {
  const text = header
    .subarray(offset, offset + length)
    .toString("ascii")
    .replace(/\0.*$/, "")
    .trim();
  if (text.length === 0) return 0;
  if (!/^[0-7]+$/.test(text)) throw new Error("invalid tar octal field");
  return Number.parseInt(text, 8);
}

export async function unpackTar(tar: Buffer, target: string): Promise<void> {
  const base = resolve(target);
  await mkdir(base, { recursive: true });
  for (let offset = 0; offset + BLOCK <= tar.length;) {
    const header = tar.subarray(offset, offset + BLOCK);
    if (header.every((byte) => byte === 0)) break;
    const name = header.subarray(0, 100).toString("utf8").replace(/\0.*$/, "");
    const prefix = header.subarray(345, 500).toString("utf8").replace(/\0.*$/, "");
    const path = prefix ? prefix + "/" + name : name;
    const size = readOctal(header, 124, 12);
    const type = header.subarray(156, 157).toString("ascii");
    const dataStart = offset + BLOCK;
    const dataEnd = dataStart + size;
    if (dataEnd > tar.length) throw new Error("truncated tar entry: " + path);
    const destination = resolve(base, path);
    if (destination !== base && !destination.startsWith(base + sep)) {
      throw new Error("tar entry escapes the target directory: " + path);
    }
    if (type === "0" || type === "\0") {
      await mkdir(dirname(destination), { recursive: true });
      await writeFile(destination, tar.subarray(dataStart, dataEnd));
    }
    offset = dataStart + Math.ceil(size / BLOCK) * BLOCK;
  }
}

export interface EncryptedArtifact {
  sha256: string;
  bytes: number;
}

export async function writeEncryptedArtifact(input: {
  bundleDir: string;
  artifactPath: string;
  recipient: string;
  manifestAndDatabaseOnly?: boolean;
  compress?: (bytes: Uint8Array) => Buffer;
  encrypt?: typeof ageEncrypt;
}): Promise<EncryptedArtifact> {
  const tar = await packTar(
    input.bundleDir,
    input.manifestAndDatabaseOnly ? ["database.json", "manifest.json"] : undefined,
  );
  const compressed = input.compress
    ? input.compress(tar)
    : zstd().zstdCompressSync(tar, { params: { 100: ZSTD_LEVEL } });
  const encrypted = (input.encrypt ?? ageEncrypt)(compressed, input.recipient);
  await mkdir(dirname(input.artifactPath), { recursive: true });
  const temporary = input.artifactPath + ".tmp";
  await writeFile(temporary, encrypted);
  await rename(temporary, input.artifactPath);
  return {
    sha256: createHash("sha256").update(encrypted).digest("hex"),
    bytes: encrypted.length,
  };
}

export async function readEncryptedArtifact(input: {
  artifactPath: string;
  identity: string;
  targetDir: string;
}): Promise<{ bytes: number; sha256: string }> {
  const encrypted = await readFile(input.artifactPath);
  const compressed = ageDecrypt(encrypted, input.identity);
  const tar = zstd().zstdDecompressSync(compressed);
  await unpackTar(tar, input.targetDir);
  return {
    bytes: encrypted.length,
    sha256: createHash("sha256").update(encrypted).digest("hex"),
  };
}
