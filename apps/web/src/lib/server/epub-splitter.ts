import { Unzip, UnzipInflate } from "fflate";

/**
 * 07 §4 R2 — the original EPUB package must never become a reader-visible
 * media asset. The pipeline splits it into sanitized chapters plus illustrations
 * carrying a chapter index, so access can be gated per reading progress.
 */

export interface EpubImage {
  /** Resolved archive path (unique per image). */
  href: string;
  /** Original src exactly as written in the chapter HTML. */
  src: string;
  bytes: Uint8Array;
  mimeType: string;
}

export interface EpubChapter {
  index: number;
  title: string;
  html: string;
  images: EpubImage[];
}

const ALLOWED_TAGS = new Set([
  "a",
  "abbr",
  "b",
  "blockquote",
  "br",
  "caption",
  "cite",
  "code",
  "col",
  "colgroup",
  "dd",
  "del",
  "div",
  "dl",
  "dt",
  "em",
  "figcaption",
  "figure",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "hr",
  "i",
  "img",
  "ins",
  "li",
  "mark",
  "ol",
  "p",
  "pre",
  "q",
  "rp",
  "rt",
  "ruby",
  "s",
  "small",
  "span",
  "strong",
  "sub",
  "sup",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "tr",
  "u",
  "ul",
]);

const ALLOWED_ATTRS = new Set([
  "alt",
  "colspan",
  "dir",
  "height",
  "href",
  "lang",
  "rowspan",
  "scope",
  "src",
  "title",
  "width",
]);

const DROP_WITH_CONTENT =
  /<(script|style|iframe|object|embed|form|template|svg|math|head)\b[^>]*>[\s\S]*?<\/\1\s*>/giu;
const DROP_VOID =
  /<(script|style|iframe|object|embed|form|template|svg|math|base|link|meta)\b[^>]*\/?>/giu;

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  apos: "'",
  colon: ":",
  gt: ">",
  lpar: "(",
  lt: "<",
  newline: "\n",
  nbsp: "\u00a0",
  quot: '"',
  rpar: ")",
  sol: "/",
  tab: "\t",
};

function codePointOrEmpty(value: number): string {
  if (!Number.isInteger(value) || value <= 0 || value > 0x10ffff) return "";
  if (value >= 0xd800 && value <= 0xdfff) return "";
  return String.fromCodePoint(value);
}

/**
 * Decodes every entity the HTML tokenizer would decode in one pass. Named
 * entities are matched by the same regex as numeric ones, so `&amp;#106;`
 * stays literal instead of being decoded twice.
 */
