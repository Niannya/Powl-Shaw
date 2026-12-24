import {
  hasNativeSqlite,
  PowlShawReaderHost,
  PowlShawSqlite,
  type Partition,
  type ReaderAsset,
} from "../native";
import { readExact, type ByteSource } from "../formats/streaming-zip";

export const personalPartition = { partition: "personal" } as const;
const memory = new Map<string, Blob>();
const database = "powlshaw_mobile_assets_v2";

export function encodeBytes(bytes: Uint8Array) {
  let raw = "";
  for (let i = 0; i < bytes.length; i += 32768)
    raw += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(raw);
}
export function decodeBytes(data: string) {
  return Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
}
function keyOf(asset: ReaderAsset) {
  const { bookId, path } = asset;
  if (!/^[\w-]{1,128}$/.test(bookId) || !/^[\w-][\w.-]*$/.test(path) || path.includes(".."))
    throw Error("Invalid book asset");
  return JSON.stringify([
    asset.partition,
    asset.partition === "account" ? asset.scope : null,
    bookId,
    path,
  ]);
}
async function browserAsset(key: string, blob?: Blob): Promise<Blob | undefined> {
  if (typeof indexedDB === "undefined") {
    if (typeof window !== "undefined") throw Error("IndexedDB unavailable");
    if (blob) memory.set(key, blob);
    return memory.get(key);
  }
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(database, 1);
    open.onupgradeneeded = () => open.result.createObjectStore("assets");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      try {
        const tx = db.transaction("assets", blob ? "readwrite" : "readonly");
        const store = tx.objectStore("assets");
        const request = blob ? store.put(blob, key) : store.get(key);
        tx.oncomplete = () => resolve(blob ?? request.result);
        tx.onabort = () => reject(tx.error);
      } catch (error) {
        reject(error);
      } finally {
        db.close();
      }
    };
  });
}

// ReaderHost serves only allowlisted image types. Keep raw imports out of its HTTP surface.
function partitionFile(asset: ReaderAsset) {
  return {
    ...(asset.partition === "personal"
      ? personalPartition
      : { partition: "account" as const, scope: asset.scope }),
    path:
      "books/" + asset.bookId + "/" + asset.path + (asset.path.startsWith("comic-p") ? ".bin" : ""),
  };
}
function readerImage(asset: ReaderAsset, size?: number) {
  // ReaderHost caps a single image at 10 MiB. Larger comic pages are read
  // directly by the shell, like raw source chunks.
  if (asset.path.startsWith("comic-p") && size !== undefined && size > 10 * 1024 * 1024)
    return false;
  return /\.(png|jpe?g|webp|gif|svg)$/.test(asset.path);
}
export async function storeAsset(asset: ReaderAsset, data: Uint8Array | string) {
  const key = keyOf(asset);
  if (hasNativeSqlite()) {
    const base64 = typeof data === "string" ? data : encodeBytes(data);
    if (readerImage(asset, typeof data === "string" ? undefined : data.byteLength)) {
      await PowlShawReaderHost.stageAsset({ ...asset, base64 });
    } else await PowlShawSqlite.writePartitionFile({ ...partitionFile(asset), text: base64 });
    return;
  }
  const bytes = typeof data === "string" ? decodeBytes(data) : data.slice();
  await browserAsset(key, new Blob([bytes], { type: asset.mimeType }));
}
export async function loadAsset(
  asset: ReaderAsset,
  size?: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const key = keyOf(asset);
  if (hasNativeSqlite()) {
    if (readerImage(asset, size)) {
      const { dataUrl } = await PowlShawReaderHost.readAssetDataUrl(asset);
      return decodeBytes(dataUrl.slice(dataUrl.indexOf(",") + 1));
    }
    return decodeBytes((await PowlShawSqlite.readPartitionFile(partitionFile(asset))).text);
  }
  const blob = await browserAsset(key);
  if (!blob) throw Error("Missing asset " + asset.path);
  return new Uint8Array(await blob.arrayBuffer());
}

const chunkSize = 4 * 1024 * 1024;
const stageReadStep = 256 * 1024;
export const rawPath = "source-raw.bin";
function sourcePart(partition: Partition, bookId: string, index: number): ReaderAsset {
  return {
    ...partition,
    bookId,
    path: index === 0 ? rawPath : rawPath + "." + index,
    mimeType: "application/octet-stream",
  };
}
export async function storeBookSource(
  source: ByteSource,
  bookId: string,
  partition: Partition = personalPartition,
  check?: () => void,
) {
  for (let i = 0; i < source.size; i += chunkSize) {
    check?.();
    const partLen = Math.min(chunkSize, source.size - i);
    // Assemble from <=256 KiB slices so native stagingByteSource (capped at 256 KiB/read) never rejects large imports.
    const bytes = new Uint8Array(partLen);
    for (let rel = 0; rel < partLen; rel += stageReadStep) {
      check?.();
      const sliceLen = Math.min(stageReadStep, partLen - rel);
      const slice = await readExact(source, i + rel, sliceLen);
      bytes.set(slice, rel);
    }
    check?.();
    await storeAsset(sourcePart(partition, bookId, i / chunkSize), bytes);
  }
}
export function storedBookSource(
  bookId: string,
  size: number,
  partition: Partition = personalPartition,
): ByteSource {
  let cached: { index: number; bytes: Uint8Array } | undefined;
  return {
    size,
    async read(offset, length) {
      if (offset < 0 || length < 0 || offset + length > size) throw Error("Invalid source range");
      const result = new Uint8Array(length);
      for (let n = 0; n < length;) {
        const pos = offset + n,
          index = Math.floor(pos / chunkSize);
        if (cached?.index !== index)
          cached = { index, bytes: await loadAsset(sourcePart(partition, bookId, index)) };
        const part = cached.bytes.subarray(pos % chunkSize, (pos % chunkSize) + length - n);
        if (!part.length) throw Error("Incomplete source");
        result.set(part, n);
        n += part.length;
      }
      return result;
    },
  };
}
