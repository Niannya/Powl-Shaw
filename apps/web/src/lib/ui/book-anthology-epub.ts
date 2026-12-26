import { strToU8, zipSync, type Zippable } from "fflate";
import { BINDERY_IMAGE_FETCH_CONCURRENCY, type AnthologyBundleDto } from "@powlshaw/contracts";

const MAX_EMBEDDED_IMAGES = 60;
const MAX_IMAGE_EDGE_PX = 2048;
const IMAGE_REENCODE_THRESHOLD_BYTES = 1_500_000;

/** Named HTML5 entities that are illegal in strict XML/XHTML5 (`epubcheck` fatal error). */
const HTML_NAMED_ENTITY_TO_NUMERIC: Readonly<Record<string, string>> = {
  nbsp: "&#160;",
  ensp: "&#8194;",
  emsp: "&#8195;",
  thinsp: "&#8201;",
  mdash: "&#8212;",
  ndash: "&#8211;",
  hellip: "&#8230;",
  ldquo: "&#8220;",
  rdquo: "&#8221;",
  lsquo: "&#8216;",
  rsquo: "&#8217;",
  middot: "&#183;",
  bull: "&#8226;",
  copy: "&#169;",
  reg: "&#174;",
  trade: "&#8482;",
  times: "&#215;",
  divide: "&#247;",
  laquo: "&#171;",
  raquo: "&#187;",
  larr: "&#8592;",
  rarr: "&#8594;",
  uarr: "&#8593;",
  darr: "&#8595;",
  deg: "&#176;",
  plusmn: "&#177;",
  sect: "&#167;",
  para: "&#182;",
};

const XML_SAFE_ENTITIES = new Set(["amp", "lt", "gt", "quot", "apos"]);

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function generateBookUuidUrn(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `urn:uuid:${crypto.randomUUID()}`;
  }
  const hex = Date.now().toString(16).padStart(12, "0").slice(-12);
  return `urn:uuid:00000000-0000-4000-8000-${hex}`;
}

function replaceNamedHtmlEntitiesForXml(source: string): string {
  return source.replace(/&([a-zA-Z][a-zA-Z0-9]+);/g, (full, name: string) => {
    if (XML_SAFE_ENTITIES.has(name)) return full;
    return HTML_NAMED_ENTITY_TO_NUMERIC[name] ?? "";
  });
}

function stripXmlIllegalControlChars(value: string): string {
  // XML 1.0 forbids U+0000-0008, U+000B-000C, U+000E-001F
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (
      code === 0x09 ||
      code === 0x0a ||
      code === 0x0d ||
      (code >= 0x20 && code !== 0xfffe && code !== 0xffff)
    ) {
      out += value[i];
    }
  }
  return out;
}

/**
 * Converts sanitized HTML fragments into strictly well-formed XHTML5 body content for EPUB 3.0 (`epubcheck`):
 * - Uses browser `DOMParser` + `XMLSerializer` when available for exact DOM balancing.
 * - Replaces embedded image URLs with local `images/...` hrefs and strips unreachable remote `<img>`
 *   references so `epubcheck` never fails with `RSC-006` / `RSC-007`.
 * - Converts non-XML HTML named entities (`&nbsp;`, `&mdash;`, etc.) into numeric XML entities.
 */