export function decodeHtmlEntities(value: string): string {
  return value.replace(
    /&(?:#x([0-9a-f]{1,6})|#([0-9]{1,7})|([a-zA-Z][a-zA-Z0-9]{1,31}));/gu,
    (match, hex: string | undefined, decimal: string | undefined, name: string | undefined) => {
      if (hex) return codePointOrEmpty(Number.parseInt(hex, 16));
      if (decimal) return codePointOrEmpty(Number.parseInt(decimal, 10));
      const decoded = NAMED_ENTITIES[(name ?? "").toLowerCase()];
      return decoded ?? match;
    },
  );
}

function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

const URL_SCHEME = /^([a-z][a-z0-9+.-]*):/iu;

/**
 * URL policy for sanitized EPUB content. Links may leave the site over
 * http(s)/mailto; images only ever resolve into the archive. Everything with an
 * obfuscated scheme (numeric entities, `&colon;`, tabs) is decoded first and
 * then checked after stripping C0 controls and whitespace.
 */
function isSafeUrl(value: string, kind: "link" | "image"): boolean {
  const compact = value.replace(/[\u0000-\u0020\u007f]+/gu, "");
  if (compact.length === 0) return false;
  if (compact.startsWith("//")) return false;
  const scheme = URL_SCHEME.exec(compact)?.[1]?.toLowerCase();
  if (!scheme) return kind === "image";
  if (kind === "image") return false;
  return scheme === "http" || scheme === "https" || scheme === "mailto";
}

/**
 * Calibre and common EPUB producers wrap raster cover images in an `<svg><image xlink:href="..."/></svg>`.
 * Unwrap pure local raster image references into `<img>` before `<svg>` is stripped so cover pages
 * retain their illustration without ever permitting inline SVG markup or `.svg` assets.
 */
function unwrapSvgRasterImages(html: string): string {
  return html.replace(/<svg\b[^>]*>([\s\S]*?)<\/svg\s*>/giu, (_match, inner: string) => {
    if (/<script\b/iu.test(inner)) return "";
    const images: string[] = [];
    for (const imageTag of inner.matchAll(/<image\b[^>]*>/giu)) {
      const href = attrValue(imageTag[0], "xlink:href") ?? attrValue(imageTag[0], "href");
      if (!href || !isSafeUrl(href, "image")) continue;
      if (/\.svgz?(?:[?#].*)?$/iu.test(href.trim())) continue;
      images.push(`<img src="${escapeAttribute(href)}" alt="封面" />`);
    }
    return images.join("");
  });
}

/** Removes scripts, styles, embedded frames and inline CSS/event handlers. */
export function sanitizeEpubHtml(input: string): string {
  let html = input.replace(/<!--[\s\S]*?-->/gu, "");
  html = unwrapSvgRasterImages(html);
  html = html.replace(DROP_WITH_CONTENT, "").replace(DROP_VOID, "");
  return html.replace(
    /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:"[^"]*"|'[^']*'|[^<>"'])*?)(\/?)>/gu,
    (_match, closing: string, rawName: string, rawAttrs: string, selfClosing: string) => {
      const name = rawName.toLowerCase();
      if (!ALLOWED_TAGS.has(name)) return "";
      if (closing === "/") return /^(br|hr|img|col)$/u.test(name) ? "" : `</${name}>`;
      const attributes: string[] = [];
      let hasImageSource = false;
      for (const attr of rawAttrs.matchAll(
        /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu,
      )) {
        const attrName = (attr[1] ?? "").toLowerCase();
        const rawValue = decodeHtmlEntities(attr[2] ?? attr[3] ?? "");
        if (!ALLOWED_ATTRS.has(attrName)) continue;
        if (attrName === "src" || attrName === "href") {
          if (!isSafeUrl(rawValue, name === "img" && attrName === "src" ? "image" : "link")) {
            continue;
          }
        }
        if (attrName === "src" && name === "img") hasImageSource = true;
        attributes.push(`${attrName}="${escapeAttribute(rawValue)}"`);
      }
      // An image without a local source adds a broken request; drop the tag.
      if (name === "img" && !hasImageSource) return "";
      const body = attributes.length > 0 ? " " + attributes.join(" ") : "";
      return `<${name}${body}${selfClosing ? " /" : ""}>`;
    },
  );
}

function attrValue(tag: string, name: string): string | null {
  for (const [, attr, doubleQuoted, singleQuoted] of tag.matchAll(
    /\s([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu,
  )) {
    if (attr?.toLowerCase() === name) return decodeHtmlEntities(doubleQuoted ?? singleQuoted ?? "");
  }
  return null;
}

function normalizePath(path: string): string {
  const parts: string[] = [];
  for (const part of path.replace(/\\/g, "/").split("/")) {
    if (part.length === 0 || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return parts.join("/");
}

function decodePercent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    // Keep the raw href when it contains stray percent sequences.
    return value;
  }
}

function splitHref(href: string): { path: string; fragment: string | null } {
  const hash = href.indexOf("#");
  if (hash < 0) return { path: href, fragment: null };
  return { path: href.slice(0, hash), fragment: decodePercent(href.slice(hash + 1)) };
}

function resolveHref(baseDir: string, href: string): string {
  const clean = decodePercent(splitHref(href).path);
  return normalizePath(baseDir.length > 0 ? `${baseDir}/${clean}` : clean);
}

function dirOf(path: string): string {
  const index = path.lastIndexOf("/");
  return index < 0 ? "" : path.slice(0, index);
}

function findEntry(
  entries: ReadonlyMap<string, Uint8Array>,
  rawPath: string,
): { key: string; bytes: Uint8Array } | null {
  const candidates = [normalizePath(rawPath), normalizePath(decodePercent(rawPath))];
  for (const key of candidates) {
    const exact = entries.get(key);
    if (exact) return { key, bytes: exact };
  }
  const lowered = new Set(candidates.map((candidate) => candidate.toLowerCase()));
  for (const [key, bytes] of entries) {
    if (lowered.has(key.toLowerCase())) return { key, bytes };
  }
  return null;
}

function textOf(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]*>/gu, " "))
    .replace(/\s+/gu, " ")
    .trim();
}

function countWords(text: string): number {
  const cjk = (text.match(/[\u3400-\u9fff\uf900-\ufaff]/gu) ?? []).length;
  const latin = (text.replace(/[\u3400-\u9fff\uf900-\ufaff]/gu, " ").match(/[A-Za-z0-9]+/gu) ?? [])
    .length;
  return cjk + latin;
}

interface ManifestItem {
  href: string;
  mediaType: string;
  properties: string;
}

interface TocEntry {
  path: string;
  fragment: string | null;
  title: string;
}

function parseNavToc(xml: string, baseDir: string): TocEntry[] {
  const navMatch =
    /<nav\b[^>]*epub:type\s*=\s*["'][^"']*\btoc\b[^"']*["'][^>]*>([\s\S]*?)<\/nav>/iu.exec(xml);
  const scope = navMatch?.[1] ?? "";
  const entries: TocEntry[] = [];
  for (const match of scope.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/giu)) {
    const href = attrValue(match[0], "href");
    if (!href) continue;
    const { path, fragment } = splitHref(href);
    if (!path) continue;
    entries.push({ path: resolveHref(baseDir, path), fragment, title: textOf(match[1] ?? "") });
  }
  return entries;
}

function parseNcxToc(xml: string, baseDir: string): TocEntry[] {
  const entries: TocEntry[] = [];
  for (const match of xml.matchAll(
    /<(?:[a-zA-Z_][\w.-]*:)?navPoint\b[\s\S]*?<\/(?:[a-zA-Z_][\w.-]*:)?navPoint\s*>/giu,
  )) {
    const block = match[0];
    const src = attrValue(/<(?:[a-zA-Z_][\w.-]*:)?content\b[^>]*>/iu.exec(block)?.[0] ?? "", "src");
    if (!src) continue;
    const { path, fragment } = splitHref(src);
    if (!path) continue;
    const title = textOf(
      /<(?:[a-zA-Z_][\w.-]*:)?text\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z_][\w.-]*:)?text\s*>/iu.exec(
        block,
      )?.[1] ?? "",
    );
    entries.push({ path: resolveHref(baseDir, path), fragment, title });
  }
  return entries;
}

