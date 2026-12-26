import { Mark, Node, mergeAttributes } from "@tiptap/core";

/**
 * Custom Tiptap Mark: Inline Heimu Spoiler (`/heimu`, `04 §4 R1`).
 * Outputs `<span class="ps-block-heimu" data-heimu="true">...</span>`.
 */
export const HeimuMark = Mark.create({
  name: "heimu",
  parseHTML() {
    return [{ tag: "span.ps-block-heimu" }, { tag: 'span[data-heimu="true"]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return [
      "span",
      mergeAttributes(HTMLAttributes, { class: "ps-block-heimu", "data-heimu": "true" }),
      0,
    ];
  },
});

/**
 * Custom Tiptap Mark: Foreign-language span (`[En]`, `04 §3.1`).
 * Emits `<span lang="en">` so `tokens.css` disengages `PS-CJK-Punct-*` for native Latin punctuation.
 */
export const ForeignLangMark = Mark.create({
  name: "foreignLang",
  addAttributes() {
    return {
      lang: {
        default: "en",
        parseHTML: (element) => element.getAttribute("lang") || "en",
        renderHTML: (attributes) => ({ lang: String(attributes["lang"] || "en") }),
      },
    };
  },
  parseHTML() {
    return [{ tag: "span[lang]" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["span", mergeAttributes(HTMLAttributes), 0];
  },
});

/**
 * Custom Tiptap Inline Node: Sidenote Reference (`/sidenote`, `04 §4 R1`).
 */
export const SidenoteRefNode = Node.create({
  name: "sidenoteRef",
  group: "inline",
  inline: true,
  atom: true,
  addAttributes() {
    return {
      sidenoteId: {
        default: "sn-1",
        parseHTML: (el) => el.getAttribute("data-sidenote-id") || "sn-1",
        renderHTML: (attrs) => ({ "data-sidenote-id": String(attrs["sidenoteId"] || "sn-1") }),
      },
      label: {
        default: "注1",
        parseHTML: (el) => el.textContent?.replace(/^\[|\]$/g, "") || "注1",
        renderHTML: () => ({}),
      },
    };
  },
  parseHTML() {
    return [{ tag: "span[data-sidenote-id]" }];
  },
  renderHTML({ node, HTMLAttributes }) {
    const label = String(node.attrs["label"] || "注1");
    return ["span", mergeAttributes(HTMLAttributes, { class: "ps-sidenote-ref" }), `[${label}]`];
  },
});

/**
 * Custom Tiptap Block Node: Collapsible Fold Block (`/fold`, `04 §4 R1`).
 */
export const FoldBlockNode = Node.create({
  name: "foldBlock",
  group: "block",
  content: "block+",
  defining: true,
  addAttributes() {
    return {
      summary: {
        default: "展开详述",
        parseHTML: (el) => el.querySelector(":scope > summary")?.textContent?.trim() || "展开详述",
        renderHTML: () => ({}),
      },
    };
  },
  parseHTML() {
    return [
      {
        tag: "details.ps-block-fold",
        contentElement: (el) => {
          const body = el.querySelector(":scope > div");
          return (body as HTMLElement | null) ?? (el as HTMLElement);
        },
      },
    ];
  },
  renderHTML({ node, HTMLAttributes }) {
    const summary = String(node.attrs["summary"] || "展开详述");
    return [
      "details",
      mergeAttributes(HTMLAttributes, { class: "ps-block-fold", "data-block-type": "fold" }),
      ["summary", {}, summary],
      ["div", { class: "ps-block-fold-body" }, 0],
    ];
  },
});

/**
 * Custom Tiptap Block Node: Archival Dossier Card (`/archive-card`, `04 §4 R1`).
 */
export const ArchiveCardNode = Node.create({
  name: "archiveCard",
  group: "block",
  content: "block+",
  defining: true,
  parseHTML() {
    return [
      { tag: 'aside[data-block-type="archive-card"]' },
      { tag: "aside.ps-block-archive-card" },
    ];
  },
  renderHTML({ HTMLAttributes }) {
    return [
      "aside",
      mergeAttributes(HTMLAttributes, {
        class: "ps-block-archive-card",
        "data-block-type": "archive-card",
      }),
      0,
    ];
  },
});

/**
 * Custom Tiptap Block Node: Dialogue / Chat Transcript Block (`/chat`, `04 §4 R1`).
 */
export const ChatBlockNode = Node.create({
  name: "chatBlock",
  group: "block",
  content: "block+",
  defining: true,
  parseHTML() {
    return [{ tag: 'div[data-block-type="chat"]' }, { tag: "div.ps-block-chat" }];
  },
  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, { class: "ps-block-chat", "data-block-type": "chat" }),
      0,
    ];
  },
});

