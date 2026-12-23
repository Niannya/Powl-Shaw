export const BOOK_CSP =
  "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src 'self' blob:; font-src 'self'; base-uri 'none'; form-action 'none'";
const allowed = new Set(
  "article section nav aside header footer main h1 h2 h3 h4 h5 h6 p div span blockquote pre code b i em strong sup sub br hr ruby rt rp ol ul li dl dt dd table thead tbody tfoot tr th td figure figcaption a img small cite q s u abbr time wbr".split(
    " ",
  ),
);
const fragment = /^#[\p{L}\p{N}_.:-]{1,256}$/u;

// XML parsing keeps XHTML void elements and namespace boundaries intact.
// Never let a DTD, stylesheet processing instruction, or raw document reach a browsing context.
export function checkXml(source: string) {
  if (/<!ENTITY|<!DOCTYPE[^>]*\[|<\?xml-stylesheet/i.test(source)) throw new Error("Unsafe XML");
  return source.replace(/<!DOCTYPE[^>]*>/gi, "");
}
export function parseChapter(source: string) {
  const doc = new DOMParser().parseFromString(checkXml(source), "application/xml");
  if (doc.getElementsByTagNameNS("*", "parsererror").length) throw new Error("Invalid XHTML");
  return doc;
}

export function allowedTag(el: Element) {
  if (el.namespaceURI && el.namespaceURI !== "http://www.w3.org/1999/xhtml") return null;
  const tag = el.localName.toLowerCase();
  return allowed.has(tag) ? tag : null;
}

export function cleanDocument() {
  const doc = document.implementation.createHTMLDocument("");
  const meta = doc.createElement("meta");
  meta.httpEquiv = "Content-Security-Policy";
  meta.content = BOOK_CSP;
  doc.head.prepend(meta);
  return doc;
}

export function sanitizeChapter(raw: Document, asset?: (path: string) => string | undefined) {
  const doc = cleanDocument();
  const body = raw.getElementsByTagNameNS("*", "body")[0] ?? raw.documentElement;
  const viewport = raw.querySelector('meta[name="viewport"]')?.getAttribute("content");
  if (viewport && /^width=\d{1,5},\s*height=\d{1,5}$/.test(viewport)) {
    const meta = doc.createElement("meta");
    meta.name = "viewport";
    meta.content = viewport;
    doc.head.append(meta);
  }
  let count = 0;
  function copy(node: Node, parent: HTMLElement, depth: number) {
    if (depth > 128 || ++count > 100000) throw new Error("Chapter too complex");
    if (node.nodeType === 3 || node.nodeType === 4) {
      parent.append(node.textContent ?? "");
      return;
    }
    if (!(node instanceof Element)) return;
    const tag = allowedTag(node);
    if (!tag) return;
    const el = doc.createElement(tag);
    if (tag === "a") {
      const href = node.getAttribute("href") ?? "";
      if (fragment.test(href)) el.setAttribute("href", href);
    }
    if (tag === "img") {
      const handle = asset?.(node.getAttribute("src") ?? "");
      if (!handle || !/^blob:/.test(handle)) return;
      el.setAttribute("src", handle);
      el.setAttribute("alt", node.getAttribute("alt") ?? "");
    }
    const id = node.getAttribute("id");
    if (id && fragment.test("#" + id)) el.id = "ps-" + id;
    if (node.getAttribute("dir") === "rtl") el.dir = "rtl";
    parent.append(el);
    for (const child of node.childNodes) copy(child, el, depth + 1);
  }
  for (const node of body.childNodes) copy(node, doc.body, 0);
  return doc;
}
export function sanitizeHtml(source: string) {
  return sanitizeChapter(parseChapter(source)).body.innerHTML;
}