function groupToc(entries: TocEntry[]): Map<string, TocEntry[]> {
  const grouped = new Map<string, TocEntry[]>();
  for (const entry of entries) {
    const list = grouped.get(entry.path) ?? [];
    if (!list.some((candidate) => candidate.fragment === entry.fragment)) list.push(entry);
    grouped.set(entry.path, list);
  }
  return grouped;
}

function tocByPath(input: {
  opf: string;
  manifest: Map<string, ManifestItem>;
  entries: ReadonlyMap<string, Uint8Array>;
}): Map<string, TocEntry[]> {
  const navItem = [...input.manifest.values()].find((item) =>
    item.properties.split(/\s+/u).includes("nav"),
  );
  if (navItem) {
    const found = findEntry(input.entries, navItem.href);
    if (found) {
      const entries = parseNavToc(new TextDecoder("utf-8").decode(found.bytes), dirOf(found.key));
      if (entries.length > 0) return groupToc(entries);
    }
  }
  const spineTag = /<(?:[a-zA-Z_][\w.-]*:)?spine\b[^>]*>/iu.exec(input.opf)?.[0] ?? "";
  const ncxId = attrValue(spineTag, "toc");
  const ncxItem = ncxId ? input.manifest.get(ncxId) : undefined;
  if (ncxItem) {
    const found = findEntry(input.entries, ncxItem.href);
    if (found) {
      const entries = parseNcxToc(new TextDecoder("utf-8").decode(found.bytes), dirOf(found.key));
      if (entries.length > 0) return groupToc(entries);
    }
  }
  return new Map();
}

