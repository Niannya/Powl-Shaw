import type { ParagraphToken, TextRole } from "@powlshaw/reader-core";
import { isReaderResource } from "./protocol.ts";

const tags = new Set(
  "article section nav aside header footer main h1 h2 h3 h4 h5 h6 p div span blockquote pre code b i em strong sup sub br hr ruby rb rt rp ol ul li dl dt dd table thead tbody tfoot tr th td figure figcaption a img small cite q s u abbr time wbr".split(
    " ",
  ),
);
const identifier = /^[\p{L}\p{N}_.:-]{1,256}$/u;
type Leaf = Extract<ParagraphToken, { type: "text" }>;
export interface ChapterElement {
  readonly type: "element";
  readonly tag: string;
  readonly role?: TextRole;
  readonly id?: string;
  readonly target?: string;
  readonly image?: string;
  readonly children: readonly ChapterNode[];
}
export type ChapterNode = Leaf | ChapterElement;
export interface SanitizedChapter {
  readonly nodes: readonly ChapterNode[];
  readonly footnotes: ReadonlyMap<string, readonly ChapterNode[]>;
}

function semantic(el: Element, name: string) {
  return [el.getAttribute("epub:type"), el.getAttribute("role")].some((value) =>
    value
      ?.toLowerCase()
      .split(/\s+/)
      .some((word) => word === name || word === "doc-" + name),
  );
}
function fragment(el: Element) {
  const href = el.getAttribute("href");
  return href?.startsWith("#") && identifier.test(href.slice(1)) ? href.slice(1) : undefined;
}

/** Parse only in an inert, windowless HTML document. Never adopt, clone or serialize input nodes.
 * The AST has no arbitrary attribute bag, CSS, external URL or executable markup slot. */
export function sanitizeChapter(source: string, owner: Document = document): SanitizedChapter {
  if (/<!ENTITY|<!DOCTYPE[^>]*\[|<\?xml-stylesheet/i.test(source)) throw new Error("Unsafe XML");
  const inert = owner.implementation.createHTMLDocument("");
  const range = inert.createRange();
  range.selectNodeContents(inert.body);
  const raw = range.createContextualFragment(source);
  // Some EPUBs declare the note only at one end of the link.
  const targets = new Set<string>();
  for (const note of raw.querySelectorAll("[id]")) {
    if (identifier.test(note.id) && (semantic(note, "footnote") || semantic(note, "endnote")))
      targets.add(note.id);
  }
  for (const a of raw.querySelectorAll("a[href]")) {
    const target = fragment(a);
    if (target && semantic(a, "noteref")) targets.add(target);
  }
  const footnotes = new Map<string, readonly ChapterNode[]>();
  let count = 0;
  function visit(parent: Node, depth: number): ChapterNode[] {
    const nodes: ChapterNode[] = [];
    for (const child of parent.childNodes) {
      if (++count > 100000 || depth > 128) throw new RangeError("Chapter too complex");
      if (child.nodeType === 3) {
        nodes.push({ type: "text", nodeId: "t" + count, text: child.textContent ?? "" });
        continue;
      }
      if (child.nodeType !== 1) continue;
      const el = child as Element;
      const tag = el.localName;
      if (el.namespaceURI !== "http://www.w3.org/1999/xhtml" || !tags.has(tag)) continue;
      const id = identifier.test(el.id) ? el.id : undefined;
      const target = tag === "a" ? fragment(el) : undefined;
      const image = tag === "img" ? el.getAttribute("src") : null;
      if (
        tag === "img" &&
        (!image || !isReaderResource(image) || !/\.(?:png|jpe?g|webp|gif|avif)$/i.test(image))
      )
        continue;
      const role =
        semantic(el, "footnote") || semantic(el, "endnote") || (id && targets.has(id))
          ? "footnote"
          : semantic(el, "noteref") || (target && targets.has(target))
            ? "noteref"
            : undefined;
      const children = visit(child, depth + 1);
      if (role === "footnote" && id) {
        if (footnotes.has(id)) throw new Error("Ambiguous footnote ID");
        footnotes.set(id, children);
      }
      nodes.push({
        type: "element",
        tag,
        children,
        ...(id && { id }),
        ...(role && { role }),
        ...(image && { image }),
        ...(target && { target }),
      });
    }
    return nodes;
  }
  return { nodes: visit(raw, 0), footnotes };
}

/** Shared by both surfaces. Text node identities match the canonical paragraph's runs. */
export function renderChapter(
  root: HTMLElement,
  chapter: SanitizedChapter,
  resolveImage: (resource: string) => string,
): ReadonlyMap<string, Text> {
  const doc = root.ownerDocument;
  const leaves = new Map<string, Text>();
  function append(parent: HTMLElement, nodes: readonly ChapterNode[]) {
    for (const node of nodes) {
      if (node.type === "text") {
        const leaf = doc.createTextNode(node.text);
        leaves.set(node.nodeId, leaf);
        parent.append(leaf);
        continue;
      }
      if (!tags.has(node.tag) || node.role === "footnote") continue;
      const el = doc.createElement(node.tag);
      if (node.id) el.id = "ps-" + node.id;
      if (node.tag === "a" && node.target) el.dataset.readerTarget = node.target;
      if (node.tag === "img" && node.image) el.setAttribute("src", resolveImage(node.image));
      append(el, node.children);
      parent.append(el);
    }
  }
  append(root, chapter.nodes);
  return leaves;
}
