import { EPUB, type Item } from "../../vendor/foliate-js/epub.js";
import { extractFootnotes } from "./footnote-extractor";
import { checkXml, parseChapter, sanitizeChapter } from "./html-sanitizer";
import { openZip, safePath, type ByteSource } from "./streaming-zip";

export type Chapter = {
  doc: Document;
  notes: ReturnType<typeof extractFootnotes>;
  dispose: () => void;
  fixed: boolean;
};

function relativeImage(base: string, ref: string) {
  if (!ref || /^(?:\/|\s)|[:\\?#]/.test(ref)) return;
  try {
    const url = new URL(ref, "https://book.invalid/" + base);
    if (url.origin === "https://book.invalid")
      return safePath(decodeURIComponent(url.pathname.slice(1)));
  } catch {
    return;
  }
}

export async function openEpub(source: ByteSource) {
  const zip = await openZip(source);
  const urls = new Map<string, () => void>();
  const active = new Set<() => void>();
  const images = new Map<string, string>();
  let closed = false;
  async function chapter(item: Item): Promise<Chapter> {
    if (closed || !["application/xhtml+xml", "text/html"].includes(item.mediaType))
      throw new Error("Unsupported spine item");
    const raw = parseChapter(await zip.text(item.href));
    const notes = extractFootnotes(raw);
    const blobs = new Map<string, string>();
    const dispose = () => {
      for (const url of blobs.values()) URL.revokeObjectURL(url);
      blobs.clear();
      active.delete(dispose);
    };
    let total = 0;
    try {
      for (const img of raw.querySelectorAll("img[src]")) {
        const ref = img.getAttribute("src")!;
        const path = relativeImage(item.href, ref);
        if (!path || !images.has(path) || blobs.has(ref)) continue;
        total += zip.getSize(path);
        if (total > 32 * 1024 * 1024 || blobs.size >= 256) throw new Error("Image budget");
        const data = await zip.bytes(path);
        blobs.set(ref, URL.createObjectURL(new Blob([data], { type: images.get(path)! })));
      }
      if (closed) throw new Error("Closed");
      const doc = sanitizeChapter(raw, (ref) => blobs.get(ref));
      active.add(dispose);
      return { doc, notes, dispose, fixed: book.rendition.layout === "pre-paginated" };
    } catch (error) {
      dispose();
      throw error;
    }
  }
  function destroy() {
    closed = true;
    for (const release of urls.values()) release();
    for (const release of active) release();
    urls.clear();
    void zip.close();
  }
  const book: EPUB = new EPUB({
    getSize: zip.getSize,
    async loadText(path) {
      return zip.getSize(path) ? checkXml(await zip.text(safePath(path))) : null;
    },
    async createDocument(item) {
      return (await chapter(item)).doc;
    },
    async loadItem(item) {
      const page = await chapter(item);
      const url = URL.createObjectURL(
        new Blob(["<!doctype html>", page.doc.documentElement.outerHTML], { type: "text/html" }),
      );
      urls.get(item.href)?.();
      urls.set(item.href, () => {
        URL.revokeObjectURL(url);
        page.dispose();
      });
      return url;
    },
    unloadItem(item) {
      urls.get(item.href)?.();
      urls.delete(item.href);
    },
    destroy,
  });
  try {
    await book.init();
    const manifest = new Map<string, Item>();
    for (const item of book.resources.manifest) {
      safePath(item.href);
      if (manifest.has(item.href)) throw new Error("Duplicate manifest item");
      manifest.set(item.href, item);
      if (/^image\/(png|jpeg|gif|webp|avif)$/.test(item.mediaType))
        images.set(item.href, item.mediaType);
    }
    if (!book.sections.length) throw new Error("Empty spine");
    return Object.assign(book, {
      async chapter(index: number) {
        const section = book.sections[index];
        const item = section && manifest.get(section.id);
        if (!item) throw new Error("Invalid chapter");
        return chapter(item);
      },
    });
  } catch (error) {
    destroy();
    throw error;
  }
}