export function convertHtmlFragmentToEpubXhtml(
  html: string,
  embeddedImages: ReadonlyMap<string, EmbeddedImage>,
): string {
  const cleanedInput = stripXmlIllegalControlChars(html);

  if (typeof DOMParser !== "undefined" && typeof XMLSerializer !== "undefined") {
    try {
      const parser = new DOMParser();
      const doc = parser.parseFromString(`<body>${cleanedInput}</body>`, "text/html");
      const serializer = new XMLSerializer();

      // Remove forbidden/non-EPUB elements and rewrite or drop images
      doc.body
        .querySelectorAll("script, style, iframe, object, embed, form, input")
        .forEach((el) => {
          el.remove();
        });

      doc.body.querySelectorAll("img").forEach((img) => {
        const rawSrc = img.getAttribute("src")?.trim() ?? "";
        const embedded = embeddedImages.get(rawSrc);
        if (!embedded) {
          img.remove();
          return;
        }
        img.setAttribute("src", embedded.href);
        if (!img.hasAttribute("alt")) {
          img.setAttribute("alt", "");
        }
        img.removeAttribute("srcset");
        img.removeAttribute("loading");
        img.removeAttribute("decoding");
      });

      // Strip HTML-only attributes not valid in strict XHTML5 EPUB 3
      doc.body.querySelectorAll("*").forEach((el) => {
        for (const attr of Array.from(el.attributes)) {
          if (attr.name.startsWith("on") || attr.name === "contenteditable") {
            el.removeAttribute(attr.name);
          }
        }
      });

      const chunks: string[] = [];
      for (const node of Array.from(doc.body.childNodes)) {
        let serialized = serializer.serializeToString(node);
        serialized = serialized.replace(/\sxmlns="http:\/\/www\.w3\.org\/1999\/xhtml"/g, "");
        chunks.push(serialized);
      }
      return replaceNamedHtmlEntitiesForXml(chunks.join(""));
    } catch {
      // Fall through to deterministic regex serializer below
    }
  }

  let body = replaceNamedHtmlEntitiesForXml(cleanedInput)
    .replace(/<(script|style|iframe|object|embed)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<img\b([^>]*?)\/?>/gi, (_match, rawAttrs: string) => {
      const srcMatch = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(rawAttrs);
      const rawSrc = (srcMatch?.[1] ?? srcMatch?.[2] ?? "").replace(/&amp;/g, "&").trim();
      const embedded = embeddedImages.get(rawSrc);
      if (!embedded) return "";
      const altMatch = /\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(rawAttrs);
      const alt = altMatch?.[1] ?? altMatch?.[2] ?? "";
      return `<img src="${escapeXml(embedded.href)}" alt="${escapeXml(alt)}"/>`;
    })
    .replace(/<br\b[^>]*\/?>/gi, "<br/>")
    .replace(/<hr\b[^>]*\/?>/gi, "<hr/>")
    .replace(/<wbr\b[^>]*\/?>/gi, "<wbr/>");

  // Escape any stray bare `&` not part of a valid XML entity reference
  body = body.replace(/&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[0-9a-fA-F]+;)/g, "&amp;");
  return body;
}

function mimeToExt(mime: string): string {
  if (mime.includes("png")) return "png";
  if (mime.includes("webp")) return "webp";
  if (mime.includes("gif")) return "gif";
  return "jpg";
}

export interface EmbeddedImage {
  readonly id: string;
  readonly href: string;
  readonly mime: string;
  readonly data: Uint8Array;
}

/**
 * Downscales oversized bitmaps in browser environments and ALWAYS calls `ImageBitmap.close()`
 * immediately in `finally` to prevent mobile Safari WebKit Jetsam OOM on 50-work anthologies (`D75`).
 */
async function compactImageBytesIfNeeded(
  rawBytes: Uint8Array,
  mime: string,
): Promise<{ readonly bytes: Uint8Array; readonly mime: string }> {
  if (
    rawBytes.byteLength <= IMAGE_REENCODE_THRESHOLD_BYTES ||
    typeof createImageBitmap !== "function" ||
    typeof document === "undefined"
  ) {
    return { bytes: rawBytes, mime };
  }

  let bitmap: ImageBitmap | null = null;
  let canvas: HTMLCanvasElement | null = null;
  try {
    const owned = new Uint8Array(rawBytes.byteLength);
    owned.set(rawBytes);
    const blob = new Blob([owned], { type: mime });
    bitmap = await createImageBitmap(blob);
    const maxDim = Math.max(bitmap.width, bitmap.height);
    if (maxDim <= MAX_IMAGE_EDGE_PX) {
      return { bytes: rawBytes, mime };
    }
    const scale = MAX_IMAGE_EDGE_PX / maxDim;
    const targetW = Math.max(1, Math.round(bitmap.width * scale));
    const targetH = Math.max(1, Math.round(bitmap.height * scale));
    canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    if (!ctx) return { bytes: rawBytes, mime };
    ctx.drawImage(bitmap, 0, 0, targetW, targetH);

    const outMime = mime === "image/png" ? "image/png" : "image/jpeg";
    const encoded = await new Promise<Blob | null>((resolve) =>
      canvas?.toBlob(resolve, outMime, outMime === "image/jpeg" ? 0.86 : undefined),
    );
    if (!encoded) return { bytes: rawBytes, mime };
    const nextBytes = new Uint8Array(await encoded.arrayBuffer());
    return nextBytes.byteLength < rawBytes.byteLength
      ? { bytes: nextBytes, mime: outMime }
      : { bytes: rawBytes, mime };
  } catch {
    return { bytes: rawBytes, mime };
  } finally {
    if (bitmap) {
      bitmap.close();
      bitmap = null;
    }
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
      canvas = null;
    }
  }
}