interface SplitSegment {
  title: string;
  html: string;
}

function splitAtFragments(html: string, toc: TocEntry[]): SplitSegment[] {
  if (toc.length < 2) return [{ title: toc[0]?.title ?? "", html }];
  const topEntry = toc.find((entry) => entry.fragment === null) ?? null;
  const fragments = new Map<string, string>();
  for (const entry of toc) {
    if (entry.fragment !== null) fragments.set(entry.fragment, entry.title);
  }
  const anchors: Array<{ index: number; title: string }> = [];
  if (fragments.size > 0) {
    for (const match of html.matchAll(
      /<!--[\s\S]*?-->|<[a-zA-Z][\w:-]*(?=[\s/>])(?:[^<>'"]|"[^"]*"|'[^']*')*>/gu,
    )) {
      if (match[0].startsWith("<!--")) continue;
      const id = attrValue(match[0], "id");
      if (id === null) continue;
      const title = fragments.get(id);
      if (title === undefined) continue;
      anchors.push({ index: match.index, title });
      fragments.delete(id);
      if (fragments.size === 0) break;
    }
  }
  if (topEntry && anchors.length > 0) {
    const firstAnchor = anchors[0];
    if (firstAnchor && firstAnchor.index > 0) {
      anchors.unshift({ index: 0, title: topEntry.title });
    }
  }
  if (anchors.length < 2) return [{ title: topEntry?.title ?? toc[0]?.title ?? "", html }];
  const segments: SplitSegment[] = [];
  for (let index = 0; index < anchors.length; index += 1) {
    const start = index === 0 ? 0 : (anchors[index]?.index ?? 0);
    const end = anchors[index + 1]?.index ?? html.length;
    segments.push({
      title: anchors[index]?.title ?? "",
      html: html.slice(start, end),
    });
  }
  return segments;
}

function collectImages(input: {
  html: string;
  itemHref: string;
  manifest: Map<string, ManifestItem>;
  entries: ReadonlyMap<string, Uint8Array>;
}): EpubImage[] {
  const images: EpubImage[] = [];
  const seen = new Set<string>();
  for (const img of input.html.matchAll(/<img\b[^>]*>/giu)) {
    const src = attrValue(img[0], "src");
    if (!src || seen.has(src)) continue;
    const resolved = resolveHref(dirOf(input.itemHref), src);
    const resolvedLower = resolved.toLowerCase();
    const imageItem =
      [...input.manifest.values()].find(
        (candidate) => candidate.href === resolved && candidate.mediaType.startsWith("image/"),
      ) ??
      [...input.manifest.values()].find(
        (candidate) =>
          candidate.href.toLowerCase() === resolvedLower &&
          candidate.mediaType.startsWith("image/"),
      );
    const imageEntry = findEntry(input.entries, resolved);
    if (!imageItem || !imageEntry) continue;
    seen.add(src);
    images.push({
      href: imageEntry.key,
      src,
      bytes: imageEntry.bytes,
      mimeType: imageItem.mediaType,
    });
  }
  return images;
}

/** 07 §4 R2 — the archive is streamed, never inflated as one whole buffer. */
const READ_SLICE_BYTES = 64 * 1024;
/** Mirrors `uploads/validation.ts` ZIP_MAX_ENTRIES without importing that layer. */
const EPUB_MAX_ENTRIES = 2_000;
/** Mirrors `uploads/validation.ts` ZIP_MAX_UNCOMPRESSED_BYTES. */
const EPUB_MAX_UNCOMPRESSED_BYTES = 500 * 1024 * 1024;
/** Yield to the event loop roughly once per MiB of pushed archive. */
const SLICES_PER_YIELD = 16;

const NOT_A_ZIP_MESSAGE = "EPUB is not a readable ZIP archive";
const TOO_MANY_ENTRIES_MESSAGE = `EPUB has more than ${EPUB_MAX_ENTRIES} entries`;
const TOO_MUCH_DATA_MESSAGE = "EPUB archive expands beyond the size cap";
const DRM_MESSAGE = "EPUB is DRM-protected or font-obfuscated (META-INF/encryption.xml)";

function hasZipSignature(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 4) return false;
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) return false;
  return (bytes[2] === 0x03 && bytes[3] === 0x04) || (bytes[2] === 0x05 && bytes[3] === 0x06);
}

