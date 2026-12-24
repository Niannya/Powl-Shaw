import { allowedTag, parseChapter } from "./html-sanitizer";
export type FootnoteRun =
  { type: "text" | "em" | "strong" | "sup" | "sub"; text: string } | { type: "break" };

function runsFor(root: Element) {
  const runs: FootnoteRun[] = [];
  let left = 8192;
  function visit(node: Node, type: Exclude<FootnoteRun["type"], "break">, depth: number) {
    if (!left || depth > 64 || runs.length >= 512) return;
    if (node.nodeType === 3 || node.nodeType === 4) {
      const text = (node.textContent ?? "").slice(0, left).replace(/<\/?[a-z!][^>]*>/giu, "");
      left -= text.length;
      if (text) runs.push({ type, text });
      return;
    }
    if (!(node instanceof Element)) return;
    const tag = allowedTag(node);
    if (!tag) return;
    if (tag === "br") {
      runs.push({ type: "break" });
      return;
    }
    const next =
      tag === "b"
        ? "strong"
        : tag === "i"
          ? "em"
          : tag === "em" || tag === "strong" || tag === "sup" || tag === "sub"
            ? tag
            : type;
    for (const child of node.childNodes) visit(child, next, depth + 1);
  }
  visit(root, "text", 0);
  return runs;
}

export function extractFootnotes(source: string | Document) {
  const doc = typeof source === "string" ? parseChapter(source) : source;
  const targets = new Set<string>();
  for (const link of doc.querySelectorAll("a[href]")) {
    const href = link.getAttribute("href")!;
    if (href.startsWith("#") && href.length <= 257) targets.add(href.slice(1));
  }
  const notes = new Map<string, FootnoteRun[]>();
  let budget = 128 * 1024;
  for (const el of doc.querySelectorAll("[id]")) {
    if (
      !targets.has(el.id) &&
      !/(^|\s)(footnote|endnote)(\s|$)/.test(el.getAttribute("epub:type") ?? "") &&
      el.getAttribute("role") !== "doc-footnote"
    )
      continue;
    if (!allowedTag(el) || notes.has(el.id)) continue;
    const runs = runsFor(el);
    for (const run of runs) budget -= run.type === "break" ? 1 : run.text.length + 1;
    if (budget < 0 || notes.size >= 2048) throw new Error("Too many notes");
    if (runs.length) notes.set(el.id, runs);
  }
  return notes;
}