/**
 * Concurrency-capped image fetcher (`BINDERY_IMAGE_FETCH_CONCURRENCY = 3`, `D75`):
 * Fetches same-origin or CORS-enabled work images strictly 3 at a time and releases
 * intermediate buffers/ImageBitmaps immediately so 50-work anthologies never spike
 * mobile Safari WebKit memory (Jetsam).
 */
async function fetchImagesBounded(urls: readonly string[]): Promise<Map<string, EmbeddedImage>> {
  const unique = [...new Set(urls)].slice(0, MAX_EMBEDDED_IMAGES);
  const results = new Map<string, EmbeddedImage>();
  let cursor = 0;

  const worker = async () => {
    while (cursor < unique.length) {
      const idx = cursor;
      cursor += 1;
      const url = unique[idx];
      if (!url) continue;
      try {
        const res = await fetch(url, { mode: "cors", credentials: "same-origin" });
        if (!res.ok) continue;
        const mime = res.headers.get("content-type")?.split(";")[0]?.trim() || "image/jpeg";
        if (!mime.startsWith("image/")) continue;
        let rawBuffer: ArrayBuffer | null = await res.arrayBuffer();
        const initialBytes = new Uint8Array(rawBuffer);
        rawBuffer = null;
        const compacted = await compactImageBytesIfNeeded(initialBytes, mime);
        const ext = mimeToExt(compacted.mime);
        const id = `img-${idx + 1}`;
        results.set(url, {
          id,
          href: `images/${id}.${ext}`,
          mime: compacted.mime,
          data: compacted.bytes,
        });
      } catch {
        // Gracefully skip unreachable external images without aborting EPUB export
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(BINDERY_IMAGE_FETCH_CONCURRENCY, unique.length) }, () =>
      worker(),
    ),
  );
  return results;
}

/**
 * Pure client-side EPUB 3.0 packager (`09 §3 R2`, `D21`, `D50`, `D75`).
 * - Writes uncompressed `mimetype` (`level: 0`) as the very first OCF 3.0 entry.
 * - Normalizes `quiet_poetry` vertical styles to horizontal text flow (`writing-mode: horizontal-tb`).
 * - Embeds all works + sidenotes as valid XHTML5 with RFC 4122 UUID & EPUB 3.0 OPF/Nav metadata.
 */