function concatChunks(chunks: readonly Uint8Array[], byteLength: number): Uint8Array {
  if (chunks.length === 1) return chunks[0]!;
  const merged = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

/**
 * Streams the archive through fflate's `Unzip` decoder in 64 KiB slices and
 * resolves with every finished entry. `Unzip` has no end callback in fflate
 * 0.8.3, so the equivalent of `onend` is the final `push(..., true)` returning
 * after every entry delivered its terminal `ondata(final = true)` callback.
 */
async function readArchiveEntries(bytes: Uint8Array): Promise<Map<string, Uint8Array>> {
  if (!hasZipSignature(bytes)) throw new Error(NOT_A_ZIP_MESSAGE);
  const entries = new Map<string, Uint8Array>();
  const archive = new Unzip();
  archive.register(UnzipInflate);

  let failure: Error | null = null;
  let entryCount = 0;
  let expandedBytes = 0;

  archive.onfile = (file) => {
    entryCount += 1;
    if (entryCount > EPUB_MAX_ENTRIES) {
      failure = new Error(TOO_MANY_ENTRIES_MESSAGE);
      throw failure;
    }
    if (normalizePath(file.name).toLowerCase() === "meta-inf/encryption.xml") {
      failure = new Error(DRM_MESSAGE);
      throw failure;
    }
    if ((file.originalSize ?? 0) > EPUB_MAX_UNCOMPRESSED_BYTES - expandedBytes) {
      failure = new Error(TOO_MUCH_DATA_MESSAGE);
      throw failure;
    }
    const directory = file.name.endsWith("/");
    const chunks: Uint8Array[] = [];
    let byteLength = 0;
    file.ondata = (error, chunk, final) => {
      if (error) {
        failure = new Error(NOT_A_ZIP_MESSAGE);
        throw failure;
      }
      expandedBytes += chunk.byteLength;
      if (expandedBytes > EPUB_MAX_UNCOMPRESSED_BYTES) {
        failure = new Error(TOO_MUCH_DATA_MESSAGE);
        throw failure;
      }
      if (directory) return;
      if (chunk.byteLength > 0) {
        chunks.push(chunk);
        byteLength += chunk.byteLength;
      }
      if (final) entries.set(normalizePath(file.name), concatChunks(chunks, byteLength));
    };
    file.start();
  };

  try {
    for (let offset = 0; offset < bytes.byteLength; offset += READ_SLICE_BYTES) {
      const end = Math.min(offset + READ_SLICE_BYTES, bytes.byteLength);
      archive.push(bytes.subarray(offset, end), end === bytes.byteLength);
      if (failure) break;
      if ((offset / READ_SLICE_BYTES) % SLICES_PER_YIELD === SLICES_PER_YIELD - 1) {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 0);
        });
      }
    }
  } catch {
    throw failure ?? new Error(NOT_A_ZIP_MESSAGE);
  }
  if (failure) throw failure;
  if (entries.size === 0) throw new Error(NOT_A_ZIP_MESSAGE);
  return entries;
}

