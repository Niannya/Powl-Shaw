import { openZip, type ByteSource } from "./streaming-zip";
import { decodeText, type Encoding } from "./txt-stream";
import { cleanDocument } from "./html-sanitizer";

// No raw HTML, URL resolution or embedded resources in Markdown.
export async function* textPages(source: ByteSource, markdown = false, encoding?: Encoding) {
  let pending = "",
    code = false;
  async function* chunks() {
    yield* decodeText(source, encoding);
    yield "\n";
  }
  for await (const chunk of chunks()) {
    const lines = (pending + chunk).split(/\r?\n/);
    pending = lines.pop()!;
    if (pending.length > 256 * 1024) {
      lines.push(pending);
      pending = "";
    }
    const doc = cleanDocument();
    for (const line of lines) {
      if (markdown && /^(?:~~~|`{3})/.test(line)) {
        code = !code;
        continue;
      }
      const m = markdown && !code ? /^(#{1,6}|>|[-*+])\s+(.+)$/.exec(line) : null;
      const tag = code
        ? "pre"
        : !m
          ? "p"
          : m[1]!.startsWith("#")
            ? "h" + m[1]!.length
            : m[1] === ">"
              ? "blockquote"
              : "li";
      const block = doc.createElement(tag);
      const value = m?.[2] ?? line;
      if (markdown && !code) {
        for (const part of value.split(/(\*\*[^*\n]+\*\*|\*[^*\n]+\*)/g)) {
          if (part.startsWith("*") && part.endsWith("*") && part.length > 2) {
            const n = part.startsWith("**") ? 2 : 1;
            const span = doc.createElement(n === 2 ? "strong" : "em");
            span.textContent = part.slice(n, -n);
            block.append(span);
          } else block.append(part);
        }
      } else block.textContent = value;
      doc.body.append(block);
    }
    if (doc.body.childElementCount) yield doc;
  }
}

export async function openCbz(source: ByteSource) {
  const zip = await openZip(source);
  const collator = new Intl.Collator("en", { numeric: true });
  const pages = zip.names
    .filter((name) => /\.(jpe?g|png|gif|webp|avif)$/i.test(name))
    .sort(collator.compare);
  if (!pages.length) {
    await zip.close();
    throw new Error("No comic pages");
  }
  return {
    pages,
    close: zip.close,
    async page(index: number) {
      const name = pages[index];
      if (!name) throw new Error("Invalid comic page");
      const bytes = await zip.bytes(name, 32 * 1024 * 1024);
      const blob = new Blob([bytes], {
        type: "image/" + name.split(".").pop()!.toLowerCase().replace(/^jpg$/, "jpeg"),
      });
      const bitmap = await createImageBitmap(blob);
      const { width, height } = bitmap;
      bitmap.close();
      return {
        blob,
        bytes,
        mimeType: blob.type,
        assetPath: name,
        width,
        height,
        wide: 20 * width > 23 * height,
        sourceOrdinal: index,
      };
    },
  };
}