/**
 * Custom Tiptap Block Node: Typographic Experimental Container (`/typo-art`, `04 §4 R1`).
 */
export const TypoArtNode = Node.create({
  name: "typoArt",
  group: "block",
  content: "block+",
  defining: true,
  parseHTML() {
    return [{ tag: 'div[data-block-type="typo-art"]' }, { tag: "div.ps-block-typo-art" }];
  },
  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        class: "ps-block-typo-art",
        "data-block-type": "typo-art",
      }),
      0,
    ];
  },
});

/**
 * Custom Tiptap Block Node: Prose Image with V6 Dark-Mode Dimming & Paperize Strategy (`04 §3.1`).
 */
export const ProseImageNode = Node.create({
  name: "proseImage",
  group: "block",
  atom: true,
  addAttributes() {
    return {
      src: { default: "" },
      alt: { default: "" },
      dimStrategy: {
        default: "auto",
        parseHTML: (el) => {
          const img = el.querySelector("img") ?? el;
          if (img.hasAttribute("data-paperize")) return "paperize";
          if (img.hasAttribute("data-dim")) return "dim";
          if (img.hasAttribute("data-no-dim")) return "no-dim";
          return "auto";
        },
        renderHTML: () => ({}),
      },
    };
  },
  parseHTML() {
    return [
      {
        tag: "figure.ps-prose-figure",
        getAttrs: (el) => {
          const img = (el as HTMLElement).querySelector("img");
          if (!img) return false;
          return { src: img.getAttribute("src") ?? "", alt: img.getAttribute("alt") ?? "" };
        },
      },
      {
        tag: "img[src]",
        getAttrs: (el) => ({
          src: (el as HTMLElement).getAttribute("src") ?? "",
          alt: (el as HTMLElement).getAttribute("alt") ?? "",
        }),
      },
    ];
  },
  renderHTML({ node }) {
    const src = String(node.attrs["src"] || "");
    const alt = String(node.attrs["alt"] || "");
    const strategy = String(node.attrs["dimStrategy"] || "auto");
    const imgAttrs: Record<string, string> = { src, alt };
    if (strategy === "dim") imgAttrs["data-dim"] = "true";
    else if (strategy === "no-dim") imgAttrs["data-no-dim"] = "true";
    else if (strategy === "paperize") imgAttrs["data-paperize"] = "true";
    return ["figure", { class: "ps-prose-figure" }, ["img", imgAttrs]];
  },
});

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function formatInlineMarkdown(raw: string): string {
  let out = escapeHtml(raw);
  out = out.replace(
    /\/heimu\{([^}]+)\}/g,
    '<span class="ps-block-heimu" data-heimu="true">$1</span>',
  );
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/\*([^*]+)\*/g, "<em>$1</em>");
  return out;
}

/**
 * Lightweight client `.md` importer for drag-and-drop manuscript import (`04 §3.1`).
 * Server sanitization runs again on publish via `sanitizeWorkDocument`.
 */
export function convertMarkdownToStudioHtml(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const blocks: string[] = [];
  let paragraphBuf: string[] = [];
  let quoteBuf: string[] = [];

  const flushParagraph = () => {
    if (paragraphBuf.length === 0) return;
    blocks.push(`<p>${formatInlineMarkdown(paragraphBuf.join(" "))}</p>`);
    paragraphBuf = [];
  };

  const flushQuote = () => {
    if (quoteBuf.length === 0) return;
    blocks.push(`<blockquote><p>${formatInlineMarkdown(quoteBuf.join(" "))}</p></blockquote>`);
    quoteBuf = [];
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      flushParagraph();
      flushQuote();
      continue;
    }
    if (/^[-*_]{3,}$/.test(trimmed)) {
      flushParagraph();
      flushQuote();
      blocks.push("<hr />");
      continue;
    }
    const h3 = /^###\s+(.+)$/.exec(trimmed);
    if (h3?.[1]) {
      flushParagraph();
      flushQuote();
      blocks.push(`<h3>${formatInlineMarkdown(h3[1])}</h3>`);
      continue;
    }
    const h2 = /^#{1,2}\s+(.+)$/.exec(trimmed);
    if (h2?.[1]) {
      flushParagraph();
      flushQuote();
      blocks.push(`<h2>${formatInlineMarkdown(h2[1])}</h2>`);
      continue;
    }
    const bq = /^>\s?(.*)$/.exec(trimmed);
    if (bq) {
      flushParagraph();
      quoteBuf.push(bq[1] ?? "");
      continue;
    }
    flushQuote();
    paragraphBuf.push(trimmed);
  }
  flushParagraph();
  flushQuote();

  return blocks.join("\n");
}
