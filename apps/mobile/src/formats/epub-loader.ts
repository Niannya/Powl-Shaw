import { EPUB, type Item } from "../../vendor/foliate-js/epub.js";
import { extractFootnotes } from "./footnote-extractor";
import { checkXml, parseChapter, sanitizeChapter } from "./html-sanitizer";
import { openZip, safePath, type ByteSource } from "./streaming-zip";

export type EpubAsset = { path: string; mimeType: string; bytes: Uint8Array };
export type Chapter = {
  sanitizedHtml: string;
  assets: EpubAsset[];
  isFixedLayout: boolean;
  doc: Document;
  notes: ReturnType<typeof extractFootnotes>;
  dispose: () => void;
  fixed: boolean;
};

function relativeAsset(base: string, ref: string) {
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
  const resources = new Map<string, string>();
  let closed = false;
  async function chapter(item: Item): Promise<Chapter> {
    const raster = resources.get(item.href)?.startsWith("image/");
    if (closed || (!raster && !["application/xhtml+xml", "text/html"].includes(item.mediaType)))
      throw new Error("Unsupported spine item");
    const raw = parseChapter(raster ? '<body><img src="page"/></body>' : await zip.text(item.href));
    // Common fixed-layout pages wrap raster illustrations in SVG. Only lift the image
    // reference into XHTML, never the SVG itself or any of its active content.
    for (const svg of raw.querySelectorAll("svg")) {
      if (!svg.isConnected) continue;
      const replacements = raw.createDocumentFragment();
      for (const image of svg.querySelectorAll("image")) {
        const ref = image.getAttribute("href") ?? image.getAttribute("xlink:href");
        if (!ref) continue;
        const img = raw.createElementNS("http://www.w3.org/1999/xhtml", "img");
        img.setAttribute("src", ref);
        replacements.append(img);
      }
      svg.replaceWith(replacements);
    }
    const notes = extractFootnotes(raw);
    const assets = new Map<string, EpubAsset>();
    const paths = new Map<string, string>();
    const blobs = new Map<string, string>();
    const dispose = () => {
      for (const url of blobs.values()) URL.revokeObjectURL(url);
      blobs.clear();
      active.delete(dispose);
    };
    let total = 0;
    try {
      for (const element of raw.querySelectorAll('img[src],link[rel~="stylesheet"][href]')) {
        const image = element.localName === "img";
        const ref = element.getAttribute(image ? "src" : "href")!;
        const path = raster ? item.href : relativeAsset(item.href, ref);
        if (!path) continue;
        const mimeType = resources.get(path);
        if (!mimeType || (image ? !mimeType.startsWith("image/") : mimeType !== "text/css"))
          continue;
        paths.set(ref, path);
        if (assets.has(path)) continue;
        total += zip.getSize(path);
        if (total > 32 * 1024 * 1024 || assets.size >= 256) throw new Error("Image budget");
        const bytes = await zip.bytes(path);
        assets.set(path, { path, mimeType, bytes });
        // CSS is archival data only. Never inject an imported stylesheet into the reader.
        if (image) blobs.set(path, URL.createObjectURL(new Blob([bytes], { type: mimeType })));
      }
      if (closed) throw new Error("Closed");
      const doc = sanitizeChapter(raw, (ref) => blobs.get(paths.get(ref) ?? ""));
      const persisted = doc.body.cloneNode(true) as HTMLElement;
      const byUrl = new Map(Array.from(blobs, ([path, url]) => [url, path]));
      for (const img of persisted.querySelectorAll("img")) {
        img.setAttribute("data-ps-asset", byUrl.get(img.getAttribute("src")!)!);
        img.removeAttribute("src");
      }
      for (const link of persisted.querySelectorAll("a[href]")) {
        link.setAttribute("href", "#ps-" + link.getAttribute("href")!.slice(1));
      }
      const fixed = book.rendition.layout === "pre-paginated";
      active.add(dispose);
      return {
        doc,
        notes,
        dispose,
        fixed,
        isFixedLayout: fixed,
        sanitizedHtml: persisted.innerHTML,
        assets: [...assets.values()],
      };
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
      if (/^image\/(png|jpeg|gif|webp|avif)$/.test(item.mediaType) || item.mediaType === "text/css")
        resources.set(item.href, item.mediaType);
    }
    if (!book.sections.length) throw new Error("Empty spine");
    return Object.assign(book, {
      isFixedLayout: book.rendition.layout === "pre-paginated",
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