export async function buildAnthologyEpubBlob(
  bundle: AnthologyBundleDto,
  anthologyTitle = "破晓合订本",
): Promise<Blob> {
  if (bundle.works.length === 0) {
    throw new Error("empty_anthology");
  }

  const bookId = generateBookUuidUrn();
  const modifiedIso = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");

  // Collect image URLs across works for concurrency-bounded fetch
  const imageUrls: string[] = [];
  const imgSrcRegex = /<img\b[^>]+?\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)')/gi;
  for (const work of bundle.works) {
    imgSrcRegex.lastIndex = 0;
    let m: RegExpExecArray | null = imgSrcRegex.exec(work.normalizedHorizontalHtml);
    while (m !== null) {
      const src = (m[1] ?? m[2] ?? "").replace(/&amp;/g, "&").trim();
      if (src && (src.startsWith("/") || src.startsWith("http://") || src.startsWith("https://"))) {
        imageUrls.push(src);
      }
      m = imgSrcRegex.exec(work.normalizedHorizontalHtml);
    }
  }
  const embeddedImages = await fetchImagesBounded(imageUrls);

  const cssText = [
    "body { font-family: 'Noto Serif SC', 'Source Han Serif SC', Georgia, serif; line-height: 1.85; margin: 1.5em; color: #1b1a18; writing-mode: horizontal-tb; }",
    "h1, h2 { font-weight: normal; line-height: 1.3; }",
    ".byline { color: #53504a; font-size: 0.9em; margin-bottom: 1.8em; }",
    "p { text-indent: 2em; margin: 0 0 0.6em 0; }",
    ".prose, .prose * { writing-mode: horizontal-tb; }",
    ".sidenotes { border-top: 1px solid #ccc; margin-top: 2em; padding-top: 1em; font-size: 0.85em; color: #53504a; }",
    "img { max-width: 100%; height: auto; display: block; margin: 1em auto; }",
  ].join("\n");

  const manifestItems: string[] = [
    '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
    '<item id="css" href="styles.css" media-type="text/css"/>',
  ];
  const spineItems: string[] = [];
  const navLis: string[] = [];

  const files: Zippable = {
    // OCF 3.0 requires `mimetype` stored uncompressed (`level: 0`) as the very first ZIP entry
    mimetype: [strToU8("application/epub+zip"), { level: 0 }],
    "META-INF/container.xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`,
    ),
    "OEBPS/styles.css": strToU8(cssText),
  };

  for (const img of embeddedImages.values()) {
    manifestItems.push(
      `<item id="${img.id}" href="${img.href}" media-type="${escapeXml(img.mime)}"/>`,
    );
    files[`OEBPS/${img.href}`] = img.data;
  }

  bundle.works.forEach((work, idx) => {
    const fileHref = `work-${idx + 1}.xhtml`;
    const itemId = `work-${idx + 1}`;
    manifestItems.push(
      `<item id="${itemId}" href="${fileHref}" media-type="application/xhtml+xml"/>`,
    );
    spineItems.push(`<itemref idref="${itemId}"/>`);
    navLis.push(
      `<li><a href="${fileHref}">${escapeXml(work.title)} — ${escapeXml(work.bylineText)}</a></li>`,
    );

    const body = convertHtmlFragmentToEpubXhtml(work.normalizedHorizontalHtml, embeddedImages);

    const sidenotesXml =
      work.sidenotes.length > 0
        ? `<aside class="sidenotes"><h2>原注</h2><ol>${work.sidenotes
            .map((s) => `<li>${convertHtmlFragmentToEpubXhtml(s.contentHtml, embeddedImages)}</li>`)
            .join("")}</ol></aside>`
        : "";

    const xhtml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="zh-CN" lang="zh-CN">
<head>
  <meta charset="UTF-8"/>
  <title>${escapeXml(work.title)}</title>
  <link rel="stylesheet" type="text/css" href="styles.css"/>
</head>
<body>
  <article>
    <h1>${escapeXml(work.title)}</h1>
    <p class="byline">${escapeXml(work.bylineText)}${work.publishedYearMonth ? ` · ${escapeXml(work.publishedYearMonth)}` : ""}</p>
    <div class="prose">${body}</div>
    ${sidenotesXml}
  </article>
</body>
</html>`;
    files[`OEBPS/${fileHref}`] = strToU8(xhtml);
  });

  files["OEBPS/nav.xhtml"] = strToU8(
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="zh-CN" lang="zh-CN">
<head>
  <meta charset="UTF-8"/>
  <title>${escapeXml(anthologyTitle)}</title>
  <link rel="stylesheet" type="text/css" href="styles.css"/>
</head>
<body>
  <nav epub:type="toc" id="toc">
    <h1>${escapeXml(anthologyTitle)}</h1>
    <ol>
      ${navLis.join("\n      ")}
    </ol>
  </nav>
</body>
</html>`,
  );

  files["OEBPS/content.opf"] = strToU8(
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="pub-id" xml:lang="zh-CN">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="pub-id">${escapeXml(bookId)}</dc:identifier>
    <dc:title>${escapeXml(anthologyTitle)}</dc:title>
    <dc:language>zh-CN</dc:language>
    <dc:creator>破晓写作组 · PowlShaw</dc:creator>
    <meta property="dcterms:modified">${modifiedIso}</meta>
  </metadata>
  <manifest>
    ${manifestItems.join("\n    ")}
  </manifest>
  <spine>
    ${spineItems.join("\n    ")}
  </spine>
</package>`,
  );

  const zipped = zipSync(files, { level: 6 });
  const copy = new Uint8Array(zipped.byteLength);
  copy.set(zipped);
  return new Blob([copy], { type: "application/epub+zip" });
}