export async function splitEpub(bytes: Uint8Array): Promise<EpubChapter[]> {
  const entries = await readArchiveEntries(bytes);
  const container = findEntry(entries, "META-INF/container.xml")?.bytes;
  if (!container) throw new Error("EPUB is missing META-INF/container.xml");
  const containerXml = new TextDecoder("utf-8").decode(container);
  const rootfile = /<(?:[a-zA-Z_][\w.-]*:)?rootfile\b[^>]*>/iu.exec(containerXml)?.[0] ?? "";
  const opfPath = attrValue(rootfile, "full-path");
  if (!opfPath) throw new Error("EPUB container has no rootfile");

  const opfEntry = findEntry(entries, opfPath);
  if (!opfEntry) throw new Error(`EPUB rootfile not found: ${opfPath}`);
  const opf = new TextDecoder("utf-8").decode(opfEntry.bytes);
  const opfDir = dirOf(opfEntry.key);

  const manifest = new Map<string, ManifestItem>();
  for (const item of opf.matchAll(/<(?:[a-zA-Z_][\w.-]*:)?item\b[^>]*>/giu)) {
    const id = attrValue(item[0], "id");
    const href = attrValue(item[0], "href");
    if (!id || !href) continue;
    manifest.set(id, {
      href: resolveHref(opfDir, href),
      mediaType: attrValue(item[0], "media-type") ?? "",
      properties: attrValue(item[0], "properties") ?? "",
    });
  }

  const spine =
    /<(?:[a-zA-Z_][\w.-]*:)?spine\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z_][\w.-]*:)?spine\s*>/iu.exec(
      opf,
    )?.[1] ?? "";
  const order = [...spine.matchAll(/<(?:[a-zA-Z_][\w.-]*:)?itemref\b[^>]*>/giu)]
    .map((match) => attrValue(match[0], "idref"))
    .filter((id): id is string => typeof id === "string" && id.length > 0);
  if (order.length === 0) throw new Error("EPUB spine is empty");

  // 07 §4 R2 — a single XHTML may contain several TOC chapters; split on the
  // published anchors instead of collapsing the whole file into one chapter.
  const toc = tocByPath({ opf, manifest, entries });

  const chapters: EpubChapter[] = [];
  for (const idref of order) {
    const item = manifest.get(idref);
    if (!item || !/xhtml|html/iu.test(item.mediaType)) continue;
    const chapterEntry = findEntry(entries, item.href);
    if (!chapterEntry) continue;
    const raw = new TextDecoder("utf-8").decode(chapterEntry.bytes);
    const body = /<body\b[^>]*>([\s\S]*?)<\/body>/iu.exec(raw)?.[1] ?? raw;
    const tocEntries = toc.get(chapterEntry.key) ?? toc.get(item.href) ?? [];
    const segments = splitAtFragments(body, tocEntries);
    for (const segment of segments) {
      const titleMatch =
        /<h[12]\b[^>]*>([\s\S]*?)<\/h[12]>/iu.exec(segment.html) ??
        /<title\b[^>]*>([\s\S]*?)<\/title>/iu.exec(raw);
      const title = segment.title || textOf(titleMatch?.[1] ?? "") || `第${chapters.length + 1}章`;
      const html = sanitizeEpubHtml(segment.html);
      chapters.push({
        index: chapters.length + 1,
        title,
        html,
        images: collectImages({ html, itemHref: chapterEntry.key, manifest, entries }),
      });
    }
  }
  if (chapters.length === 0) throw new Error("EPUB contains no readable spine chapters");
  return chapters;
}

export function epubWordCount(html: string): number {
  return countWords(textOf(html));
}
